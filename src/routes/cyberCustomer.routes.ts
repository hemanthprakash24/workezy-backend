import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  CUSTOMER_ACCOUNT_TYPES,
  CyberCustomerAccount,
  CyberPartner,
  CyberPartnerActivation,
  PARTNER_TYPES,
  generatePartnerReferralCode,
  hashCustomerPassword,
  signCustomerToken,
  verifyCustomerPassword,
  verifyCustomerToken,
} from '../services/cyberCustomer.js';
import { recordCyberAudit } from '../services/cyberLicensing.js';
import { CyberCheckoutError, cyberCheckoutMode, quoteCyberPurchase, createCyberOrder, verifyCyberOrder, getCyberOrderStatus, isCyberCustomerActive, getCyberPurchasePlan, addCalendarMonths, syncCyberFamilySubscription } from '../services/cyberCustomerBilling.js';

import { createCyberDevicePairing, activateCyberDevice, heartbeatCyberDevice, authenticateCyberDevice, revokeCyberDevice, publicCyberDevice, getEffectiveDeviceLimit, requireActiveCyberCustomer } from '../services/cyberCustomerDevices.js';
import {
  buildAutomatedCsoDigest,
  deviceEventSchema,
  getCustomerIncidents,
  ingestDeviceSecurityEvent,
  resolveCustomerIncident,
} from '../services/cyberTelemetryAndCso.js';

import { getCyberCustomerPlanCatalog,loadCyberMonthlyPrices,saveCyberMonthlyPrices,sameCyberPlanTier } from '../services/cyberCustomerPricing.js';

import {
  analyzeCustomerScam,
  analyzeNetworkCctvRisk,
  analyzePrivacyDataRisk,
  analyzeUpiPaymentRisk,
  buildCustomerSecuritySummary,
  customerHealthSchema,
  customerScamSchema,
  networkCctvCheckSchema,
  privacyDataCheckSchema,
  saveCustomerHealthReport,
  upiRiskCheckSchema,
} from '../services/cyberCustomerProtection.js';
import {
  defenderConfirmationSchema,
  generateCustomerDailyReport,
  getCustomerNotifications,
  getCustomerRepairCentre,
  getCyberReleaseConfig,
  getOrCreateHybridState,
  hybridConfigUpdateSchema,
  markCustomerNotificationRead,
  pushSubscriptionSchema,
  recordCustomerDefenderConfirmation,
  removeCustomerPushSubscription,
  resolveCustomerRepairIssue,
  saveCustomerPushSubscription,
  syncCustomerHybridProtection,
  updateCustomerHybridConfig,
} from '../services/cyberHybridLaunch.js';

const router = Router();
router.use('/customer',(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const customerAuthLimit=rateLimit({windowMs:15*60_000,limit:30,standardHeaders:true,legacyHeaders:false});
const customerCheckLimit=rateLimit({windowMs:60_000,limit:60,standardHeaders:true,legacyHeaders:false});
const pairingRateLimit=rateLimit({windowMs:60_000,limit:30,standardHeaders:true,legacyHeaders:false});

function getCustomerFromReq(req: Request) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return token ? verifyCustomerToken(token) : null;
}

router.get('/public/catalog', async (_req: Request, res: Response) => {
  try {
    return res.json({
      paidOnly: true, freePlansAvailable: false, freeTrialsAvailable: false,
      liveCheckoutEnabled: cyberCheckoutMode() === 'live', checkoutEnabled: cyberCheckoutMode() !== 'disabled',
      checkoutMode: cyberCheckoutMode(), renewalType:'manual',
      plans: getCyberCustomerPlanCatalog(await loadCyberMonthlyPrices()),
      accountTypes: CUSTOMER_ACCOUNT_TYPES, partnerTypes: PARTNER_TYPES,
    });
  } catch(e){return res.status(503).json({message:'Plan catalogue unavailable.'});}
});
const monthlyPrice=z.number().int().min(100).max(1000000000).nullable();
router.get('/admin/customer-pricing',requireAuth,requireRole(ROLES.SUPER_ADMIN),async(_req,res)=>{
  try{return res.json({monthlyPrices:await loadCyberMonthlyPrices()});}catch(e){return res.status(503).json({message:'Price settings unavailable.'});}
});
router.put('/admin/customer-pricing',requireAuth,requireRole(ROLES.SUPER_ADMIN),async(req,res)=>{
  try {
    const prices=z.strictObject({personal_monthly:monthlyPrice,family_monthly:monthlyPrice,shop_msme_monthly:monthlyPrice,business_monthly:monthlyPrice}).parse(req.body);
    return res.json({monthlyPrices:await saveCyberMonthlyPrices(prices)});
  }catch(e){return res.status(e instanceof z.ZodError?400:503).json({message:'Unable to save price settings.'});}
});
router.post('/customer/register', customerAuthLimit, async (req: Request, res: Response) => {
  try {
    const body = z.strictObject({
      email: z.string().trim().email(),
      fullName: z.string().trim().min(2).max(100),
      accountType: z.enum(CUSTOMER_ACCOUNT_TYPES),
      password: z.string().min(8).max(128),
      partnerReferralCode: z.string().trim().max(32).optional(),
    }).parse(req.body);

    const existing = await CyberCustomerAccount.findOne({ email: body.email.toLowerCase() }).lean();
    if (existing) return res.status(409).json({ message: 'Account already registered.' });

    const familyGroupId = body.accountType === 'family_admin' ? randomUUID() : undefined;
    const customer = await CyberCustomerAccount.create({
      email: body.email.toLowerCase(),
      fullName: body.fullName,
      accountType: body.accountType,
      passwordHash: hashCustomerPassword(body.password),
      subscriptionStatus: 'inactive', // 100% paid: no free plans or trials
      familyGroupId,
      partnerReferralCode: body.partnerReferralCode?.toUpperCase() || '',
    });

    await recordCyberAudit(String(customer._id), 'CYBER_CUSTOMER_REGISTERED', undefined, String(customer._id), {
      accountType: body.accountType,
    });
    const token = signCustomerToken(String(customer._id), customer.accountType);
    return res.status(201).json({
      customerId: String(customer._id),
      accountType: customer.accountType,
      subscriptionStatus: customer.subscriptionStatus,
      token,
    });
  } catch (err) {
    if (err instanceof z.ZodError) return res.status(400).json({ message: 'Invalid registration details.' });
    return res.status(503).json({ message: 'Registration unavailable.' });
  }
});

router.post('/customer/login', customerAuthLimit, async (req: Request, res: Response) => {
  try {
    const body = z.strictObject({
      email: z.string().trim().email(),
      password: z.string().min(1).max(128),
    }).parse(req.body);
    const customer = await CyberCustomerAccount.findOne({ email: body.email.toLowerCase() });
    if (!customer || !verifyCustomerPassword(body.password, customer.passwordHash)) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }
    const token = signCustomerToken(String(customer._id), customer.accountType);
    return res.json({
      customerId: String(customer._id),
      accountType: customer.accountType,
      subscriptionStatus: customer.subscriptionStatus,
      token,
    });
  } catch {
    return res.status(400).json({ message: 'Invalid login payload.' });
  }
});

router.get('/customer/dashboard', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Authentication required.' });
  const customer = await CyberCustomerAccount.findById(auth.cyberCustomerId).select('-passwordHash').lean();
  if (!customer) return res.status(404).json({ message: 'Customer not found.' });

  let familyMembersCount = 0;
  if (customer.accountType === 'family_admin' && customer.familyGroupId) {
    familyMembersCount = await CyberCustomerAccount.countDocuments({
      familyGroupId: customer.familyGroupId,
      _id: { $ne: customer._id },
    });
  }
  let effectiveActive=false;try{await requireActiveCyberCustomer(customer);effectiveActive=true;}catch(e){if(!(e instanceof CyberCheckoutError))return res.status(503).json({message:'Unable to verify subscription.'});}
  return res.json({
    customerId: String(customer._id),
    email: customer.email,
    fullName: customer.fullName,
    accountType: customer.accountType,
    subscriptionStatus: effectiveActive?'active':'inactive',
    planCode: customer.planCode,
    deviceLimit: getEffectiveDeviceLimit(customer),
    devices: customer.devices.map(device=>publicCyberDevice(device)),
    familyMembersCount, // Privacy: never returns family members' private activity
    annualExpiresAt: customer.annualExpiresAt || null,
    subscriptionExpiresAt: customer.annualExpiresAt || null,
  });
});

function replyCheckoutError(res: Response, error: unknown) {
  if (error instanceof CyberCheckoutError) return res.status(error.statusCode).json({ success: false, message: error.message });
  if (error instanceof z.ZodError) return res.status(400).json({ success: false, message: 'Invalid checkout details.' });
  // Never reveal provider credentials, database errors, or private account data.
  return res.status(503).json({ success: false, message: 'Payment service unavailable. Check order status before trying again.' });
}

router.post('/customer/checkout/quote', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({success:false,message:'Authentication required.'});
  try {
    const body = z.strictObject({
      planCode:z.string().min(2).max(40),
      referralCode:z.string().trim().max(32).optional(),
    }).parse(req.body);
    return res.json({ success:true, ...await quoteCyberPurchase(auth.cyberCustomerId,body.planCode,body.referralCode) });
  } catch(e) { return replyCheckoutError(res,e); }
});
router.post('/customer/checkout/create-order', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({success:false,message:'Authentication required.'});
  try {
    const body = z.strictObject({
      planCode:z.string().min(2).max(40), requestId:z.string().uuid(),
      policyAccepted:z.literal(true), policyVersion:z.literal('v1.0-2026-12-15'),
      referralCode:z.string().trim().max(32).optional(),
    }).parse(req.body);
    const order = await createCyberOrder(auth.cyberCustomerId,body.planCode,body.requestId,body.policyVersion,body.referralCode);
    return res.json({success:true,order});
  } catch(e) { return replyCheckoutError(res,e); }
});
router.post('/customer/checkout/verify', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({success:false,message:'Authentication required.'});
  try {
    const body=z.strictObject({orderId:z.string().min(6).max(80),paymentId:z.string().min(6).max(80),signature:z.string().regex(/^[a-fA-F0-9]{64}$/)}).parse(req.body);
    const result=await verifyCyberOrder(auth.cyberCustomerId,body.orderId,body.paymentId,body.signature);
    return res.status(result.pending?202:200).json({success:!result.pending,...result});
  } catch(e) { return replyCheckoutError(res,e); }
});
router.get('/customer/checkout/orders/:orderId', async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({success:false,message:'Authentication required.'});
  try {
    const orderId=z.string().min(6).max(80).parse(req.params.orderId);
    return res.json({success:true,order:await getCyberOrderStatus(auth.cyberCustomerId,orderId)});
  } catch(e){return replyCheckoutError(res,e);}
});

function replyCustomerCheckError(res:Response,error:unknown){
  if(error instanceof CyberCheckoutError)return res.status(error.statusCode).json({success:false,message:error.message});
  if(error instanceof z.ZodError)return res.status(400).json({success:false,message:'Invalid check details.'});
  return res.status(503).json({success:false,message:'Safety check unavailable. Please verify independently.'});
}
router.post('/customer/checks/scam',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try {
    const body=customerScamSchema.parse(req.body);
    return res.json({success:true,report:await analyzeCustomerScam(auth.cyberCustomerId,body)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/checks/health',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    const body=customerHealthSchema.parse(req.body);
    return res.json({success:true,report:await saveCustomerHealthReport(auth.cyberCustomerId,body)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/checks/upi',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  if(process.env.CYBER_EXCLUDED_FINANCIAL_ENABLED!=='true'){
    return res.status(403).json({
      success:false,
      excludedFromCurrentScope:true,
      message:'UPI Shield and payment verification are excluded from the current commercial release.',
    });
  }
  try{
    const body=upiRiskCheckSchema.parse(req.body);
    return res.json({success:true,report:await analyzeUpiPaymentRisk(auth.cyberCustomerId,body)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/checks/media-impersonation',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    const { analyzeVoiceAndDeepfakeRisk } = await import('../services/cyberFinancialIntel.js');
    const report = analyzeVoiceAndDeepfakeRisk(req.body || {});
    return res.json({success:true,report});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/checks/network-cctv',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    const body=networkCctvCheckSchema.parse(req.body);
    return res.json({success:true,report:await analyzeNetworkCctvRisk(auth.cyberCustomerId,body)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/checks/privacy',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    const body=privacyDataCheckSchema.parse(req.body);
    return res.json({success:true,report:await analyzePrivacyDataRisk(auth.cyberCustomerId,body)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.get('/customer/security-summary',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    return res.json({success:true,summary:await buildCustomerSecuritySummary(auth.cyberCustomerId)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/devices/:deviceId/events',customerCheckLimit,async(req:Request,res:Response)=>{
  const header=req.headers.authorization||'';
  const cred=header.startsWith('Bearer ')?header.slice(7).trim():'';
  if(!cred)return res.status(401).json({message:'Device credential required.'});
  try{
    const deviceId=z.string().uuid().parse(req.params.deviceId);
    const devAuth=await authenticateCyberDevice(deviceId,cred);
    const body=deviceEventSchema.parse(req.body);
    const result=await ingestDeviceSecurityEvent(devAuth.customerId,deviceId,body);
    return res.status(result.deduplicated?200:201).json({success:true,...result});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.get('/customer/incidents',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    return res.json({success:true,incidents:await getCustomerIncidents(auth.cyberCustomerId)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/incidents/:id/resolve',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    const falsePositive=Boolean(req.body?.falsePositive);
    const incident=await resolveCustomerIncident(auth.cyberCustomerId,String(req.params.id),falsePositive);
    return res.json({success:true,incident});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.get('/customer/cso-summary',customerCheckLimit,async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Cyber THaD customer authentication required.'});
  try{
    return res.json({success:true,cso:await buildAutomatedCsoDigest(auth.cyberCustomerId)});
  }catch(e){return replyCustomerCheckError(res,e);}
});
router.post('/customer/devices', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Authentication required.' });
  try {
    const body=z.strictObject({label:z.string().trim().min(1).max(80),kind:z.enum(['mobile','computer'])}).parse(req.body);
    return res.status(201).json(await createCyberDevicePairing(auth.cyberCustomerId,body));
  } catch(e) { return replyCheckoutError(res,e); }
});
router.post('/customer/device-activation', pairingRateLimit, async(req:Request,res:Response)=>{
  try {
    const body=z.strictObject({pairingCode:z.string().regex(/^[A-Za-z0-9_-]{43}$/),platform:z.enum(['android','windows','macos','linux']),consent:z.literal(true)}).parse(req.body);
    return res.status(201).json(await activateCyberDevice(body.pairingCode,body.platform));
  } catch(e){return replyCheckoutError(res,e);}
});
router.post('/customer/devices/:deviceId/heartbeat',async(req:Request,res:Response)=>{
  try {
    const credential=(req.headers.authorization||'').replace(/^Bearer /,'');
    const deviceId=z.string().uuid().parse(req.params.deviceId);
    if(!/^[A-Za-z0-9_-]{43}$/.test(credential))return res.status(401).json({message:'Device credential required.'});
    z.strictObject({}).parse(req.body);
    return res.json(await heartbeatCyberDevice(deviceId,credential));
  } catch(e){return replyCheckoutError(res,e);}
});
router.delete('/customer/devices/:deviceId',async(req:Request,res:Response)=>{
  const auth=getCustomerFromReq(req);
  if(!auth)return res.status(401).json({message:'Authentication required.'});
  try {
    await revokeCyberDevice(auth.cyberCustomerId,z.string().uuid().parse(req.params.deviceId));
    return res.json({removed:true});
  } catch(e){return replyCheckoutError(res,e);}
});
router.post('/customer/family/invite', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Authentication required.' });
  const admin = await CyberCustomerAccount.findById(auth.cyberCustomerId);
  if (!admin || admin.accountType !== 'family_admin' || !isCyberCustomerActive(admin)) {
    return res.status(403).json({ message: 'Active paid Family Administrator subscription required.' });
  }
  const body = z.strictObject({ memberEmail: z.string().trim().email() }).parse(req.body);
  const member = await CyberCustomerAccount.findOne({ email: body.memberEmail.toLowerCase(), accountType: 'family_member' });
  if (!member) return res.status(404).json({ message: 'Registered family_member account not found.' });
  const count = await CyberCustomerAccount.countDocuments({ familyGroupId: admin.familyGroupId });
  if (count >= admin.memberLimit) return res.status(409).json({ message: 'Family member limit reached.' });

  const invited=await CyberCustomerAccount.updateOne({_id:member._id,accountType:'family_member',familyGroupId:{$exists:false},$or:[{invitedByCustomerId:{$exists:false}},{invitedByCustomerId:String(admin._id)}]},{$set:{invitedByCustomerId:String(admin._id)}});
  if(!invited.matchedCount)return res.status(409).json({message:'This member already belongs to a family or has another pending invitation.'});
  return res.json({ invited: true, memberId: String(member._id) });
});

router.post('/customer/family/accept', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Authentication required.' });
  const member = await CyberCustomerAccount.findById(auth.cyberCustomerId);
  if (!member || member.accountType !== 'family_member' || !member.invitedByCustomerId) {
    return res.status(403).json({ message: 'Pending family invitation not found.' });
  }
  const admin = await CyberCustomerAccount.findById(member.invitedByCustomerId).lean();
  if (!admin || !isCyberCustomerActive(admin) || !admin.familyGroupId) {
    return res.status(403).json({ message: 'Sponsoring family subscription is inactive.' });
  }
  z.strictObject({ consent: z.literal(true) }).parse(req.body);
  if(member.familyGroupId && member.familyGroupId!==admin.familyGroupId)return res.status(409).json({message:'Member already belongs to another family.'});
  // Backfill existing members before claiming a new slot, then claim atomically against the paid family limit.
  const existingMembers=await CyberCustomerAccount.find({familyGroupId:admin.familyGroupId,_id:{$ne:admin._id}}).select('_id').lean();
  await CyberCustomerAccount.updateOne({_id:admin._id},{$addToSet:{familyMemberSlots:{$each:existingMembers.map(m=>String(m._id))}}});
  const claim=await CyberCustomerAccount.updateOne({_id:admin._id,subscriptionStatus:'active',annualExpiresAt:{$gt:new Date()},memberLimit:admin.memberLimit,$or:[{familyMemberSlots:String(member._id)},{$expr:{$lt:[{$size:{$ifNull:['$familyMemberSlots',[]]}},Math.max(0,admin.memberLimit-1)]}}]},{$addToSet:{familyMemberSlots:String(member._id)}});
  if(!claim.matchedCount)return res.status(409).json({message:'Family member limit reached or subscription inactive.'});
  const joined=await CyberCustomerAccount.updateOne({_id:member._id,invitedByCustomerId:String(admin._id),$or:[{familyGroupId:{$exists:false}},{familyGroupId:admin.familyGroupId}]},{$set:{familyGroupId:admin.familyGroupId,subscriptionStatus:'active',planCode:admin.planCode,deviceLimit:2,annualExpiresAt:admin.annualExpiresAt}});
  if(!joined.matchedCount){
    await CyberCustomerAccount.updateOne({_id:admin._id},{$pull:{familyMemberSlots:String(member._id)}});
    return res.status(409).json({message:'Family invitation changed. Try again.'});
  }
  return res.json({ joined: true, familyGroupId: member.familyGroupId });
});

router.post('/partners/register', async (req: Request, res: Response) => {
  try {
    const body = z.strictObject({
      partnerName: z.string().trim().min(2).max(120),
      email: z.string().trim().email(),
      partnerType: z.enum(PARTNER_TYPES),
    }).parse(req.body);

    const existing = await CyberPartner.findOne({ email: body.email.toLowerCase() }).lean();
    if (existing) return res.status(409).json({ message: 'Partner email already registered.' });

    const partner = await CyberPartner.create({
      partnerName: body.partnerName,
      email: body.email.toLowerCase(),
      partnerType: body.partnerType,
      referralCode: generatePartnerReferralCode(body.partnerType),
      approved: false,
    });
    return res.status(201).json({
      partnerId: String(partner._id),
      referralCode: partner.referralCode,
      approved: partner.approved,
    });
  } catch {
    return res.status(400).json({ message: 'Invalid partner registration details.' });
  }
});

router.post('/partners/activate', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: Request, res: Response) => {
  const body = z.strictObject({
    referralCode: z.string().trim().min(3).max(32),
    customerEmail: z.string().trim().email(),
    planCode: z.string().trim().min(2).max(40),
    isRenewal: z.boolean().default(false),
  }).parse(req.body);

  const partner = await CyberPartner.findOne({ referralCode: body.referralCode.toUpperCase(), approved: true });
  if (!partner) return res.status(403).json({ message: 'Approved distribution partner required.' });

  const customer = await CyberCustomerAccount.findOne({ email: body.customerEmail.toLowerCase() });
  if (!customer) return res.status(404).json({ message: 'Registered Cyber THaD customer not found.' });

  let plan;try{plan=getCyberPurchasePlan(customer.accountType,body.planCode,await loadCyberMonthlyPrices());}catch(e){return replyCheckoutError(res,e);}
  if(isCyberCustomerActive(customer)&&!sameCyberPlanTier(customer.planCode,plan.code))return res.status(409).json({message:'Contact support to change subscription tier.'});
  const expiresAt=addCalendarMonths(isCyberCustomerActive(customer)?customer.annualExpiresAt!:new Date(),plan.months);
  customer.subscriptionStatus = 'active';
  customer.planCode = plan.code;
  customer.deviceLimit = plan.devices;
  customer.memberLimit = plan.employees;
  customer.partnerReferralCode = partner.referralCode;
  customer.annualExpiresAt = expiresAt;
  await customer.save();
  await syncCyberFamilySubscription(customer);

  const pct = body.isRenewal ? partner.renewalCommissionPct : partner.commissionPct;
  const commissionPaise = Math.round((plan.pricePaise * pct) / 100);
  await CyberPartnerActivation.create({
    partnerId: String(partner._id),
    customerId: String(customer._id),
    planCode: plan.code,
    amountPaise: plan.pricePaise,
    commissionPaise,
    isRenewal: body.isRenewal,
    annualExpiresAt: expiresAt,
  });
  partner.totalActivations += 1;
  partner.totalCommissionPaise += commissionPaise;
  await partner.save();

  // Privacy boundary: partner receives activation & commission summary only, ZERO private customer details
  return res.status(201).json({
    activated: true,
    planCode: plan.code,
    commissionPaise,
    totalActivations: partner.totalActivations,
    totalCommissionPaise: partner.totalCommissionPaise,
    annualExpiresAt: expiresAt,
  });
});

router.get('/public/release-status', async (_req: Request, res: Response) => {
  try {
    const release = await getCyberReleaseConfig();
    return res.json({ success: true, release });
  } catch {
    return res.status(503).json({ success: false, message: 'Release status unavailable.' });
  }
});

router.get('/customer/hybrid/config', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const state = await getOrCreateHybridState(auth.cyberCustomerId);
    return res.json({ success: true, config: state });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.put('/customer/hybrid/config', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const body = hybridConfigUpdateSchema.parse(req.body);
    const config = await updateCustomerHybridConfig(auth.cyberCustomerId, body);
    return res.json({ success: true, config });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.post('/customer/hybrid/sync', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const result = await syncCustomerHybridProtection(auth.cyberCustomerId);
    return res.json({ success: true, ...result });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.post('/customer/hybrid/defender-confirmation', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const body = defenderConfirmationSchema.parse(req.body);
    const confirmation = await recordCustomerDefenderConfirmation(auth.cyberCustomerId, body);
    return res.json({ success: true, confirmation });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.get('/customer/hybrid/daily-report', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const report = await generateCustomerDailyReport(auth.cyberCustomerId);
    return res.json({ success: true, report });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.get('/customer/hybrid/repair-centre', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const repairCentre = await getCustomerRepairCentre(auth.cyberCustomerId);
    return res.json({ success: true, ...repairCentre });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.post('/customer/hybrid/repair-centre/:issueId/resolve', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const issueId = z.string().min(1).max(160).parse(req.params.issueId);
    const result = await resolveCustomerRepairIssue(auth.cyberCustomerId, issueId);
    return res.json({ success: true, ...result });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.get('/customer/hybrid/notifications', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const notifications = await getCustomerNotifications(auth.cyberCustomerId);
    return res.json({ success: true, notifications });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.post('/customer/hybrid/notifications/:id/read', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const notification = await markCustomerNotificationRead(auth.cyberCustomerId, String(req.params.id));
    return res.json({ success: true, notification });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.post('/customer/hybrid/push-subscriptions', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const body = pushSubscriptionSchema.parse(req.body);
    const pushSubscriptions = await saveCustomerPushSubscription(auth.cyberCustomerId, body);
    return res.status(201).json({ success: true, pushSubscriptions });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

router.delete('/customer/hybrid/push-subscriptions', customerCheckLimit, async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Cyber THaD customer authentication required.' });
  try {
    const body = z.strictObject({ endpoint: z.string().url().max(1024) }).parse(req.body);
    const pushSubscriptions = await removeCustomerPushSubscription(auth.cyberCustomerId, body.endpoint);
    return res.json({ success: true, pushSubscriptions });
  } catch (e) {
    return replyCustomerCheckError(res, e);
  }
});

export default router;
