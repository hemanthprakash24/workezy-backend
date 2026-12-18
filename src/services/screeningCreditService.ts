import mongoose from 'mongoose';
import { ScreeningCreditLot, ScreeningCreditReservation, ScreeningPackageType } from '../models/ScreeningCredit.js';
import { Agency } from '../models/Agency.js';
import { BillingService } from './billingService.js';
import { SYSTEM_DEFAULTS } from '../config/constants.js';

export class ScreeningCreditService {
  static async getCreditSummary(agencyId: string) {
    const now = new Date();
    const lots = await ScreeningCreditLot.find({
      agencyId,
      $or: [{ expiryDate: { $exists: false } }, { expiryDate: null }, { expiryDate: { $gt: now } }],
    })
      .sort({ createdAt: 1 })
      .lean();

    let availableCredits = 0;
    let reservedCredits = 0;
    let totalPurchasedCredits = 0;
    let trialClaimed = false;

    for (const lot of lots) {
      if (lot.source === 'trial_10') trialClaimed = true;
      totalPurchasedCredits += lot.totalCredits;
      if (lot.status === 'active') {
        availableCredits += lot.remainingCredits;
        reservedCredits += lot.reservedCredits;
      }
    }

    if (!trialClaimed) {
      trialClaimed = Boolean(await ScreeningCreditLot.exists({ agencyId, source: 'trial_10' }));
    }

    return {
      availableCredits,
      reservedCredits,
      totalPurchasedCredits,
      trialClaimed,
      lots,
    };
  }

  static async claimFreeTrial(agencyId: string, userId: string) {
    const existing = await ScreeningCreditLot.exists({ agencyId, source: 'trial_10' });
    if (existing) {
      throw new Error('Free trial screening credits have already been claimed by this agency.');
    }

    // Anti-abuse: prevent same owner user from claiming trial across multiple agencies
    const userTrialExists = await ScreeningCreditLot.exists({ purchasedByUserId: userId, source: 'trial_10' });
    if (userTrialExists) {
      throw new Error('Free trial screening credits have already been claimed for this account.');
    }

    const agency = await Agency.findById(agencyId).lean();
    if (!agency) throw new Error('Agency not found.');

    const pricing = await BillingService.getPricingSettings();
    const trialCount = Math.max(1, Number(pricing.screeningTrialCredits ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_TRIAL_CREDITS));

    const lot = await ScreeningCreditLot.create({
      agencyId,
      source: 'trial_10',
      totalCredits: trialCount,
      remainingCredits: trialCount,
      reservedCredits: 0,
      pricePaidRupees: 0,
      gstAmountRupees: 0,
      status: 'active',
      purchasedByUserId: userId,
    });

    return lot;
  }

  static resolveScreeningPackageSpec(packageType: string, pricing: any): { credits: number; basePrice: number } {
    const map: Record<string, { credits: number; basePrice: number }> = {
      screen_50: { credits: 50, basePrice: Number(pricing.screeningPackage50PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_50_PRICE) },
      screen_100: { credits: 100, basePrice: Number(pricing.screeningPackage100PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_100_PRICE) },
      screen_250: { credits: 250, basePrice: Number(pricing.screeningPackage250PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_250_PRICE) },
      screen_500: { credits: 500, basePrice: Number(pricing.screeningPackage500PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_500_PRICE) },
      screen_1000: { credits: 1000, basePrice: Number(pricing.screeningPackage1000PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_1000_PRICE) },
    };
    const spec = map[packageType];
    if (!spec) throw new Error('Invalid screening package type.');
    return spec;
  }

  static async purchaseScreeningPackage(
    agencyId: string,
    packageType: Exclude<ScreeningPackageType, 'trial_10' | 'admin_grant'>,
    userId: string,
    options?: { isAdminGrant?: boolean }
  ) {
    const pricing = await BillingService.getPricingSettings();
    if (!options?.isAdminGrant && !pricing.launchControls?.paidScreeningEnabled) {
      throw new Error('Paid screening packages are not yet enabled in this environment.');
    }

    const { credits, basePrice } = this.resolveScreeningPackageSpec(packageType, pricing);
    const bill = BillingService.calculateGST(basePrice, pricing.gstRatePercent);

    const lot = await ScreeningCreditLot.create({
      agencyId,
      source: options?.isAdminGrant ? 'admin_grant' : packageType,
      totalCredits: credits,
      remainingCredits: credits,
      reservedCredits: 0,
      pricePaidRupees: options?.isAdminGrant ? 0 : bill.basePriceRupees,
      gstAmountRupees: options?.isAdminGrant ? 0 : bill.gstAmountRupees,
      status: 'active',
      purchasedByUserId: userId,
    });

    return { lot, bill };
  }

  /**
   * Atomically reserves 1 screening credit before accepting a chargeable extraction job.
   * Idempotent on idempotencyKey so retries/duplicates never double-reserve.
   */
  static async reserveCredit(
    agencyId: string,
    idempotencyKey: string,
    purpose: 'private_cv' | 'external_app' | 'inbound_email',
    fileHash?: string
  ) {
    const existing = await ScreeningCreditReservation.findOne({ idempotencyKey });
    if (existing) {
      return existing;
    }

    const now = new Date();
    const lot = await ScreeningCreditLot.findOneAndUpdate(
      {
        agencyId: new mongoose.Types.ObjectId(agencyId),
        status: 'active',
        remainingCredits: { $gte: 1 },
        $or: [{ expiryDate: { $exists: false } }, { expiryDate: null }, { expiryDate: { $gt: now } }],
      },
      {
        $inc: { remainingCredits: -1, reservedCredits: 1 },
      },
      { new: true, sort: { createdAt: 1 } }
    );

    if (!lot) {
      throw new Error('Insufficient screening credits. Please claim your free trial or add screening credits.');
    }

    try {
      const reservation = await ScreeningCreditReservation.create({
        agencyId,
        lotId: lot._id,
        idempotencyKey,
        purpose,
        fileHash,
        credits: 1,
        status: 'reserved',
      });
      return reservation;
    } catch (err: any) {
      // Compensate if duplicate key race occurred
      await ScreeningCreditLot.findByIdAndUpdate(lot._id, {
        $inc: { remainingCredits: 1, reservedCredits: -1 },
      });
      if (err?.code === 11000) {
        const dup = await ScreeningCreditReservation.findOne({ idempotencyKey });
        if (dup) return dup;
      }
      throw err;
    }
  }

  /**
   * Finalizes a reserved credit only after successful, usable extraction.
   */
  static async consumeReservation(idempotencyKey: string, targetId?: string) {
    const reservation = await ScreeningCreditReservation.findOneAndUpdate(
      { idempotencyKey, status: 'reserved' },
      { $set: { status: 'consumed', targetId, settledAt: new Date() } },
      { new: true }
    );
    if (!reservation) return null;

    const updatedLot = await ScreeningCreditLot.findByIdAndUpdate(
      reservation.lotId,
      { $inc: { reservedCredits: -1 } },
      { new: true }
    );
    if (updatedLot && updatedLot.remainingCredits <= 0 && updatedLot.reservedCredits <= 0) {
      updatedLot.status = 'exhausted';
      await updatedLot.save();
    }
    return reservation;
  }

  /**
   * Releases a reserved credit on failed or cancelled extraction.
   */
  static async releaseReservation(idempotencyKey: string) {
    const reservation = await ScreeningCreditReservation.findOneAndUpdate(
      { idempotencyKey, status: 'reserved' },
      { $set: { status: 'released', settledAt: new Date() } },
      { new: true }
    );
    if (!reservation) return null;

    await ScreeningCreditLot.findByIdAndUpdate(reservation.lotId, {
      $inc: { remainingCredits: 1, reservedCredits: -1 },
      $set: { status: 'active' },
    });
    return reservation;
  }
}
