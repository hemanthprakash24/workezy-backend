import {Router,Response} from 'express';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {rateLimit} from 'express-rate-limit';
import {requireAuth,AuthenticatedRequest} from '../middleware/auth.js';
import {Organization} from '../models/Organization.js';
import {User} from '../models/User.js';
import {Notification} from '../models/Notification.js';
import {catalog,CyberPolicy,CyberTerm,CyberIncident,policy,isCurrent} from '../services/cyberLicensing.js';
import {analyze,engineExamples} from '../services/cyberEngines.js';

const router=Router();
const id=z.string().regex(/^[a-f0-9]{24}$/i);
const engine=z.number().int().min(1).max(16);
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
router.get('/admin',endpoint(async(_,s)=>s.json({...await policy(),subscriptions:await CyberTerm.find().select('agencyId expiresAt revoked').sort({expiresAt:-1}).limit(500).lean()})));
router.put('/admin',endpoint(async(r,s)=>{
 const snapshot=catalog.parse(r.body);
 await CyberPolicy.create({actor:r.user!.userId,snapshot});
 return s.json(snapshot);
}));
router.post('/admin/revoke',endpoint(async(r,s)=>{
 const agencyId=id.parse(r.body?.agencyId);
 const result=await CyberTerm.updateMany({agencyId,revoked:false,expiresAt:{$gt:new Date()}},{$set:{revoked:true,revokedBy:r.user!.userId},$inc:{__v:1}});
 return s.json({revoked:result.modifiedCount});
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
 const {seat,t}=await context(r);
 const deviceId=z.string().uuid().parse(r.params.id);
 if(!t||!seat?.devices.some(d=>d.id===deviceId))return denied(s);
 seat.devices.pull({id:deviceId});
 await t.save();return s.json({removed:true});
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
  return s.json({invited:true});
 }
 if(!seat)return denied(s);
 if(r.path==='/accept'){
  z.object({consent:z.literal(true)}).strict().parse(r.body);
  seat.status='accepted';seat.acceptedAt=new Date();await t.save();return s.json({accepted:true});
 }
 if(seat.status!=='accepted')return denied(s);
 if(r.path==='/devices'){
  const d=z.object({consent:z.literal(true),label:z.string().trim().min(1).max(80),kind:z.enum(['mobile','computer'])}).strict().parse(r.body);
  if(seat.devices.length>=t.plan.devices)return s.status(409).json({message:'Device limit reached.'});
  const deviceId=randomUUID();
  seat.devices.push({id:deviceId,kind:d.kind,label:d.label,consentedAt:new Date()});await t.save();
  return s.json({id:deviceId});
 }
 const request=z.object({engine,deviceId:z.string().uuid(),input:z.record(z.string(),z.unknown())}).strict().parse(r.body);
 if(!seat.devices.some(d=>d.id===request.deviceId)||!config.enabled.includes(request.engine))return denied(s);
 if(JSON.stringify(request.input).length>32768)return s.sendStatus(413);
 let result;
 try{result=analyze(request.engine,request.input)}catch{return s.status(400).json({message:'Invalid check input.'})}
 if(result.findings.length)await CyberIncident.create({agencyId,userId,engine:request.engine,findings:result.findings});
 return s.json(result);
}));
export default router;
