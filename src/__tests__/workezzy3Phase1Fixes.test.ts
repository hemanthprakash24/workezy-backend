import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { BillingService } from '../services/billingService.js';
import { safeDistributionWithSuppression } from '../services/premiumAccess.js';
import { deliverPackages } from '../routes/payment.routes.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';

describe('Workezzy 3.0 Phase 1 — Payment Quantity, Unassigned Packages & Free Aggregate Preview', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('computes 2 x Rs.399 @ 18% GST = Rs.941.64 accurately', () => {
    const unitPrice = 399;
    const quantity = 2;
    const bill = BillingService.calculateGST(unitPrice * quantity, 18);
    expect(bill.basePriceRupees).toBe(798);
    expect(bill.gstAmountRupees).toBe(143.64);
    expect(bill.totalAmountRupees).toBe(941.64);
  });

  it('fulfills multi-quantity profile_package order (2 x pkg_10 = 20 reveals) with optional requirementId', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const createdLots: any[] = [];
    const spy = vi.spyOn(BillingService, 'purchaseProfilePackage').mockImplementation(async (aId, reqId, pkgType) => {
      const lot = {
        _id: new mongoose.Types.ObjectId(),
        agencyId: aId,
        requirementId: reqId || null,
        pendingAssignment: !reqId,
        packageType: pkgType,
        profileAllowance: 10,
      };
      createdLots.push(lot);
      return {
        profilePackage: lot as any,
        bill: BillingService.calculateGST(399, 18),
        invoiceNumber: `INV-TEST-${createdLots.length}`,
      };
    });

    const result: any = await deliverPackages(
      {
        orderId: 'order_multi_2',
        paymentId: 'pay_multi_2',
        itemType: 'profile_package',
        agencyId,
        userId,
        amountRupees: 798,
        gstAmountRupees: 143.64,
        metadata: { packageType: 'pkg_10', quantity: 2, paidPackageCount: 2 },
      },
      userId
    );

    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(1, agencyId, undefined, 'pkg_10', userId, {
      paymentMethod: 'razorpay',
      skipLedger: true,
    });
    expect(result.quantity).toBe(2);
    expect(createdLots).toHaveLength(2);
    expect(createdLots.every((l) => l.pendingAssignment === true && l.requirementId === null)).toBe(true);
    const totalReveals = createdLots.reduce((sum, l) => sum + l.profileAllowance, 0);
    expect(totalReveals).toBe(20);
  });

  it('fulfills multi-quantity screening_package order without forcing requirementId', async () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const spy = vi.spyOn(ScreeningCreditService, 'purchaseScreeningPackage').mockResolvedValue({
      lot: { _id: new mongoose.Types.ObjectId(), remainingCredits: 50 },
    } as any);

    const result: any = await deliverPackages(
      {
        orderId: 'order_screen_2',
        paymentId: 'pay_screen_2',
        itemType: 'screening_package',
        agencyId,
        userId,
        amountRupees: 998,
        metadata: { packageType: 'screen_50', quantity: 2, paidPackageCount: 2, scopeSource: 'external_app' },
      },
      userId
    );

    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenCalledWith(agencyId, 'screen_50', userId, {
      requirementId: undefined,
      pendingAssignment: true,
      scopeSource: 'external_app',
    });
    expect(result.quantity).toBe(2);
  });

  it('suppresses small buckets (< 5) in safeDistributionWithSuppression to prevent inference leakage', () => {
    const dist = safeDistributionWithSuppression({
      exceptional: 6,
      strong: 2,
      potential: 1,
    });
    expect(dist.counts.exceptional).toBe(6);
    expect(dist.counts.strong).toBe(0);
    expect(dist.counts.potential).toBe(0);
    expect(dist.suppressedCategories).toEqual(['strong', 'potential']);
  });
});
