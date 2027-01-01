import {Router,Response} from 'express';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {rateLimit} from 'express-rate-limit';
import {requireAuth,AuthenticatedRequest} from '../middleware/auth.js';
import {Organization} from '../models/Organization.js';
import {User} from '../models/User.js';
import {Notification} from '../models/Notification.js';
import {catalog,CyberPolicy,CyberTerm,CyberIncident,CyberAuditLog,CyberEmergencySos,CyberKillSwitch,recordCyberAudit,policy,isCurrent} from '../services/cyberLicensing.js';
import {createEncryptedBackup,verifyAndRestoreBackup,CyberEncryptedBackup,CyberBackupSchedule,validateAuthorizedBackupFolder} from '../services/cyberBackup.js';
import {CyberLearningState,CyberLearningScheduler,normalizeThreatAdvisories,generateAndValidateCandidateRule,trackDetectionEffectiveness,signRuleDistributionBundle} from '../services/cyberLearning.js';
import {scanBufferWithEndpointEngine,quarantineSuspiciousFile,restoreQuarantinedFile,detectRansomwareBehavior,evaluateEndpointThreatManifest,inspectLocalHostProcessesAndSockets} from '../services/cyberEndpoint.js';
import {auditProjectDependencies,generateRuntimeIntegrityBaseline,signSoftwareReleaseManifest,verifyAgentRuntimeIntegrity} from '../services/cyberSupplyChain.js';
import {
 evaluateFinancialFraudControls,
 evaluateIdentityThreatControls,
 CyberGovernancePolicy,
 evaluateDataSharingAndStorage,
 CyberAgentRegistry,
 evaluateAiAgentSupplyAndMemory,
 CyberVendorRecord,
 inspectApkManifestAndPermissions,
 generateRecoveryAndCompliancePlan,
 createDeterministicAgentTokenHash,
 evaluateNetworkSecurityPosture,
 evaluateCloudAndWorkloadPosture,
 evaluateAgentAndDistributionIntegrity,
} from '../services/cyberComprehensive.js';
import {analyze,engineExamples} from '../services/cyberEngines.js';
import {actionSchema,decideAction} from '../services/cyberAction.js';
import {
  buildCsoSummary,
  capabilitySchemas,
  inspectDocumentAndInvoice,
  inspectWebAndDomain,
  scanTextDlpAndSecrets,
} from '../services/cyberCapabilities.js';
import cyberCustomerRoutes from './cyberCustomer.routes.js';
import {CyberPartner} from '../services/cyberCustomer.js';
import {
  getCyberReleaseConfig,
  notifyCustomersOfNativeUpgrade,
  releaseConfigUpdateSchema,
  runHybridCronTick,
  updateCyberReleaseConfig,
} from '../services/cyberHybridLaunch.js';

const router=Router();
const id=z.string().regex(/^[a-f0-9]{24}$/i);
const engine=z.number().int().min(1).max(16);
router.use(cyberCustomerRoutes);
router.post('/hybrid/cron-tick', async (req: AuthenticatedRequest, res: Response) => {
  const expectedSecret = process.env.HYBRID_CRON_SECRET || '';
  const providedSecret = String(req.headers['x-cron-secret'] || '');
  let secretAuthorized = false;
  if (expectedSecret && providedSecret) {
    const expectedBuf = Buffer.from(expectedSecret, 'utf8');
    const providedBuf = Buffer.from(providedSecret, 'utf8');
    if (expectedBuf.length === providedBuf.length && timingSafeEqual(expectedBuf, providedBuf)) {
      secretAuthorized = true;
    }
  }
  if (!secretAuthorized) {
    let authed = false;
    await new Promise<void>((resolve) => {
      requireAuth(req, res, () => {
        authed = true;
        resolve();
      });
      // If requireAuth sends 401, resolve so we don't hang
      res.once('finish', () => resolve());
    });
    if (!authed) return;
    if (req.user?.role !== 'super_admin') {
      return res.status(403).json({ message: 'Access denied' });
    }
  }
  try {
    const result = await runHybridCronTick();
    return res.json({ success: true, ...result });
  } catch {
    return res.status(503).json({ message: 'Hybrid cron tick unavailable.' });
  }
});
router.use(requireAuth,rateLimit({windowMs:60000,limit:90,keyGenerator:(req:AuthenticatedRequest)=>req.user!.userId}));
router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next()});
const endpoint=(fn:(r:AuthenticatedRequest,s:Response)=>Promise<unknown>)=>
 async(r:AuthenticatedRequest,s:Response)=>{
 try{await fn(r,s)}catch(e){
 if(e instanceof z.ZodError)return s.status(400).json({message:'Check the submitted fields.'});
 if(e instanceof Error&&e.name==='VersionError')return s.status(409).json({message:'Licence changed. Refresh and retry.'});
 return s.status(503).json({message:'CyberShield unavailable. Please retry.'});
 }};
const denied=(s:Response,message='Access denied')=>s.status(403).json({message});
router.use('/admin',(r:AuthenticatedRequest,s,next)=>r.user?.role==='super_admin'?next():denied(s));
router.get('/admin/release-config',endpoint(async(_,s)=>s.json({success:true,release:await getCyberReleaseConfig()})));
router.put('/admin/release-config',endpoint(async(r,s)=>{
 const body=releaseConfigUpdateSchema.parse(r.body);
 const release=await updateCyberReleaseConfig(r.user!.userId,body);
 await recordCyberAudit(r.user!.userId,'CYBER_RELEASE_CONFIG_UPDATED',undefined,undefined,body);
 return s.json({success:true,release});
}));
router.post('/admin/release-config/notify-upgrade',endpoint(async(r,s)=>{
 const result=await notifyCustomersOfNativeUpgrade(r.user!.userId);
 await recordCyberAudit(r.user!.userId,'CYBER_NATIVE_UPGRADE_NOTIFIED',undefined,undefined,{notifiedCount:result.notifiedCount});
 return s.json({success:true,...result});
}));
router.get('/admin',endpoint(async(_,s)=>s.json({...await policy(),subscriptions:await CyberTerm.find().select('agencyId expiresAt revoked').sort({expiresAt:-1}).limit(500).lean()})));
router.put('/admin',endpoint(async(r,s)=>{
 const snapshot=catalog.parse(r.body);
 await CyberPolicy.create({actor:r.user!.userId,snapshot});
 await recordCyberAudit(r.user!.userId,'CYBER_ADMIN_POLICY_UPDATED',undefined,undefined,{plans:snapshot.plans.length,enabled:snapshot.enabled.length});
 return s.json(snapshot);
}));
router.post('/admin/revoke',endpoint(async(r,s)=>{
 const agencyId=id.parse(r.body?.agencyId);
 const result=await CyberTerm.updateMany({agencyId,revoked:false,expiresAt:{$gt:new Date()}},{$set:{revoked:true,revokedBy:r.user!.userId},$inc:{__v:1}});
 await recordCyberAudit(r.user!.userId,'CYBER_ADMIN_SUBSCRIPTION_REVOKED',agencyId,agencyId,{revokedCount:result.modifiedCount});
 return s.json({revoked:result.modifiedCount});
}));
router.get('/admin/partners',endpoint(async(_,s)=>{
 const partners=await CyberPartner.find().sort({createdAt:-1}).limit(200).lean();
 return s.json({partners});
}));
router.post('/admin/partners/:id/approve',endpoint(async(r,s)=>{
 const partnerId=id.parse(r.params.id);
 const body=z.strictObject({
  approved:z.boolean(),
  commissionPct:z.number().min(0).max(50).optional(),
  renewalCommissionPct:z.number().min(0).max(50).optional()
 }).parse(r.body);
 const update:Record<string,unknown>={approved:body.approved};
 if(body.commissionPct!==undefined)update.commissionPct=body.commissionPct;
 if(body.renewalCommissionPct!==undefined)update.renewalCommissionPct=body.renewalCommissionPct;
 const partner=await CyberPartner.findByIdAndUpdate(partnerId,update,{returnDocument:'after'}).lean();
 if(!partner)return s.status(404).json({message:'Partner not found.'});
 await recordCyberAudit(r.user!.userId,'CYBER_PARTNER_APPROVAL_UPDATED',undefined,partnerId,{approved:body.approved});
 return s.json(partner);
}));
router.post('/admin/learning/ingest',endpoint(async(r,s)=>{
 const body=z.strictObject({
  items:z.array(z.object({
   id:z.string().optional(),
   indicator:z.string().trim().min(1),
   category:z.string().optional(),
   severity:z.string().optional()
  })).min(1).max(200),
  promoteDomains:z.array(z.string().trim().min(3).max(255)).max(50).optional()
 }).parse(r.body);
 const normalized=normalizeThreatAdvisories(body.items.map((item,idx)=>({
  id:item.id||`adv-${idx+1}`,
  indicator:item.indicator,
  category:item.category||'scam',
  severity:item.severity||'medium'
 })));
 const existing=await CyberLearningState.findOne({key:'default'});
 const nextVersion=(existing?.highestVersion||0)+1;
 const mergedActive=Array.from(new Set([...(existing?.activeDomains||[]),...(body.promoteDomains||[])]));
 const pending=normalized.map(n=>n.indicator).filter(ind=>!mergedActive.includes(ind));
 await CyberLearningState.findOneAndUpdate(
  {key:'default'},
  {highestVersion:nextVersion,activeDomains:mergedActive,pendingDomains:pending,hasPending:pending.length>0,lastAction:'ingest'},
  {upsert:true,returnDocument:'after'}
 );
 await recordCyberAudit(r.user!.userId,'CYBER_LEARNING_INGESTED',undefined,String(nextVersion),{ingestedCount:normalized.length,activeCount:mergedActive.length});
 return s.json({version:nextVersion,ingestedCount:normalized.length,activeDomains:mergedActive,pendingDomains:pending});
}));
router.post('/admin/learning/run-cycle',endpoint(async(r,s)=>{
 const body=z.strictObject({
  feedItems:z.array(z.object({
   id:z.string().optional(),
   indicator:z.string().trim().min(1),
   category:z.string().optional(),
   severity:z.string().optional()
  })).min(1).max(200),
  benignDataset:z.array(z.string().trim().min(1)).max(200),
  maliciousValidationDataset:z.array(z.string().trim().min(1)).max(200).optional()
 }).parse(r.body);
 const normalized=normalizeThreatAdvisories(body.feedItems.map((item,idx)=>({
  id:item.id||`feed-${idx+1}`,
  indicator:item.indicator,
  category:item.category||'scam',
  severity:item.severity||'high'
 })));
 const accepted:string[]=[];
 const rejected:string[]=[];
 const malSamples=body.maliciousValidationDataset||normalized.map(n=>n.indicator);
 for(const item of normalized){
  const res=generateAndValidateCandidateRule(malSamples,body.benignDataset,item.indicator);
  if(res.valid)accepted.push(item.indicator);
  else rejected.push(item.indicator);
 }
 const existing=await CyberLearningState.findOne({key:'default'});
 const nextVersion=(existing?.highestVersion||0)+1;
 const previousActive=existing?.activeDomains||[];
 const canaryActive=Array.from(new Set([...previousActive,...accepted]));
 const evalSamples=[
  ...malSamples.map(d=>({expectedThreat:true,detectedThreat:canaryActive.includes(d)})),
  ...body.benignDataset.map(d=>({expectedThreat:false,detectedThreat:canaryActive.includes(d)}))
 ];
 const rawMetrics=trackDetectionEffectiveness(evalSamples);
 const falsePositiveRate=rawMetrics.fp/Math.max(1,rawMetrics.fp+rawMetrics.tn);
 const metrics={...rawMetrics,falsePositiveRate};
 // Automatic rollback if false positive rate > 0
 const rolledBack=falsePositiveRate>0;
 const finalActive=rolledBack?previousActive:canaryActive;
 await CyberLearningState.findOneAndUpdate(
  {key:'default'},
  {highestVersion:nextVersion,activeDomains:finalActive,pendingDomains:rejected,hasPending:rejected.length>0,lastAction:rolledBack?'rollback':'cycle-promote'},
  {upsert:true,returnDocument:'after'}
 );
 await recordCyberAudit(r.user!.userId,'CYBER_LEARNING_CYCLE',undefined,String(nextVersion),{accepted:accepted.length,rejected:rejected.length,rolledBack});
 return s.json({version:nextVersion,accepted,rejected,rolledBack,metrics,activeDomains:finalActive});
}));
router.post('/admin/learning/schedule-tick',endpoint(async(r,s)=>{
 const body=z.strictObject({
  feedSource:z.string().trim().min(1).max(80),
  commerciallyPermitted:z.boolean(),
  simulateFeedFailure:z.boolean().optional(),
  feedItems:z.array(z.object({id:z.string().optional(),indicator:z.string().trim().min(1),category:z.string().optional(),severity:z.string().optional()})).max(200).default([]),
  benignDataset:z.array(z.string().trim().min(1)).max(200).default([])
 }).parse(r.body);
 if(!body.commerciallyPermitted){
  await recordCyberAudit(r.user!.userId,'CYBER_LEARNING_FEED_REJECTED',undefined,body.feedSource,{reason:'not-commercially-permitted'});
  return s.status(403).json({message:'Only commercially permitted feeds may be ingested.',ingested:false});
 }
 if(body.simulateFeedFailure){
  await CyberLearningState.findOneAndUpdate({key:'default'},{lastAction:'feed-error'},{upsert:true});
  await CyberLearningScheduler.findOneAndUpdate(
   {key:'default'},
   {$set:{lastRunAt:new Date(),lastError:'Upstream feed unreachable'},$inc:{consecutiveFailures:1,totalRuns:1}},
   {upsert:true}
  );
  await recordCyberAudit(r.user!.userId,'CYBER_LEARNING_FEED_FAILED',undefined,body.feedSource,{error:'Upstream feed unreachable'});
  return s.status(502).json({message:'Threat feed unavailable; existing signed rules preserved.',preserved:true});
 }
 const normalized=normalizeThreatAdvisories(body.feedItems.map((it,idx)=>({id:it.id||`sched-${idx+1}`,indicator:it.indicator,category:it.category||'scam',severity:it.severity||'high'})));
 const existing=await CyberLearningState.findOne({key:'default'});
 const nextVersion=(existing?.highestVersion||0)+1;
 const previousActive=existing?.activeDomains||[];
 const accepted:string[]=[];
 const rejected:string[]=[];
 const mal=normalized.map(n=>n.indicator);
 for(const item of normalized){
  if(generateAndValidateCandidateRule(mal,body.benignDataset,item.indicator).valid)accepted.push(item.indicator);
  else rejected.push(item.indicator);
 }
 const merged=Array.from(new Set([...previousActive,...accepted]));
 await CyberLearningState.findOneAndUpdate(
  {key:'default'},
  {highestVersion:nextVersion,activeDomains:merged,pendingDomains:rejected,hasPending:rejected.length>0,lastAction:'scheduled-tick'},
  {upsert:true,returnDocument:'after'}
 );
 await CyberLearningScheduler.findOneAndUpdate(
  {key:'default'},
  {$set:{lastRunAt:new Date(),nextRunAt:new Date(Date.now()+3600000),consecutiveFailures:0,lastError:''},$inc:{totalRuns:1}},
  {upsert:true}
 );
 await recordCyberAudit(r.user!.userId,'CYBER_LEARNING_SCHEDULED_TICK',undefined,String(nextVersion),{feedSource:body.feedSource,accepted:accepted.length,rejected:rejected.length});
 return s.json({version:nextVersion,feedSource:body.feedSource,accepted,rejected,activeDomains:merged,llmCalls:0});
}));
router.use((r:AuthenticatedRequest,s,next)=>r.user?.agencyId&&['agency_admin','recruiter'].includes(r.user.role)?next():denied(s));
router.post('/demo',endpoint(async(r,s)=>{
 const n=z.object({engine}).strict().parse(r.body).engine;
 const sample=engineExamples.find(x=>x.engine===n);
 if(!sample)return s.sendStatus(404);
 return s.json({...analyze(n,sample.input),demo:true});
}));
async function context(r:AuthenticatedRequest){
 const {agencyId,userId}=r.user!;
 const [org,t,config]=await Promise.all([
 Organization.findOne({agencyId}).select('owner members').lean(),
 CyberTerm.findOne({agencyId,startsAt:{$lte:new Date()}}).sort({startsAt:-1,_id:-1}),policy()]);
 const owner=!!org&&String(org.owner)===userId;
 const member=owner||!!org?.members.some(m=>m.active&&String(m.userId)===userId);
 const seat=t?.seats.find(a=>a.userId===userId);
 return {agencyId,userId,org,t,owner,member,seat,config};
}
router.get('/dashboard',endpoint(async(r,s)=>{
 const {agencyId,userId,t,owner,member,seat,config}=await context(r);
 const active=member&&isCurrent(t);
 const visible=!!t&&member&&(owner||!!seat);
 return s.json({...config,owner,examples:engineExamples,myStatus:visible?seat?.status??null:null,
 subscription:visible?{active,plan:t!.plan,expiresAt:t!.expiresAt}:null,
 notice:active?'Only configured on-demand checks are available. No continuous monitoring.':visible?'Coverage inactive. Review renewal with the owner.':'Commercial activation closed. Synthetic demonstrations only.',
 seats:owner&&t?t.seats.map(a=>({userId:a.userId,status:a.status,devices:a.devices.length})):[],
 devices:visible?seat?.devices.map(({id,label,kind})=>({id,label,kind}))??[]:[],
 incidents:await CyberIncident.find({agencyId,userId}).select('-_id engine findings at').sort({at:-1}).limit(100).lean()
 });
}));
router.delete('/seats/:userId',endpoint(async(r,s)=>{
 const {t,owner,userId}=await context(r);
 const target=id.parse(r.params.userId);
 if(!t||(!owner&&target!==userId))return denied(s);
 t.seats.pull({userId:target});
 await t.save();return s.json({removed:true});
}));
router.delete('/devices/:id',endpoint(async(r,s)=>{
 const {seat,t,agencyId,userId}=await context(r);
 const deviceId=z.string().uuid().parse(r.params.id);
 if(!t||!seat?.devices.some(d=>d.id===deviceId))return denied(s);
 seat.devices.pull({id:deviceId});
 await t.save();
 await recordCyberAudit(userId,'CYBER_DEVICE_REMOVED',agencyId,deviceId);
 return s.json({removed:true});
}));
router.get('/audit',endpoint(async(r,s)=>{
 const {agencyId,owner}=await context(r);
 if(!owner)return denied(s);
 const logs=await CyberAuditLog.find({agencyId}).select('-_id actorUserId action targetId metadata at').sort({at:-1}).limit(100).lean();
 return s.json({logs});
}));
router.post('/offboard',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner)return denied(s);
 const target=id.parse(r.body?.userId);
 const existing=t.seats.find(a=>a.userId===target);
 if(!existing)return s.status(404).json({message:'Seat not found.'});
 t.seats.pull({userId:target});
 await t.save();
 await recordCyberAudit(userId,'CYBER_EMPLOYEE_OFFBOARDED',agencyId,target,{removedDevices:existing.devices.length});
 return s.json({offboarded:true,removedDevices:existing.devices.length});
}));
router.post('/sos',endpoint(async(r,s)=>{
 const {agencyId,userId}=await context(r);
 const args=z.strictObject({
  incidentType:z.enum(['digital_arrest','upi_fraud','remote_access','account_hack','other']),
  summary:z.string().trim().min(3).max(600),
  trustedContactName:z.string().trim().max(80).optional()
 }).parse(r.body);
 const sos=await CyberEmergencySos.create({agencyId,userId,...args});
 await recordCyberAudit(userId,'CYBER_EMERGENCY_SOS',agencyId,String(sos._id),{incidentType:args.incidentType});
 return s.status(201).json({
  recorded:true,
  helpline:'1930',
  portal:'https://cybercrime.gov.in',
  checklist:[
   'Call 1930 immediately or report on cybercrime.gov.in within the golden hour',
   'Freeze compromised bank/UPI accounts via your bank helpline',
   'Disconnect remote-access apps (AnyDesk/TeamViewer) and turn off mobile data/Wi-Fi if coerced',
   'Never delete call logs, screenshots, or transaction UTRs'
  ]
 });
}));
router.post('/firewall/evaluate',endpoint(async(r,s)=>{
 const {t,member,owner,agencyId,userId}=await context(r);
 if(!t||!member||!isCurrent(t))return denied(s,'An active paid subscription is required.');
 const parsed=actionSchema.parse(r.body);
 if(parsed.action==='tool'||parsed.action==='agent-payment'){
  const ks=await CyberKillSwitch.findOne({agencyId}).lean();
  if(ks?.aiAgentsHalted){
   await recordCyberAudit(userId,'CYBER_FIREWALL_KILLSWITCH_BLOCK',agencyId,parsed.action,{reason:ks.reason});
   return s.json({decision:'RESTRICT',reasons:['AI agents halted by owner emergency kill-switch: '+ks.reason],aiAgentsHalted:true,previewOnly:false});
  }
 }
 // Server-enforced boundary: non-owners cannot self-authorize high-impact actions
 const serverContext={...parsed,authorized:owner?parsed.authorized:false};
 const result=decideAction(serverContext);
 await recordCyberAudit(userId,'CYBER_FIREWALL_EVALUATED',agencyId,parsed.action,{decision:result.decision});
 return s.json({...result,previewOnly:true});
}));
router.post('/dlp-scan',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=capabilitySchemas.dlp.parse(r.body);
 const res=scanTextDlpAndSecrets(body.content);
 await recordCyberAudit(userId,'CYBER_DLP_SCAN',agencyId,undefined,{findingsCount:res.findings.length});
 return s.json(res);
}));
router.post('/verify-gst-invoice',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=capabilitySchemas.document.parse(r.body);
 const res=inspectDocumentAndInvoice(body);
 await recordCyberAudit(userId,'CYBER_DOCUMENT_GST_INSPECT',agencyId,body.invoiceNumber||body.fileName,{quarantine:res.quarantineRecommended});
 return s.json(res);
}));
router.post('/web-domain-check',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=capabilitySchemas.webDomain.parse(r.body);
 const res=inspectWebAndDomain(body);
 await recordCyberAudit(userId,'CYBER_WEB_DOMAIN_CHECK',agencyId,body.candidateDomain,{findingsCount:res.findings.length});
 return s.json(res);
}));
router.get('/cso-report',endpoint(async(r,s)=>{
 const {agencyId,userId,owner,config}=await context(r);
 const filter=owner?{agencyId}:{agencyId,userId};
 const incidents=await CyberIncident.find(filter).select('engine findings at -_id').sort({at:-1}).limit(250).lean();
 const safeIncidents=owner?incidents.map(i=>({engine:i.engine||1,findings:i.findings.map(()=>'redacted'),at:i.at})):incidents.map(i=>({engine:i.engine||1,findings:i.findings,at:i.at}));
 return s.json(buildCsoSummary(safeIncidents,config.enabled));
}));
router.post('/ai-kill-switch',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner||!isCurrent(t))return denied(s,'Organization owner with active subscription required.');
 const active=z.strictObject({shutdown:z.boolean(),reason:z.string().trim().min(3).max(200)}).parse(r.body);
 await CyberKillSwitch.findOneAndUpdate(
  {agencyId},
  {aiAgentsHalted:active.shutdown,reason:active.reason,updatedByUserId:userId,updatedAt:new Date()},
  {upsert:true,returnDocument:'after'}
 );
 await recordCyberAudit(userId,'CYBER_AI_KILL_SWITCH',agencyId,agencyId,{shutdown:active.shutdown,reason:active.reason});
 return s.json({aiAgentsHalted:active.shutdown,reason:active.reason,enforced:true});
}));
router.post('/backups',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({
  backupName:z.string().trim().min(1).max(120),
  category:z.enum(['tally','billing','gst_records','hr_docs','general']).optional(),
  plaintextPayload:z.string().min(1).max(65536),
  passphrase:z.string().min(12).max(128)
 }).parse(r.body);
 const created=await createEncryptedBackup({agencyId:agencyId!,createdByUserId:userId,...body});
 await recordCyberAudit(userId,'CYBER_BACKUP_CREATED',agencyId,String(created._id),{category:body.category||'general'});
 return s.status(201).json({
  backupId:String(created._id),
  backupName:created.backupName,
  category:created.category,
  plaintextSha256:created.plaintextSha256,
  isolated:created.isolated,
  immutable:created.immutable
 });
}));
router.post('/backups/:id/restore',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const backupId=id.parse(r.params.id);
 const body=z.strictObject({passphrase:z.string().min(12).max(128)}).parse(r.body);
 try{
  const restored=await verifyAndRestoreBackup({backupId,agencyId:agencyId!,passphrase:body.passphrase});
  await recordCyberAudit(userId,'CYBER_BACKUP_RESTORED',agencyId,backupId,{verified:restored.verified});
  return s.json({...restored,integrityVerified:restored.verified,plaintextPayload:restored.restoredPayload});
 }catch(err){
  const msg=err instanceof Error?err.message:'Backup verification failed';
  return s.status(400).json({message:msg,integrityVerified:false});
 }
}));
router.delete('/backups/:id',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const backupId=id.parse(r.params.id);
 const doc=await CyberEncryptedBackup.findOne({_id:backupId,agencyId}).select('immutable createdAt').lean();
 if(!doc)return s.status(404).json({message:'Backup not found.'});
 if(doc.immutable){
  await recordCyberAudit(userId,'CYBER_BACKUP_DELETE_BLOCKED',agencyId,backupId,{reason:'immutable-retention'});
  return s.status(403).json({message:'Immutable backup cannot be deleted during retention window.',deleted:false});
 }
 return s.status(403).json({message:'Deletion disabled.',deleted:false});
}));
router.get('/backups/readiness',endpoint(async(r,s)=>{
 const {t,seat,agencyId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const backups=await CyberEncryptedBackup.find({agencyId}).select('category immutable lastRestoreVerifiedAt createdAt').sort({createdAt:-1}).limit(100).lean();
 const failureAlerts=await CyberAuditLog.countDocuments({agencyId,action:{$in:['CYBER_BACKUP_FAILED','CYBER_BACKUP_DELETE_BLOCKED']}});
 const lastVerified=backups.find(b=>b.lastRestoreVerifiedAt)?.lastRestoreVerifiedAt||null;
 return s.json({
  totalBackups:backups.length,
  retentionProtectedCount:backups.filter(b=>b.immutable).length,
  lastRestoreVerifiedAt:lastVerified,
  failureAlertsCount:failureAlerts,
  readiness:backups.length>0&&lastVerified?'VERIFIED':'PENDING_RESTORE_TEST'
 });
}));
router.post('/endpoint/scan-file',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({
  fileName:z.string().trim().min(1).max(160),
  contentBase64:z.string().min(1).max(262144),
  runDefenderCli:z.boolean().optional()
 }).parse(r.body);
 const buf=Buffer.from(body.contentBase64,'base64');
 const scan=await scanBufferWithEndpointEngine(buf,body.fileName,{runDefenderCli:body.runDefenderCli});
 await recordCyberAudit(userId,'CYBER_ENDPOINT_FILE_SCAN',agencyId,body.fileName,{clean:scan.clean,engine:scan.engine,threatName:scan.threatName});
 return s.json(scan);
}));
router.post('/endpoint/quarantine',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({fileName:z.string().trim().min(1).max(160),contentBase64:z.string().min(1).max(262144),threatName:z.string().trim().min(1).max(160)}).parse(r.body);
 const item=await quarantineSuspiciousFile({agencyId:agencyId!,userId,...body});
 await recordCyberAudit(userId,'CYBER_ENDPOINT_QUARANTINED',agencyId,String(item._id),{fileName:body.fileName,threatName:body.threatName});
 return s.status(201).json({quarantineId:String(item._id),sha256:item.sha256,status:item.status});
}));
router.post('/endpoint/quarantine/:id/restore',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const quarantineId=id.parse(r.params.id);
 const restored=await restoreQuarantinedFile({quarantineId,agencyId:agencyId!});
 await recordCyberAudit(userId,'CYBER_ENDPOINT_QUARANTINE_RESTORED',agencyId,quarantineId,{sha256:restored.sha256});
 return s.json(restored);
}));
router.post('/endpoint/ransomware-check',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({
  renameCountPerMinute:z.number().int().min(0).max(100000),
  highEntropyWrites:z.number().int().min(0).max(100000),
  canaryFileTouched:z.boolean(),
  suspiciousExtensionMutations:z.array(z.string().trim().max(32)).max(100).default([])
 }).parse(r.body);
 const res=detectRansomwareBehavior(body);
 if(res.ransomwareSuspected)await recordCyberAudit(userId,'CYBER_RANSOMWARE_ALERT',agencyId,undefined,{severity:res.severity,indicators:res.indicators});
 return s.json(res);
}));
router.post('/backups/schedule',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner||!isCurrent(t))return denied(s,'Organization owner with active subscription required.');
 const body=z.strictObject({
  folderPath:z.string().trim().min(1).max(260),
  category:z.enum(['tally','billing','gst_records','hr_docs','general']).default('tally'),
  cadenceHours:z.number().int().min(1).max(168).default(24),
  retentionDays:z.number().int().min(7).max(3650).default(90)
 }).parse(r.body);
 let safePath:string;
 try{safePath=validateAuthorizedBackupFolder(body.folderPath);}catch(err){return s.status(400).json({message:err instanceof Error?err.message:'Invalid backup folder'});}
 const sched=await CyberBackupSchedule.findOneAndUpdate(
  {agencyId:agencyId!,folderPath:safePath},
  {createdByUserId:userId,category:body.category,cadenceHours:body.cadenceHours,retentionDays:body.retentionDays,enabled:true},
  {upsert:true,returnDocument:'after'}
 );
 await recordCyberAudit(userId,'CYBER_BACKUP_SCHEDULED',agencyId,String(sched._id),{category:body.category,cadenceHours:body.cadenceHours});
 return s.status(201).json({scheduleId:String(sched._id),folderPath:sched.folderPath,category:sched.category,cadenceHours:sched.cadenceHours,retentionDays:sched.retentionDays});
}));
router.post('/guards/financial-check',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({
  kind:z.enum(['merchant_qr','refund','employee_fraud','bank_takeover','card_fraud','crypto_scam']),
  expectedPayee:z.string().optional(),scannedPayee:z.string().optional(),
  refundAuthorized:z.boolean().optional(),amountPaise:z.number().int().min(0).optional(),
  newDeviceLogin:z.boolean().optional(),passwordChangedRecently:z.boolean().optional(),
  otpShared:z.boolean().optional(),promisedGuaranteedReturnPct:z.number().optional()
 }).parse(r.body);
 const res=evaluateFinancialFraudControls(body);
 if(res.decision!=='ALLOW')await recordCyberAudit(userId,'CYBER_FINANCIAL_GUARD_ALERT',agencyId,body.kind,{decision:res.decision});
 return s.json(res);
}));
router.post('/guards/identity-check',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({
  kind:z.enum(['email_takeover','whatsapp_security','social_compromise','session_theft','oauth_app','synthetic_identity','business_impersonation']),
  forwardingRuleAdded:z.boolean().optional(),unknownLinkedDevice:z.boolean().optional(),
  ipJumpMinutes:z.number().optional(),cookieExportAttempt:z.boolean().optional(),
  unverifiedOAuthScopes:z.array(z.string()).optional(),identityAgeDays:z.number().optional(),
  lookalikeDomain:z.string().optional(),officialDomain:z.string().optional()
 }).parse(r.body);
 const res=evaluateIdentityThreatControls(body);
 if(res.decision!=='ALLOW')await recordCyberAudit(userId,'CYBER_IDENTITY_GUARD_ALERT',agencyId,body.kind,{decision:res.decision});
 return s.json(res);
}));
router.put('/governance/policy',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner||!isCurrent(t))return denied(s,'Organization owner with active subscription required.');
 const body=z.strictObject({
  retentionDays:z.number().int().min(30).max(3650).default(365),
  encryptionRequired:z.boolean().default(true),
  requireHumanApprovalAbovePaise:z.number().int().min(0).default(500000),
  familySeatsEnabled:z.boolean().default(false),
 }).parse(r.body);
 const doc=await CyberGovernancePolicy.findOneAndUpdate({agencyId:agencyId!},{...body,updatedByUserId:userId},{upsert:true,returnDocument:'after'});
 await recordCyberAudit(userId,'CYBER_GOVERNANCE_POLICY_UPDATED',agencyId,String(doc._id),body);
 return s.json(doc);
}));
router.post('/governance/training-complete',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const doc=await CyberGovernancePolicy.findOneAndUpdate({agencyId:agencyId!},{$addToSet:{trainingCompletedUserIds:userId}},{upsert:true,returnDocument:'after'});
 await recordCyberAudit(userId,'CYBER_EMPLOYEE_TRAINING_COMPLETED',agencyId,userId);
 return s.json({completedCount:doc.trainingCompletedUserIds.length});
}));
router.post('/governance/phishing-simulation',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner||!isCurrent(t))return denied(s,'Organization owner with active subscription required.');
 const doc=await CyberGovernancePolicy.findOneAndUpdate({agencyId:agencyId!},{$inc:{phishingSimulationCount:1}},{upsert:true,returnDocument:'after'});
 await recordCyberAudit(userId,'CYBER_PHISHING_SIMULATION_RECORDED',agencyId,String(doc._id));
 return s.json({phishingSimulationCount:doc.phishingSimulationCount});
}));
router.post('/data/share-evaluate',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({
  publicLinkEnabled:z.boolean().optional(),bulkExportRows:z.number().int().min(0).optional(),
  encryptedAtRest:z.boolean().optional(),publicBucketAcl:z.boolean().optional(),recipientVerified:z.boolean().optional()
 }).parse(r.body);
 const res=evaluateDataSharingAndStorage(body);
 if(res.decision==='RESTRICT')await recordCyberAudit(userId,'CYBER_DATA_SHARING_RESTRICTED',agencyId,undefined,{findings:res.findings});
 return s.json(res);
}));
router.post('/agents/register',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner||!isCurrent(t))return denied(s,'Organization owner with active subscription required.');
 const body=z.strictObject({agentName:z.string().trim().min(2).max(80),allowedTools:z.array(z.string().trim().min(1)).max(30)}).parse(r.body);
 const agent=await CyberAgentRegistry.create({agencyId:agencyId!,agentName:body.agentName,agentTokenHash:createDeterministicAgentTokenHash(body.agentName+Date.now()),allowedTools:body.allowedTools});
 await recordCyberAudit(userId,'CYBER_AI_AGENT_REGISTERED',agencyId,String(agent._id),{agentName:body.agentName});
 return s.status(201).json({agentId:String(agent._id),agentName:agent.agentName,active:agent.active});
}));
router.post('/agents/security-check',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({
  memoryWriteText:z.string().optional(),trainingSamplePoisonScore:z.number().optional(),
  modelDigestSha256:z.string().optional(),expectedModelDigestSha256:z.string().optional(),
  peerAgentSigned:z.boolean().optional(),generatedPayload:z.string().optional()
 }).parse(r.body);
 const res=evaluateAiAgentSupplyAndMemory(body);
 if(res.blocked)await recordCyberAudit(userId,'CYBER_AI_SUPPLY_BLOCKED',agencyId,undefined,{findings:res.findings});
 return s.json(res);
}));
router.post('/vendors',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner||!isCurrent(t))return denied(s,'Organization owner with active subscription required.');
 const body=z.strictObject({
  vendorName:z.string().trim().min(2).max(120),riskTier:z.enum(['low','medium','high','critical']).default('medium'),
  allowedScopes:z.array(z.string()).max(20).default([]),artifactSha256:z.string().optional()
 }).parse(r.body);
 const v=await CyberVendorRecord.create({agencyId:agencyId!,...body});
 await recordCyberAudit(userId,'CYBER_VENDOR_REGISTERED',agencyId,String(v._id),{vendorName:body.vendorName,riskTier:body.riskTier});
 return s.status(201).json({vendorId:String(v._id),accessRevoked:v.accessRevoked});
}));
router.post('/vendors/:id/revoke',endpoint(async(r,s)=>{
 const {t,owner,agencyId,userId}=await context(r);
 if(!t||!owner||!isCurrent(t))return denied(s,'Organization owner with active subscription required.');
 const vendorId=id.parse(r.params.id);
 const v=await CyberVendorRecord.findOneAndUpdate({_id:vendorId,agencyId:agencyId!},{accessRevoked:true,breachAlerted:true},{returnDocument:'after'});
 if(!v)return s.status(404).json({message:'Vendor not found.'});
 await recordCyberAudit(userId,'CYBER_VENDOR_REVOKED',agencyId,vendorId,{vendorName:v.vendorName});
 return s.json({vendorId,accessRevoked:v.accessRevoked});
}));
router.post('/endpoint/host-audit',endpoint(async(r,s)=>{
 const {t,seat,agencyId,userId}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const hostAudit=await inspectLocalHostProcessesAndSockets();
 await recordCyberAudit(userId,'CYBER_HOST_PROCESS_SOCKET_AUDIT',agencyId,undefined,{processCount:hostAudit.processCount,findingsCount:hostAudit.findings.length});
 return s.json(hostAudit);
}));
router.get('/security/supply-chain',endpoint(async(r,s)=>{
 const {t,member}=await context(r);
 if(!t||!member||!isCurrent(t))return denied(s,'An active paid subscription is required.');
 const criticalFiles=[
  'src/services/cyberEngines.ts',
  'src/services/cyberLearning.ts',
  'src/services/cyberBackup.ts',
  'src/services/cyberEndpoint.ts',
 ];
 const baseline=generateRuntimeIntegrityBaseline(criticalFiles);
 const integrity=verifyAgentRuntimeIntegrity(criticalFiles,baseline);
 const dependencies=auditProjectDependencies('package.json');
 const releaseManifest=signSoftwareReleaseManifest([
  {name:'cybershield-android-apk',filePath:'../shield-frontend/clients/android/app/build/outputs/apk/debug/app-debug.apk',version:'0.1.0'},
  {name:'cybershield-windows-exe',filePath:'../shield-frontend/clients/windows/build/CyberShield.exe',version:'0.1.0'},
 ]);
 return s.json({integrity,dependencies,releaseManifest});
}));
router.post('/endpoint/apk-inspect',endpoint(async(r,s)=>{
 const {t,seat}=await context(r);
 if(!t||!seat||seat.status!=='accepted'||!isCurrent(t))return denied(s,'An active paid subscription and accepted seat are required.');
 const body=z.strictObject({fileName:z.string().min(1),permissions:z.array(z.string()).max(100),magicHex:z.string().optional()}).parse(r.body);
 return s.json(inspectApkManifestAndPermissions(body));
}));
router.post('/cso/continuity-plan',endpoint(async(r,s)=>{
 const {t,member,agencyId}=await context(r);
 if(!t||!member||!isCurrent(t))return denied(s,'An active paid subscription is required.');
 const body=z.strictObject({companyName:z.string().min(1),industry:z.string().min(1)}).parse(r.body);
 const hasEncryptedBackups=(await CyberEncryptedBackup.countDocuments({agencyId:agencyId!}))>0;
 const hasRestoredTest=(await CyberEncryptedBackup.countDocuments({agencyId:agencyId!,restoreTested:true}))>0;
 const hasIncidentChecklist=(await CyberEmergencySos.countDocuments({agencyId:agencyId!}))>=0;
 return s.json(generateRecoveryAndCompliancePlan({...body,hasEncryptedBackups,hasRestoredTest,hasIncidentChecklist}));
}));
router.post('/security/posture-check',endpoint(async(r,s)=>{
 const {t,member,agencyId,userId}=await context(r);
 if(!t||!member||!isCurrent(t))return denied(s,'An active paid subscription is required.');
 const body=z.strictObject({
  endpoint:z.record(z.string(),z.unknown()).optional(),
  network:z.record(z.string(),z.unknown()).optional(),
  cloud:z.record(z.string(),z.unknown()).optional(),
  agentIntegrity:z.record(z.string(),z.unknown()).optional(),
 }).parse(r.body);
 const endpointResult=body.endpoint?evaluateEndpointThreatManifest(body.endpoint as any):null;
 const networkResult=body.network?evaluateNetworkSecurityPosture(body.network as any):null;
 const cloudResult=body.cloud?evaluateCloudAndWorkloadPosture(body.cloud as any):null;
 const agentResult=body.agentIntegrity?evaluateAgentAndDistributionIntegrity(body.agentIntegrity as any):null;
 const matchedControlIds=[...new Set([
  ...(endpointResult?.matchedControlIds||[]),
  ...(networkResult?.matchedControlIds||[]),
  ...(cloudResult?.matchedControlIds||[]),
  ...(agentResult?.matchedControlIds||[]),
 ])];
 const totalFindings=(endpointResult?.findings.length||0)+(networkResult?.findings.length||0)+(cloudResult?.findings.length||0)+(agentResult?.findings.length||0);
 const overallStatus=totalFindings>0?'ALERT':'PASS';
 await recordCyberAudit(userId,'CYBER_POSTURE_CHECK',agencyId,overallStatus,{totalFindings,matchedControlIds});
 return s.json({overallStatus,endpoint:endpointResult,network:networkResult,cloud:cloudResult,agentIntegrity:agentResult,matchedControlIds,totalFindings});
}));
router.get('/rules/bundle',endpoint(async(r,s)=>{
 const {t,member}=await context(r);
 if(!t||!member||!isCurrent(t))return denied(s,'An active paid subscription is required.');
 const state=await CyberLearningState.findOne({key:'default'}).lean();
 const version=state?.highestVersion||1;
 const activeDomains=(state?.activeDomains||[]).slice().sort();
 const digestSha256=createHash('sha256').update(`${version}|${activeDomains.join(',')}|`).digest('hex');
 const signedBundle=signRuleDistributionBundle({version,activeDomains});
 return s.json({
  version,
  activeDomains,
  digestSha256,
  ...signedBundle,
  lastAction:state?.lastAction||'none',
  signed:true
 });
}));
router.post(['/invite','/accept','/devices','/analyze'],endpoint(async(r,s)=>{
 const {t,seat,member,owner,org,agencyId,userId,config}=await context(r);
 if(!t||!member||!isCurrent(t))return denied(s,'An active paid subscription is required.');
 if(r.path==='/invite'){
  if(!owner)return denied(s);
  const email=z.string().trim().email().parse(r.body?.email).toLowerCase();
  const person=await User.findOne({agencyId,email,status:'active'}).select('_id');
  const target=String(person?._id);
  if(!person||!(target===userId||org?.members.some(m=>m.active&&String(m.userId)===target)))return denied(s,'Select an active company member.');
  if(t.seats.some(a=>a.userId===target)||t.seats.length>=t.plan.employees)return s.status(409).json({message:'Already invited or seat limit reached.'});
  t.seats.push({userId:target,status:'invited',devices:[]});await t.save();
  await Notification.create({userId:target,title:'CyberShield invitation',message:'Open Add-ons → CyberShield to review your invitation and consent.',type:'info'});
  await recordCyberAudit(userId,'CYBER_SEAT_INVITED',agencyId,target);
  return s.json({invited:true});
 }
 if(!seat)return denied(s);
 if(r.path==='/accept'){
  z.object({consent:z.literal(true)}).strict().parse(r.body);
  seat.status='accepted';seat.acceptedAt=new Date();await t.save();
  await recordCyberAudit(userId,'CYBER_SEAT_ACCEPTED',agencyId,userId);
  return s.json({accepted:true});
 }
 if(seat.status!=='accepted')return denied(s);
 if(r.path==='/devices'){
  const d=z.object({consent:z.literal(true),label:z.string().trim().min(1).max(80),kind:z.enum(['mobile','computer'])}).strict().parse(r.body);
  if(seat.devices.length>=t.plan.devices)return s.status(409).json({message:'Device limit reached.'});
  const deviceId=randomUUID();
  seat.devices.push({id:deviceId,kind:d.kind,label:d.label,consentedAt:new Date()});await t.save();
  await recordCyberAudit(userId,'CYBER_DEVICE_ENROLLED',agencyId,deviceId,{kind:d.kind});
  return s.json({id:deviceId});
 }
 const request=z.object({engine,deviceId:z.string().uuid(),input:z.record(z.string(),z.unknown())}).strict().parse(r.body);
 if(!seat.devices.some(d=>d.id===request.deviceId)||!config.enabled.includes(request.engine))return denied(s);
 if(request.engine===14){
  const ks=await CyberKillSwitch.findOne({agencyId}).lean();
  if(ks?.aiAgentsHalted)return s.status(423).json({message:'AI agents halted by owner emergency kill-switch.',aiAgentsHalted:true,reason:ks.reason});
 }
 if(JSON.stringify(request.input).length>32768)return s.sendStatus(413);
 let result;
 try{result=analyze(request.engine,request.input)}catch{return s.status(400).json({message:'Invalid check input.'})}
 if(result.findings.length)await CyberIncident.create({agencyId,userId,engine:request.engine,findings:result.findings});
 return s.json(result);
}));
export default router;
