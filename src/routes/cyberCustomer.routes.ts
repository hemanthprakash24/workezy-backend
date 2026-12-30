import { Router, Request, Response } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  CUSTOMER_ACCOUNT_TYPES,
  CUSTOMER_PAID_PLANS,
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
import { CyberCheckoutError, cyberCheckoutMode, quoteCyberPurchase, createCyberOrder, verifyCyberOrder, getCyberOrderStatus, isCyberCustomerActive } from '../services/cyberCustomerBilling.js';

const router = Router();

function getCustomerFromReq(req: Request) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return token ? verifyCustomerToken(token) : null;
}

router.get('/public/catalog', (_req: Request, res: Response) => {
  res.json({
    paidOnly: true,
    freePlansAvailable: false,
    freeTrialsAvailable: false,
    liveCheckoutEnabled: cyberCheckoutMode() === 'live',
    checkoutEnabled: cyberCheckoutMode() !== 'disabled',
    checkoutMode: cyberCheckoutMode(),
    plans: CUSTOMER_PAID_PLANS,
    accountTypes: CUSTOMER_ACCOUNT_TYPES,
    partnerTypes: PARTNER_TYPES,
  });
});

router.post('/customer/register', async (req: Request, res: Response) => {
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

router.post('/customer/login', async (req: Request, res: Response) => {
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
  return res.json({
    customerId: String(customer._id),
    email: customer.email,
    fullName: customer.fullName,
    accountType: customer.accountType,
    subscriptionStatus: customer.subscriptionStatus,
    planCode: customer.planCode,
    deviceLimit: customer.deviceLimit,
    devices: customer.devices,
    familyMembersCount, // Privacy: never returns family members' private activity
    annualExpiresAt: customer.annualExpiresAt || null,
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
    const body = z.strictObject({planCode:z.string().min(2).max(40)}).parse(req.body);
    return res.json({ success:true, ...await quoteCyberPurchase(auth.cyberCustomerId,body.planCode) });
  } catch(e) { return replyCheckoutError(res,e); }
});
router.post('/customer/checkout/create-order', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({success:false,message:'Authentication required.'});
  try {
    const body = z.strictObject({
      planCode:z.string().min(2).max(40), requestId:z.string().uuid(),
      policyAccepted:z.literal(true), policyVersion:z.literal('v1.0-2026-12-15'),
    }).parse(req.body);
    const order = await createCyberOrder(auth.cyberCustomerId,body.planCode,body.requestId,body.policyVersion);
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

router.post('/customer/devices', async (req: Request, res: Response) => {
  const auth = getCustomerFromReq(req);
  if (!auth) return res.status(401).json({ message: 'Authentication required.' });
  const customer = await CyberCustomerAccount.findById(auth.cyberCustomerId);
  if (!customer || !isCyberCustomerActive(customer)) {
    return res.status(403).json({ message: 'An active paid Cyber THaD subscription is required.' });
  }
  if(customer.accountType==='family_member'){
    const sponsor=await CyberCustomerAccount.findById(customer.invitedByCustomerId).lean();
    if(!sponsor||!isCyberCustomerActive(sponsor))return res.status(403).json({message:'Sponsoring family subscription is inactive.'});
  }
  const body = z.strictObject({
    label: z.string().trim().min(1).max(80),
    kind: z.enum(['mobile', 'computer']),
  }).parse(req.body);
  if (customer.devices.length >= customer.deviceLimit) {
    return res.status(409).json({ message: 'Device limit reached for current paid plan.' });
  }
  const deviceId = randomUUID();
  customer.devices.push({ id: deviceId, label: body.label, kind: body.kind, enrolledAt: new Date() });
  await customer.save();
  return res.status(201).json({ deviceId });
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

  member.invitedByCustomerId = String(admin._id);
  await member.save();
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
  member.familyGroupId = admin.familyGroupId;
  member.subscriptionStatus = 'active';
  member.planCode = admin.planCode;
  member.deviceLimit = 2;
  member.annualExpiresAt = admin.annualExpiresAt;
  await member.save();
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

  const plan = CUSTOMER_PAID_PLANS.find((p) => p.code === body.planCode);
  if (!plan) return res.status(400).json({ message: 'Unknown paid Cyber THaD plan.' });

  const customer = await CyberCustomerAccount.findOne({ email: body.customerEmail.toLowerCase() });
  if (!customer) return res.status(404).json({ message: 'Registered Cyber THaD customer not found.' });

  if (!(plan.accountTypes as readonly string[]).includes(customer.accountType)) return res.status(400).json({message:'Plan incompatible with customer account type.'});
  const expiresAt = new Date(Date.now() + plan.months * 30 * 86400 * 1000);
  customer.subscriptionStatus = 'active';
  customer.planCode = plan.code;
  customer.deviceLimit = plan.devices;
  customer.memberLimit = plan.employees;
  customer.partnerReferralCode = partner.referralCode;
  customer.annualExpiresAt = expiresAt;
  await customer.save();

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

export default router;
