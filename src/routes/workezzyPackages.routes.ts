import { NextFunction, Request, Response, Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AuthenticatedRequest, requireAuth, requireRole } from '../middleware/auth.js';
import { verifyToken } from '../utils/jwt.js';
import { verifyCustomerToken } from '../services/cyberCustomer.js';
import { recordCyberAudit } from '../services/cyberLicensing.js';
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
}

interface PackageAuthRequest extends Request {
  subscriber?: SubscriberContext;
}

/**
 * Authenticates either a Workezzy JWT (agency/customer) or a CyberShield Customer JWT.
 */
function requireWorkezzyOrCyberCustomerAuth(req: PackageAuthRequest, res: Response, next: NextFunction) {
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
    if (payload.agencyId && (payload.role === 'agency_admin' || payload.role === 'recruiter')) {
      req.subscriber = {
        subscriberId: String(payload.agencyId),
        subscriberKind: 'agency',
      };
      return next();
    }
    if (payload.userId) {
      req.subscriber = {
        subscriberId: String(payload.userId),
        subscriberKind: 'customer',
      };
      return next();
    }
  } catch {
    // Fall through to CyberShield Customer JWT check
  }

  // 2. Try CyberShield Customer JWT
  const customer = verifyCustomerToken(token);
  if (customer) {
    req.subscriber = {
      subscriberId: String(customer.cyberCustomerId),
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

const updatePackageSchema = createPackageSchema.partial();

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

    return res.json({ success: true, packages });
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
    const { subscriberId, subscriberKind } = req.subscriber!;

    const subscriptions = await WorkezzyPackageSubscription.find({
      subscriberId,
      subscriberKind,
      parentStatus: 'active',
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

    return res.json({
      success: true,
      subscriberId,
      subscriberKind,
      activeDivisions: Array.from(activeDivisionsSet),
      entitlements: activeEntitlements,
      subscriptions: subscriptions.map((s) => ({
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
    const body = sandboxActivateSchema.parse(req.body);
    const { subscriberId, subscriberKind } = req.subscriber!;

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

// Admin routes: super_admin only
router.use('/admin', requireAuth, requireRole('super_admin'));

/**
 * POST /api/packages/admin
 */
router.post('/admin', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = createPackageSchema.parse(req.body);
    const pricing = computePackagePricing(body.items, body.discountedSellingPricePaise, body.gstPct);

    const pkg = await WorkezzyPackage.create({
      packageName: body.packageName,
      shortDescription: body.shortDescription,
      fullDescription: body.fullDescription,
      icon: body.icon,
      displayOrder: body.displayOrder,
      targetCustomerType: body.targetCustomerType,
      industry: body.industry,
      status: 'draft',
      commercialApproved: body.commercialApproved,
      items: body.items,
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

    const nextItems = body.items ?? existing.items;
    const nextDiscounted = body.discountedSellingPricePaise ?? existing.discountedSellingPricePaise;
    const nextGst = body.gstPct ?? existing.gstPct;
    const pricing = computePackagePricing(nextItems, nextDiscounted, nextGst);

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
