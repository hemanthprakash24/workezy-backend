import { NextFunction, Request, Response, Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AuthenticatedRequest, requireAuth, requireRole } from '../middleware/auth.js';
import { verifyToken } from '../utils/jwt.js';
import { verifyCustomerToken, CyberCustomerAccount } from '../services/cyberCustomer.js';
import { recordCyberAudit } from '../services/cyberLicensing.js';
import { BUNDLE_CATEGORIES, BUNDLE_OPTIONS, normalizeBundleItems, buildBundleQuote } from '../services/bundleCatalog.js';
import { getTargetEnvironment } from '../config/secrets.js';
import { Agency } from '../models/Agency.js';
import { AiCsoWorkspace } from '../services/aiChiefSales.js';
import { isCyberCustomerActive } from '../services/cyberCustomerBilling.js';
import {
  BILLING_PERIODS,
  IChildEntitlement,
  IWorkezzyPackageSubscription,
  PACKAGE_DIVISIONS,
  PackageDivision,
  PackageValidationError,
  SubscriberKind,
  UPGRADE_HANDLINGS,
  WorkezzyPackage,
  WorkezzyPackageSubscription,
  activatePackageSubscription,
  computePackagePricing,
} from '../services/workezzyPackages.js';

const router = Router();

interface SubscriberContext {
  subscriberId: string;
  subscriberKind: SubscriberKind;
  canViewBilling?: boolean;
  cyberCustomer?: boolean;
}

interface PackageAuthRequest extends Request {
  subscriber?: SubscriberContext;
}

/**
 * Authenticates either a Workezzy JWT (agency/customer) or a CyberShield Customer JWT.
 */
async function requireWorkezzyOrCyberCustomerAuth(req: PackageAuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Authentication required. No bearer token provided.' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  // 1. Try Workezzy JWT
  try {
    const payload = verifyToken(token);
    if (payload.isDemo || payload.role === 'demo_recruiter') {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Demo sessions cannot access package entitlements.',
      });
    }
    if (payload.userId) {
      return requireAuth(req as AuthenticatedRequest,res,()=>{
        if(payload.agencyId && (payload.role==='agency_admin'||payload.role==='recruiter')){
          const canViewBilling=Boolean((req as AuthenticatedRequest).organization?.permissions.includes('finance'));
          req.subscriber={subscriberId:String(payload.agencyId),subscriberKind:'agency',canViewBilling};
        } else if(payload.role==='candidate'){
          req.subscriber={subscriberId:String(payload.userId),subscriberKind:'customer'};
        } else return res.status(403).json({success:false,message:'This account cannot view bundle billing.'});
        next();
      });
    }
  } catch {
    // Fall through to CyberShield Customer JWT check
  }

  // 2. Try CyberShield Customer JWT
  const customer = verifyCustomerToken(token);
  if (customer) {
    if(!mongoose.Types.ObjectId.isValid(customer.cyberCustomerId)) return res.status(401).json({success:false,message:'Invalid customer session.'});
    if(process.env.NODE_ENV !== 'test' && !(await CyberCustomerAccount.exists({_id:customer.cyberCustomerId,accountType:customer.accountType}))) return res.status(401).json({success:false,message:'Invalid customer account.'});
    req.subscriber = {
      subscriberId: String(customer.cyberCustomerId),
      cyberCustomer: true,
      subscriberKind: 'customer',
    };
    return next();
  }

  return res.status(401).json({ success: false, message: 'Invalid or expired authentication token.' });
}

const packageItemSchema = z.strictObject({
  division: z.enum(PACKAGE_DIVISIONS),
  serviceCode: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(160),
  quantity: z.number().int().min(1).max(10000),
  regularPricePaise: z.number().int().min(0).safe(),
  limits: z.record(z.string(), z.unknown()).optional(),
});

const createPackageSchema = z.strictObject({
  packageName: z.string().trim().min(2).max(160),
  packageCode: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,79}$/).optional(),
  badge: z.string().trim().max(80).optional().default(''),
  availabilityNote: z.string().trim().max(400).optional().default(''),
  shortDescription: z.string().trim().max(400).optional().default(''),
  fullDescription: z.string().trim().max(4000).optional().default(''),
  icon: z.string().trim().max(80).optional().default('package'),
  displayOrder: z.number().int().min(0).max(100000).optional().default(0),
  targetCustomerType: z.string().trim().min(1).max(80).optional().default('all'),
  industry: z.string().trim().min(1).max(80).optional().default('general'),
  commercialApproved: z.boolean().optional().default(false),
  items: z.array(packageItemSchema).min(1).max(50),
  billingPeriod: z.enum(BILLING_PERIODS).optional().default('annual'),
  discountedSellingPricePaise: z.number().int().min(0).safe(),
  gstPct: z.number().min(0).max(100).optional().default(18),
  renewalPricePaise: z.number().int().min(0).safe().optional(),
  effectiveFrom: z.coerce.date().optional(),
  expiresAt: z.coerce.date().optional(),
});

const updatePackageSchema=z.strictObject({
  expectedVersion:z.number().int().min(1).optional(),
  packageName:z.string().trim().min(2).max(160).optional(),
  shortDescription:z.string().trim().max(400).optional(),fullDescription:z.string().trim().max(4000).optional(),
  icon:z.string().trim().max(80).optional(),displayOrder:z.number().int().min(0).max(100000).optional(),
  badge:z.string().trim().max(80).optional(),availabilityNote:z.string().trim().max(400).optional(),
  targetCustomerType:z.string().trim().min(1).max(80).optional(),industry:z.string().trim().min(1).max(80).optional(),
  commercialApproved:z.boolean().optional(),items:z.array(packageItemSchema).min(1).max(50).optional(),
  billingPeriod:z.enum(BILLING_PERIODS).optional(),discountedSellingPricePaise:z.number().int().min(0).safe().optional(),
  gstPct:z.number().min(0).max(100).optional(),renewalPricePaise:z.number().int().min(0).safe().optional(),
  effectiveFrom:z.coerce.date().optional(),expiresAt:z.coerce.date().optional(),
});

const sandboxActivateSchema = z.strictObject({
  packageId: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid packageId'),
  paymentOrderId: z.string().trim().min(1).max(128),
  upgradeHandling: z.enum(UPGRADE_HANDLINGS).optional().default('separate'),
});

function handleError(res: Response, err: unknown) {
  if (err instanceof z.ZodError) {
    return res.status(400).json({
      success: false,
      message: 'Validation failed.',
      errors: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  if ((err as any)?.code === 11000) return res.status(409).json({success:false,message:'Package code already exists.'});
  if (err instanceof PackageValidationError) {
    return res.status(err.statusCode).json({ success: false, message: err.message });
  }
  return res.status(500).json({ success: false, message: 'Package service error.' });
}

/**
 * GET /api/packages/public
 * Returns only published & commercially approved packages within their validity window.
 */
router.get('/public', async (_req: Request, res: Response) => {
  try {
    const now = new Date();
    const packages = await WorkezzyPackage.find({
      status: 'published',
      commercialApproved: true,
      $and: [
        { $or: [{ effectiveFrom: { $exists: false } }, { effectiveFrom: null }, { effectiveFrom: { $lte: now } }] },
        { $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }] },
      ],
    })
      .sort({ displayOrder: 1, createdAt: -1 })
      .lean();

    const visible = packages.flatMap((pkg: any) => {
      try {
        const quote = buildBundleQuote(pkg, now);
        return [{_id:pkg._id,packageCode:pkg.packageCode||String(pkg._id),packageName:pkg.packageName,shortDescription:pkg.shortDescription,
          fullDescription:pkg.fullDescription,icon:pkg.icon,displayOrder:pkg.displayOrder,targetCustomerType:pkg.targetCustomerType,
          industry:pkg.industry,badge:pkg.badge,availabilityNote:pkg.availabilityNote,status:pkg.status,
          items:quote.items,billingPeriod:pkg.billingPeriod,totalRegularPricePaise:quote.totalRegularPricePaise,
          discountedSellingPricePaise:quote.discountedSellingPricePaise,discountPct:quote.discountPct,gstPct:quote.gstPct,
          taxPaise:quote.taxPaise,totalPayablePaise:quote.totalPayablePaise,checkoutAvailable:quote.checkoutAvailable,
          checkoutReason:quote.checkoutReason,version:pkg.version}];
      } catch { return []; } // Hide legacy or invalid unchecked commercial offers.
    });
    return res.json({ success: true, packages: visible });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * GET /api/packages/my-products
 * Returns active divisions & entitlements for the authenticated customer/organization
 * without leaking unpurchased divisions.
 */
router.get('/my-products', requireWorkezzyOrCyberCustomerAuth, async (req: PackageAuthRequest, res: Response) => {
  try {
    const now = new Date();
    const { subscriberId, subscriberKind, canViewBilling, cyberCustomer } = req.subscriber!;

    const subscriptions = await WorkezzyPackageSubscription.find({
      subscriberId,
      subscriberKind,
      parentStatus: 'active',
      ...(process.env.NODE_ENV === 'test' ? {} : {activationSource:'verified_payment'}),
    })
      .sort({ createdAt: -1 })
      .lean<IWorkezzyPackageSubscription[]>();

    const activeDivisionsSet = new Set<PackageDivision>();
    const activeEntitlements: Array<IChildEntitlement & { subscriptionId: string; packageId: string }> = [];

    for (const sub of subscriptions) {
      for (const ent of sub.childEntitlements) {
        if (ent.status === 'active' && new Date(ent.expiresAt).getTime() > now.getTime()) {
          activeDivisionsSet.add(ent.division);
          activeEntitlements.push({
            ...ent,
            subscriptionId: String(sub._id),
            packageId: String(sub.packageId),
          });
        }
      }
    }

    type ProductAccess={division:PackageDivision; productCode:string; access:'account_access'|'subscription'|'bundle'; workspacePath:string; expiresAt?:Date|null};
    const activeProducts:ProductAccess[]=[];
    const add=(row:ProductAccess)=>{if(!activeProducts.some(p=>p.productCode===row.productCode)){activeProducts.push(row);activeDivisionsSet.add(row.division);}};
    if(subscriberKind==='agency'){
      const agency=await Agency.findById(subscriberId).select('productAccountType verificationStatus aiCeoRental').lean();
      if(agency&&agency.verificationStatus!=='rejected'){
        if(agency.productAccountType!=='ai_chiefs_only') add({division:'hiresmart',productCode:'hiresmart',access:'account_access',workspacePath:'/agency'});
        const ceo=agency.aiCeoRental;
        if(ceo?.enabled&&(!ceo.expiresAt||ceo.expiresAt>now)) add({division:'ai_chiefs',productCode:'ai-ceo',access:'subscription',workspacePath:'/agency/ai-ceo',expiresAt:ceo.expiresAt});
        const cso=await AiCsoWorkspace.findOne({agencyId:subscriberId,active:true,subscriptionStatus:'active',$or:[{subscriptionExpiresAt:null},{subscriptionExpiresAt:{$gt:now}}]}).select('subscriptionExpiresAt').lean();
        if(cso) add({division:'ai_chiefs',productCode:'ai-cso',access:'subscription',workspacePath:'/agency/ai-cso',expiresAt:cso.subscriptionExpiresAt});
      }
    } else if(cyberCustomer){
      const customer=await CyberCustomerAccount.findById(subscriberId).select('subscriptionStatus annualExpiresAt accountType invitedByCustomerId familyGroupId').lean();
      if(customer&&isCyberCustomerActive(customer)){
        let active=true, expiresAt=customer.annualExpiresAt;
        if(customer.accountType==='family_member'){
          const sponsor=customer.invitedByCustomerId&&await CyberCustomerAccount.findById(customer.invitedByCustomerId).select('subscriptionStatus annualExpiresAt familyGroupId').lean();
          active=!!(sponsor&&isCyberCustomerActive(sponsor)&&customer.familyGroupId&&customer.familyGroupId===sponsor.familyGroupId);
          if(sponsor&&sponsor.annualExpiresAt&&(!expiresAt||sponsor.annualExpiresAt<expiresAt))expiresAt=sponsor.annualExpiresAt;
        }
        if(active)add({division:'cybershield',productCode:'cybershield',access:'subscription',workspacePath:'/cybershield/dashboard',expiresAt});
      }
    }
    // Legacy sandbox rows never imply native product access in production.
    // Only the independent product status above determines actual workspace access.
    return res.json({
      success: true,
      subscriberId,
      subscriberKind,
      activeDivisions: Array.from(activeDivisionsSet),
      activeProducts,
      entitlements: activeEntitlements,
      subscriptions: subscriberKind=== 'agency' && !canViewBilling ? [] : subscriptions.map((s) => ({
        subscriptionId: String(s._id),
        packageId: String(s.packageId),
        packageVersion: s.packageVersion,
        parentStatus: s.parentStatus,
        paymentOrderId: s.paymentOrderId,
        amountPaidPaise: s.amountPaidPaise,
        taxPaise: s.taxPaise,
        revenueAllocation: s.revenueAllocation,
        createdAt: s.createdAt,
      })),
    });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * POST /api/packages/sandbox-activate
 * Atomically activates a published, approved package for the authenticated subscriber.
 * Idempotent by paymentOrderId; rejects client-submitted prices.
 */
router.post('/sandbox-activate', requireWorkezzyOrCyberCustomerAuth, async (req: PackageAuthRequest, res: Response) => {
  try {
    if(process.env.NODE_ENV !== 'test' || getTargetEnvironment() === 'production') return res.status(410).json({success:false,message:'Sandbox activation is disabled. Verified payment is required.'});
    const body = sandboxActivateSchema.parse(req.body);
    const { subscriberId, subscriberKind, canViewBilling, cyberCustomer } = req.subscriber!;

    const result = await activatePackageSubscription({
      subscriberId,
      subscriberKind,
      packageId: body.packageId,
      paymentOrderId: body.paymentOrderId,
      upgradeHandling: body.upgradeHandling,
    });

    return res.status(result.idempotent ? 200 : 201).json({
      success: true,
      idempotent: result.idempotent,
      subscription: result.subscription,
    });
  } catch (err) {
    return handleError(res, err);
  }
});

router.get('/public/options', (_req, res) => res.json({success:true, options:BUNDLE_OPTIONS, categories:BUNDLE_CATEGORIES}));
router.get('/public/:id/quote', async (req,res)=>{
  try {
    if(!mongoose.Types.ObjectId.isValid(String(req.params.id))) throw new PackageValidationError('Invalid package id.');
    const pkg=await WorkezzyPackage.findById(req.params.id);
    if(!pkg) throw new PackageValidationError('Package not found.',404);
    return res.json({success:true,quote:buildBundleQuote(pkg)});
  } catch(err){return handleError(res,err);}
});
router.post('/checkout', (_req,res)=>res.status(503).json({success:false,message:'Use the verified business-owner quote and checkout flow. No payment has been taken.'}));

// Admin routes: super_admin only
router.use('/admin', requireAuth, requireRole('super_admin'));
router.get('/admin', async (_req,res)=>{
  try {
    const packages=await WorkezzyPackage.find({}).sort({displayOrder:1,createdAt:-1}).lean();
    return res.json({success:true,packages,options:BUNDLE_OPTIONS,categories:BUNDLE_CATEGORIES});
  }catch(err){return handleError(res,err);}
});

/**
 * POST /api/packages/admin
 */
router.post('/admin', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = createPackageSchema.parse(req.body);
    const items = normalizeBundleItems(body.items, body.billingPeriod);
    if(body.effectiveFrom && body.expiresAt && body.effectiveFrom >= body.expiresAt) throw new PackageValidationError('Validity start must precede expiration.');
    const pricing = computePackagePricing(items, body.discountedSellingPricePaise, body.gstPct);

    const pkg = await WorkezzyPackage.create({
      packageName: body.packageName,
      packageCode: body.packageCode ?? new mongoose.Types.ObjectId().toString(),
      badge: body.badge,
      availabilityNote: body.availabilityNote,
      shortDescription: body.shortDescription,
      fullDescription: body.fullDescription,
      icon: body.icon,
      displayOrder: body.displayOrder,
      targetCustomerType: body.targetCustomerType,
      industry: body.industry,
      status: 'draft',
      commercialApproved: body.commercialApproved,
      items,
      billingPeriod: body.billingPeriod,
      totalRegularPricePaise: pricing.totalRegularPricePaise,
      discountedSellingPricePaise: pricing.discountedSellingPricePaise,
      discountAmountPaise: pricing.discountAmountPaise,
      discountPct: pricing.discountPct,
      gstPct: pricing.gstPct,
      renewalPricePaise: body.renewalPricePaise ?? pricing.discountedSellingPricePaise,
      effectiveFrom: body.effectiveFrom,
      expiresAt: body.expiresAt,
      version: 1,
    });

    await recordCyberAudit(req.user!.userId, 'PACKAGE_CREATED', undefined, String(pkg._id), {
      packageName: pkg.packageName,
      discountedSellingPricePaise: pkg.discountedSellingPricePaise,
      divisions: Array.from(new Set(pkg.items.map((i: { division: PackageDivision }) => i.division))),
    });

    return res.status(201).json({ success: true, package: pkg, pricing });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * PUT /api/packages/admin/:id
 */
router.put('/admin/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid package id.' });
    }

    const body = updatePackageSchema.parse(req.body);
    const existing = await WorkezzyPackage.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Package not found.' });
    }

    if (body.expectedVersion !== undefined && body.expectedVersion !== existing.version) throw new PackageValidationError('Package has changed. Refresh before editing.',409);
    if (existing.status === 'archived') throw new PackageValidationError('Archived packages cannot be edited. Create a new package.',409);
    const nextItems = normalizeBundleItems(body.items ?? existing.items, body.billingPeriod ?? existing.billingPeriod);
    const effectiveFrom=body.effectiveFrom ?? existing.effectiveFrom;
    const expiresAt=body.expiresAt ?? existing.expiresAt;
    if(effectiveFrom && expiresAt && effectiveFrom >= expiresAt) throw new PackageValidationError('Validity start must precede expiration.');
    const nextDiscounted = body.discountedSellingPricePaise ?? existing.discountedSellingPricePaise;
    const nextGst = body.gstPct ?? existing.gstPct;
    const pricing = computePackagePricing(nextItems, nextDiscounted, nextGst);

    if (existing.status === 'published') existing.status='draft';
    if (body.badge !== undefined) existing.badge=body.badge;
    if (body.availabilityNote !== undefined) existing.availabilityNote=body.availabilityNote;
    if (body.packageName !== undefined) existing.packageName = body.packageName;
    if (body.shortDescription !== undefined) existing.shortDescription = body.shortDescription;
    if (body.fullDescription !== undefined) existing.fullDescription = body.fullDescription;
    if (body.icon !== undefined) existing.icon = body.icon;
    if (body.displayOrder !== undefined) existing.displayOrder = body.displayOrder;
    if (body.targetCustomerType !== undefined) existing.targetCustomerType = body.targetCustomerType;
    if (body.industry !== undefined) existing.industry = body.industry;
    if (body.commercialApproved !== undefined) existing.commercialApproved = body.commercialApproved;
    if (body.billingPeriod !== undefined) existing.billingPeriod = body.billingPeriod;
    if (body.effectiveFrom !== undefined) existing.effectiveFrom = body.effectiveFrom;
    if (body.expiresAt !== undefined) existing.expiresAt = body.expiresAt;

    existing.items = nextItems;
    existing.totalRegularPricePaise = pricing.totalRegularPricePaise;
    existing.discountedSellingPricePaise = pricing.discountedSellingPricePaise;
    existing.discountAmountPaise = pricing.discountAmountPaise;
    existing.discountPct = pricing.discountPct;
    existing.gstPct = pricing.gstPct;
    if (body.discountedSellingPricePaise !== undefined && body.renewalPricePaise === undefined) existing.renewalPricePaise=pricing.discountedSellingPricePaise;
    if (body.renewalPricePaise !== undefined) {
      existing.renewalPricePaise = body.renewalPricePaise;
    }
    existing.version = (existing.version || 1) + 1;

    await existing.save();

    await recordCyberAudit(req.user!.userId, 'PACKAGE_UPDATED', undefined, String(existing._id), {
      version: existing.version,
      discountedSellingPricePaise: existing.discountedSellingPricePaise,
    });

    return res.json({ success: true, package: existing, pricing });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * POST /api/packages/admin/:id/publish
 */
router.post('/admin/:id/publish', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid package id.' });
    }

    const pkg = await WorkezzyPackage.findById(id);
    if (!pkg) {
      return res.status(404).json({ success: false, message: 'Package not found.' });
    }

    if(pkg.status === 'archived') throw new PackageValidationError('Archived packages cannot be published. Create a new package.',409);
    if(!pkg.commercialApproved) throw new PackageValidationError('Explicit commercial approval is required before publishing.');
    pkg.items=normalizeBundleItems(pkg.items,pkg.billingPeriod);
    if(pkg.effectiveFrom && pkg.expiresAt && pkg.effectiveFrom >= pkg.expiresAt) throw new PackageValidationError('Invalid validity window.');
    // Validate pricing rules before publishing (e.g. paid-only CyberShield)
    computePackagePricing(pkg.items, pkg.discountedSellingPricePaise, pkg.gstPct);

    pkg.status = 'published';
    await pkg.save();

    await recordCyberAudit(req.user!.userId, 'PACKAGE_PUBLISHED', undefined, String(pkg._id), {
      commercialApproved: pkg.commercialApproved,
      version: pkg.version,
    });

    return res.json({ success: true, package: pkg });
  } catch (err) {
    return handleError(res, err);
  }
});

/**
 * POST /api/packages/admin/:id/archive
 */
router.post('/admin/:id/archive', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid package id.' });
    }

    const pkg = await WorkezzyPackage.findById(id);
    if (!pkg) {
      return res.status(404).json({ success: false, message: 'Package not found.' });
    }

    pkg.status = 'archived';
    await pkg.save();

    await recordCyberAudit(req.user!.userId, 'PACKAGE_ARCHIVED', undefined, String(pkg._id), {
      version: pkg.version,
    });

    return res.json({ success: true, package: pkg });
  } catch (err) {
    return handleError(res, err);
  }
});

export default router;
