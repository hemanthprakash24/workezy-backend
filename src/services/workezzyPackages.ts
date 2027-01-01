import mongoose, { Document, Schema, model } from 'mongoose';
import { getTargetEnvironment } from '../config/secrets.js';

export const PACKAGE_DIVISIONS = ['cybershield', 'ai_chiefs', 'hiresmart'] as const;
export type PackageDivision = (typeof PACKAGE_DIVISIONS)[number];

export const PACKAGE_STATUSES = ['draft', 'published', 'archived'] as const;
export type PackageStatus = (typeof PACKAGE_STATUSES)[number];

export const BILLING_PERIODS = ['monthly', 'quarterly', 'half_yearly', 'annual', 'custom'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

export const SUBSCRIBER_KINDS = ['customer', 'agency'] as const;
export type SubscriberKind = (typeof SUBSCRIBER_KINDS)[number];

export const SUBSCRIPTION_PARENT_STATUSES = ['active', 'cancelled', 'refunded'] as const;
export type SubscriptionParentStatus = (typeof SUBSCRIPTION_PARENT_STATUSES)[number];

export const ENTITLEMENT_STATUSES = ['active', 'cancelled', 'expired', 'refunded'] as const;
export type EntitlementStatus = (typeof ENTITLEMENT_STATUSES)[number];

export const UPGRADE_HANDLINGS = ['extend', 'prorate', 'separate'] as const;
export type UpgradeHandling = (typeof UPGRADE_HANDLINGS)[number];

export interface IPackageItem {
  division: PackageDivision;
  serviceCode: string;
  label: string;
  quantity: number;
  regularPricePaise: number;
  limits?: Record<string, unknown>;
}

export interface IRevenueAllocation {
  division: PackageDivision;
  amountPaise: number;
}

export interface IChildEntitlement {
  division: PackageDivision;
  serviceCode: string;
  status: EntitlementStatus;
  limits?: Record<string, unknown>;
  expiresAt: Date;
}

export interface IWorkezzyPackage extends Document {
  packageName: string;
  packageCode?: string;
  badge?: string;
  availabilityNote?: string;
  shortDescription: string;
  fullDescription: string;
  icon: string;
  displayOrder: number;
  targetCustomerType: string;
  industry: string;
  status: PackageStatus;
  commercialApproved: boolean;
  items: IPackageItem[];
  billingPeriod: BillingPeriod;
  totalRegularPricePaise: number;
  discountedSellingPricePaise: number;
  discountAmountPaise: number;
  discountPct: number;
  gstPct: number;
  renewalPricePaise: number;
  effectiveFrom?: Date;
  expiresAt?: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface IWorkezzyPackageSubscription extends Document {
  subscriberId: string;
  subscriberKind: SubscriberKind;
  packageId: mongoose.Types.ObjectId;
  packageVersion: number;
  purchasedItems: IPackageItem[];
  parentStatus: SubscriptionParentStatus;
  activationSource?: 'sandbox_test' | 'verified_payment';
  childEntitlements: IChildEntitlement[];
  upgradeHandling: UpgradeHandling;
  paymentOrderId: string;
  capturedPaymentId?: string;
  amountPaidPaise: number;
  taxPaise: number;
  revenueAllocation: IRevenueAllocation[];
  createdAt: Date;
  updatedAt: Date;
}

const PackageItemSchema = new Schema<IPackageItem>(
  {
    division: { type: String, enum: PACKAGE_DIVISIONS, required: true },
    serviceCode: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    regularPricePaise: { type: Number, required: true, min: 0 },
    limits: { type: Schema.Types.Mixed, default: {} },
  },
  { _id: false },
);

const WorkezzyPackageSchema = new Schema<IWorkezzyPackage>(
  {
    packageName: { type: String, required: true, trim: true },
    packageCode: { type: String, trim: true, lowercase: true, immutable: true, unique: true, sparse: true },
    badge: { type: String, default: '' },
    availabilityNote: { type: String, default: '' },
    shortDescription: { type: String, default: '', trim: true },
    fullDescription: { type: String, default: '', trim: true },
    icon: { type: String, default: 'package' },
    displayOrder: { type: Number, default: 0, index: true },
    targetCustomerType: { type: String, default: 'all', trim: true },
    industry: { type: String, default: 'general', trim: true },
    status: { type: String, enum: PACKAGE_STATUSES, default: 'draft', index: true },
    commercialApproved: { type: Boolean, default: false, index: true },
    items: { type: [PackageItemSchema], required: true, validate: [(v: IPackageItem[]) => v.length > 0, 'At least one item is required'] },
    billingPeriod: { type: String, enum: BILLING_PERIODS, default: 'annual' },
    totalRegularPricePaise: { type: Number, required: true, min: 0 },
    discountedSellingPricePaise: { type: Number, required: true, min: 0 },
    discountAmountPaise: { type: Number, required: true, min: 0 },
    discountPct: { type: Number, required: true, min: 0, max: 100 },
    gstPct: { type: Number, default: 18, min: 0, max: 100 },
    renewalPricePaise: { type: Number, required: true, min: 0 },
    effectiveFrom: { type: Date },
    expiresAt: { type: Date },
    version: { type: Number, default: 1, min: 1 },
  },
  { timestamps: true },
);

WorkezzyPackageSchema.index({ status: 1, commercialApproved: 1, displayOrder: 1 });

export const WorkezzyPackage =
  mongoose.models.WorkezzyPackage || model<IWorkezzyPackage>('WorkezzyPackage', WorkezzyPackageSchema);

const ChildEntitlementSchema = new Schema<IChildEntitlement>(
  {
    division: { type: String, enum: PACKAGE_DIVISIONS, required: true },
    serviceCode: { type: String, required: true, trim: true },
    status: { type: String, enum: ENTITLEMENT_STATUSES, default: 'active' },
    limits: { type: Schema.Types.Mixed, default: {} },
    expiresAt: { type: Date, required: true },
  },
  { _id: false },
);

const RevenueAllocationSchema = new Schema<IRevenueAllocation>(
  {
    division: { type: String, enum: PACKAGE_DIVISIONS, required: true },
    amountPaise: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const WorkezzyPackageSubscriptionSchema = new Schema<IWorkezzyPackageSubscription>(
  {
    subscriberId: { type: String, required: true, index: true },
    subscriberKind: { type: String, enum: SUBSCRIBER_KINDS, required: true },
    packageId: { type: Schema.Types.ObjectId, ref: 'WorkezzyPackage', required: true, index: true },
    packageVersion: { type: Number, required: true, min: 1 },
    purchasedItems: { type: [PackageItemSchema], required: true },
    parentStatus: { type: String, enum: SUBSCRIPTION_PARENT_STATUSES, default: 'active', index: true },
    activationSource:{type:String,enum:['sandbox_test','verified_payment']},
    childEntitlements: { type: [ChildEntitlementSchema], required: true },
    upgradeHandling: { type: String, enum: UPGRADE_HANDLINGS, default: 'separate' },
    paymentOrderId: { type: String, required: true, unique: true, trim: true },
    capturedPaymentId: { type:String, trim:true, unique:true, sparse:true },
    amountPaidPaise: { type: Number, required: true, min: 0 },
    taxPaise: { type: Number, required: true, min: 0 },
    revenueAllocation: { type: [RevenueAllocationSchema], required: true },
  },
  { timestamps: true },
);

WorkezzyPackageSubscriptionSchema.index({ subscriberId: 1, subscriberKind: 1, parentStatus: 1 });

export const WorkezzyPackageSubscription =
  mongoose.models.WorkezzyPackageSubscription ||
  model<IWorkezzyPackageSubscription>('WorkezzyPackageSubscription', WorkezzyPackageSubscriptionSchema);

export interface PackagePricingResult {
  totalRegularPricePaise: number;
  discountedSellingPricePaise: number;
  discountAmountPaise: number;
  discountPct: number;
  gstPct: number;
  taxPaise: number;
  totalPayablePaise: number;
  revenueAllocation: IRevenueAllocation[];
}

export class PackageValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PackageValidationError';
    this.statusCode = statusCode;
  }
}

/**
 * Server-side pricing calculator & validator for multi-division packages.
 * Guarantees no negative prices/discounts, enforces paid-only CyberShield,
 * and computes exact proportional revenueAllocation without double-counting.
 */
export function computePackagePricing(
  items: IPackageItem[],
  discountedSellingPricePaise: number,
  gstPct = 18,
): PackagePricingResult {
  if (!Array.isArray(items) || items.length === 0) {
    throw new PackageValidationError('Package must include at least one item.');
  }

  if (typeof discountedSellingPricePaise !== 'number' || !Number.isFinite(discountedSellingPricePaise) || !Number.isInteger(discountedSellingPricePaise)) {
    throw new PackageValidationError('discountedSellingPricePaise must be a finite integer in paise.');
  }

  if (typeof gstPct !== 'number' || !Number.isFinite(gstPct) || gstPct < 0 || gstPct > 100) {
    throw new PackageValidationError('gstPct must be between 0 and 100.');
  }

  const divisionRegularTotals = new Map<PackageDivision, number>();
  let totalRegularPricePaise = 0;
  let hasCyberShield = false;

  for (const item of items) {
    if (!PACKAGE_DIVISIONS.includes(item.division)) {
      throw new PackageValidationError(`Invalid division: ${String(item.division)}`);
    }
    if (!item.serviceCode || typeof item.serviceCode !== 'string' || !item.serviceCode.trim()) {
      throw new PackageValidationError('Each package item must have a non-empty serviceCode.');
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new PackageValidationError(`Item ${item.serviceCode} quantity must be an integer >= 1.`);
    }
    if (!Number.isInteger(item.regularPricePaise) || item.regularPricePaise < 0) {
      throw new PackageValidationError(`Item ${item.serviceCode} regularPricePaise must be a non-negative integer.`);
    }

    if (item.division === 'cybershield') {
      hasCyberShield = true;
    }

    const lineTotal = item.regularPricePaise * item.quantity;
    if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(totalRegularPricePaise + lineTotal)) {
      throw new PackageValidationError('Package price exceeds safe integer bounds.');
    }

    totalRegularPricePaise += lineTotal;
    divisionRegularTotals.set(
      item.division,
      (divisionRegularTotals.get(item.division) ?? 0) + lineTotal,
    );
  }

  if (discountedSellingPricePaise < 0) {
    throw new PackageValidationError('discountedSellingPricePaise cannot be negative.');
  }

  if (discountedSellingPricePaise > totalRegularPricePaise) {
    throw new PackageValidationError(
      'discountedSellingPricePaise cannot exceed totalRegularPricePaise (negative discounts are not allowed).',
    );
  }

  if (hasCyberShield && discountedSellingPricePaise <= 0) {
    throw new PackageValidationError('Packages containing CyberShield items must be paid (discountedSellingPricePaise > 0).');
  }

  const discountAmountPaise = totalRegularPricePaise - discountedSellingPricePaise;
  const discountPct =
    totalRegularPricePaise > 0
      ? Number(((discountAmountPaise / totalRegularPricePaise) * 100).toFixed(2))
      : 0;
  const taxPaise = Math.round((discountedSellingPricePaise * gstPct) / 100);
  const totalPayablePaise = discountedSellingPricePaise + taxPaise;
  if (!Number.isSafeInteger(totalPayablePaise)) throw new PackageValidationError('Total payable exceeds safe integer bounds.');

  // Proportional revenue allocation across divisions using largest-remainder method
  // so sum(allocation.amountPaise) === discountedSellingPricePaise with zero double-counting.
  const entries = Array.from(divisionRegularTotals.entries());
  const revenueAllocation: IRevenueAllocation[] = [];

  if (totalRegularPricePaise === 0) {
    for (const [division] of entries) {
      revenueAllocation.push({ division, amountPaise: 0 });
    }
  } else {
    const provisional = entries.map(([division, divRegular]) => {
      const exact = (discountedSellingPricePaise * divRegular) / totalRegularPricePaise;
      const floored = Math.floor(exact);
      return { division, floored, remainder: exact - floored };
    });

    let allocatedSum = provisional.reduce((acc, row) => acc + row.floored, 0);
    let remainingPaise = discountedSellingPricePaise - allocatedSum;

    // Sort indices by largest remainder descending to distribute rounding paise fairly
    const indicesByRemainder = provisional
      .map((_, idx) => idx)
      .sort((a, b) => provisional[b].remainder - provisional[a].remainder);

    for (let i = 0; i < indicesByRemainder.length && remainingPaise > 0; i++) {
      provisional[indicesByRemainder[i]].floored += 1;
      remainingPaise -= 1;
    }

    for (const row of provisional) {
      revenueAllocation.push({ division: row.division, amountPaise: row.floored });
    }
  }

  return {
    totalRegularPricePaise,
    discountedSellingPricePaise,
    discountAmountPaise,
    discountPct,
    gstPct,
    taxPaise,
    totalPayablePaise,
    revenueAllocation,
  };
}

export function isPackageWithinValidityWindow(
  pkg: Pick<IWorkezzyPackage, 'effectiveFrom' | 'expiresAt'>,
  now = new Date(),
): boolean {
  if (pkg.effectiveFrom && new Date(pkg.effectiveFrom).getTime() > now.getTime()) {
    return false;
  }
  if (pkg.expiresAt && new Date(pkg.expiresAt).getTime() <= now.getTime()) {
    return false;
  }
  return true;
}

export function computeEntitlementExpiry(billingPeriod: BillingPeriod, baseDate = new Date()): Date {
  const monthsMap: Record<BillingPeriod, number> = {
    monthly: 1,
    quarterly: 3,
    half_yearly: 6,
    annual: 12,
    custom: 12,
  };
  const months = monthsMap[billingPeriod] ?? 12;
  const expiry = new Date(baseDate);
  const startDay = expiry.getUTCDate();
  expiry.setUTCDate(1);
  expiry.setUTCMonth(expiry.getUTCMonth() + months);
  const lastDayOfMonth = new Date(Date.UTC(expiry.getUTCFullYear(), expiry.getUTCMonth() + 1, 0)).getUTCDate();
  expiry.setUTCDate(Math.min(startDay, lastDayOfMonth));
  return expiry;
}

export interface ActivatePackageInput {
  subscriberId: string;
  subscriberKind: SubscriberKind;
  packageId: string;
  paymentOrderId: string;
  upgradeHandling?: UpgradeHandling;
  now?: Date;
}

export interface ActivatePackageResult {
  subscription: IWorkezzyPackageSubscription;
  idempotent: boolean;
}

/**
 * Atomically activates a published, commercially approved, valid package for a subscriber.
 * Idempotent by paymentOrderId; preserves unrelated existing individual subscriptions.
 */
export async function activatePackageSubscription(input: ActivatePackageInput): Promise<ActivatePackageResult> {
  if(process.env.NODE_ENV !== 'test' || getTargetEnvironment() === 'production') throw new PackageValidationError('Bundle activation requires verified payment.',503);
  const {
    subscriberId,
    subscriberKind,
    packageId,
    paymentOrderId,
    upgradeHandling = 'separate',
    now = new Date(),
  } = input;

  if (!paymentOrderId || !paymentOrderId.trim()) {
    throw new PackageValidationError('paymentOrderId is required.');
  }

  // Idempotency fast-path
  const existing = await WorkezzyPackageSubscription.findOne({ paymentOrderId: paymentOrderId.trim() });
  if (existing) {
    if (existing.subscriberId !== subscriberId || existing.subscriberKind !== subscriberKind || String(existing.packageId) !== packageId) throw new PackageValidationError('Payment order ownership or package mismatch.',403);
    return { subscription: existing, idempotent: true };
  }

  if (!mongoose.Types.ObjectId.isValid(packageId)) {
    throw new PackageValidationError('Invalid packageId.');
  }

  const pkg = await WorkezzyPackage.findById(packageId).lean<IWorkezzyPackage | null>();
  if (!pkg) {
    throw new PackageValidationError('Package not found.', 404);
  }
  if (pkg.status !== 'published') {
    throw new PackageValidationError('Package is not published.');
  }
  if (!pkg.commercialApproved) {
    throw new PackageValidationError('Package is not commercially approved.');
  }
  if (!isPackageWithinValidityWindow(pkg, now)) {
    throw new PackageValidationError('Package is outside its validity window or has expired.');
  }

  // Recompute pricing server-side from the authoritative package definition
  const pricing = computePackagePricing(pkg.items, pkg.discountedSellingPricePaise, pkg.gstPct);

  // Determine base date per serviceCode if upgradeHandling === 'extend'
  const existingActiveSubs =
    upgradeHandling === 'extend'
      ? await WorkezzyPackageSubscription.find({
          subscriberId,
          subscriberKind,
          packageId: pkg._id,
          parentStatus: 'active',
          activationSource:'sandbox_test',
        }).lean<IWorkezzyPackageSubscription[]>()
      : [];

  const latestExpiryByService = new Map<string, Date>();
  for (const sub of existingActiveSubs) {
    for (const ent of sub.childEntitlements) {
      if (ent.status === 'active' && new Date(ent.expiresAt).getTime() > now.getTime()) {
        const key = `${ent.division}:${ent.serviceCode}`;
        const prev = latestExpiryByService.get(key);
        if (!prev || new Date(ent.expiresAt).getTime() > prev.getTime()) {
          latestExpiryByService.set(key, new Date(ent.expiresAt));
        }
      }
    }
  }

  // Create child entitlements ONLY for the items explicitly in this package
  const childEntitlements: IChildEntitlement[] = pkg.items.map((item) => {
    const key = `${item.division}:${item.serviceCode}`;
    const baseDate = upgradeHandling === 'extend' ? latestExpiryByService.get(key) ?? now : now;
    return {
      division: item.division,
      serviceCode: item.serviceCode,
      status: 'active',
      limits: item.limits ?? {},
      expiresAt: computeEntitlementExpiry(pkg.billingPeriod, baseDate),
    };
  });

  try {
    const doc = await WorkezzyPackageSubscription.findOneAndUpdate(
      { paymentOrderId: paymentOrderId.trim() },
      {
        $setOnInsert: {
          subscriberId,
          subscriberKind,
          packageId: pkg._id,
          packageVersion: pkg.version,
          purchasedItems: pkg.items,
          parentStatus: 'active',
          activationSource:'sandbox_test',
          childEntitlements,
          upgradeHandling,
          paymentOrderId: paymentOrderId.trim(),
          amountPaidPaise: pricing.totalPayablePaise,
          taxPaise: pricing.taxPaise,
          revenueAllocation: pricing.revenueAllocation,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );

    if (!doc || doc.subscriberId !== subscriberId || doc.subscriberKind !== subscriberKind || String(doc.packageId) !== packageId) throw new PackageValidationError('Payment order ownership or package mismatch.',403);
    return { subscription: doc, idempotent: false };
  } catch (err: any) {
    if (err?.code === 11000) {
      const raced = await WorkezzyPackageSubscription.findOne({ paymentOrderId: paymentOrderId.trim() });
      if (raced) {
        if (raced.subscriberId !== subscriberId || raced.subscriberKind !== subscriberKind || String(raced.packageId) !== packageId) throw new PackageValidationError('Payment order ownership or package mismatch.',403);
        return { subscription: raced, idempotent: true };
      }
    }
    throw err;
  }
}

/**
 * Cancels only the specified package subscription without affecting unrelated
 * individual subscriptions or other package subscriptions.
 */
export async function cancelPackageSubscription(subscriptionId: string, subscriberId: string) {
  if (!mongoose.Types.ObjectId.isValid(subscriptionId)) {
    throw new PackageValidationError('Invalid subscriptionId.');
  }

  const sub = await WorkezzyPackageSubscription.findOne({ _id: subscriptionId, subscriberId });
  if (!sub) {
    throw new PackageValidationError('Package subscription not found.', 404);
  }

  if(sub.activationSource==='verified_payment') throw new PackageValidationError('Verified paid bundle requires a verified refund/revocation workflow.',409);
  sub.parentStatus = 'cancelled';
  sub.childEntitlements = sub.childEntitlements.map((ent: IChildEntitlement) => ({
    ...ent,
    status: 'cancelled',
  }));
  await sub.save();
  return sub;
}
