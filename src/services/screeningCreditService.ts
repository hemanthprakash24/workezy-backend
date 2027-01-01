import { financialTransaction } from './financialTransaction.js';
import mongoose from 'mongoose';
import { ScreeningCreditLot, ScreeningCreditReservation, ScreeningPackageType } from '../models/ScreeningCredit.js';
import { JobRequirement } from '../models/JobRequirement.js';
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
      if (lot.source !== 'trial_10' && lot.source !== 'admin_grant') totalPurchasedCredits += lot.totalCredits;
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
      historicalComplimentaryCredits: lots.filter(l => l.source === 'trial_10').reduce((n,l) => n + l.totalCredits, 0),
      trialClaimed,
      lots,
    };
  }

  static async claimFreeTrial(_agencyId: string, _userId: string) {
    throw new Error('Complimentary free-trial screening credits are disabled under current commercial policy.');
  }

  static resolveScreeningPackageSpec(packageType: string, pricing: any): { credits: number; basePrice: number } {
    const map: Record<string, { credits: number; basePrice: number }> = {
      screen_50: { credits: 50, basePrice: Number(pricing.screeningPackage50PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_50_PRICE) },
      screen_100: { credits: 100, basePrice: Number(pricing.screeningPackage100PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_100_PRICE) },
      screen_250: { credits: 250, basePrice: Number(pricing.screeningPackage250PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_250_PRICE) },
      screen_500: { credits: 500, basePrice: Number(pricing.screeningPackage500PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_500_PRICE) },
      screen_1000: { credits: 1000, basePrice: Number(pricing.screeningPackage1000PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_SCREENING_1000_PRICE) },
    };
    const spec = Object.hasOwn(map, packageType) ? map[packageType] : null;
    if (!spec) throw new Error('Invalid screening package type.');
    return spec;
  }

  static async purchaseScreeningPackage(
    agencyId: string,
    packageType: Exclude<ScreeningPackageType, 'trial_10' | 'admin_grant'>,
    userId: string,
    options?: { isAdminGrant?: boolean; pendingAssignment?: boolean; requirementId?: string; scopeSource?: 'private_cv'|'external_app'|'inbound_email' }
  ) {
    const pricing = await BillingService.getPricingSettings();
    if (!options?.isAdminGrant && !pricing.launchControls?.paidScreeningEnabled) {
      throw new Error('Paid screening packages are not yet enabled in this environment.');
    }

    const { credits, basePrice } = this.resolveScreeningPackageSpec(packageType, pricing);
    const scopeSource = options?.scopeSource;
    const deferred = options?.pendingAssignment && !options.requirementId;
    if (!deferred && (!options?.requirementId || !scopeSource)) throw new Error('Requirement and source required for screening.');
    const job = deferred ? null : await JobRequirement.findOne({ _id: options?.requirementId, agencyId });
    if (!deferred && !job) throw new Error('Requirement not found or access denied.');
    const resultAllowance = (pricing.screeningResultLimits ?? [15,15,25,40,75])[[50,100,250,500,1000].indexOf(credits)];
    if (!Number.isSafeInteger(resultAllowance) || resultAllowance <= 0 || resultAllowance > credits)
      throw new Error('Invalid screening result allowance.');
    const bill = BillingService.calculateGST(basePrice, pricing.gstRatePercent);

    const lot = await ScreeningCreditLot.create({
      agencyId,
      ...(job ? { requirementId:job._id, requirementVersion:job.intelligenceVersion ?? 1 } : { pendingAssignment: true }),
      scopeSource,
      resultAllowance, remainingResults: resultAllowance, resultExpiresAt: new Date(Date.now()+30*86400000),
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
    fileHash?: string,
    scope?: { requirementId:string; requirementVersion:number }
  ) {
    return financialTransaction(async () => {
      const existing = await ScreeningCreditReservation.findOne({ idempotencyKey });
      if (existing && (String(existing.agencyId) !== agencyId || existing.purpose !== purpose || existing.fileHash !== fileHash))
        throw new Error('Screening reservation scope mismatch.');
      if (existing && existing.status !== 'released') throw new Error('Screening already reserved or consumed.');

      const now = new Date();
      const lot = await ScreeningCreditLot.findOneAndUpdate(
        {
          agencyId: new mongoose.Types.ObjectId(agencyId),
          status: 'active',
          remainingCredits: { $gte: 1 },
          $and: [{ $or: [
            {requirementId:{$exists:false}, scopeSource:{$exists:false}, resultAllowance:{$exists:false}},
            ...(scope ? [{ requirementId:scope.requirementId, requirementVersion:scope.requirementVersion, scopeSource:purpose }] : [])
          ] }],
          $or: [{ expiryDate: { $exists: false } }, { expiryDate: null }, { expiryDate: { $gt: now } }],
        },
        {
          $inc: { remainingCredits: -1, reservedCredits: 1 },
        },
        { returnDocument: 'after', sort: { createdAt: 1 } }
      );

      if (!lot) {
        throw new Error('Insufficient screening credits. Please add eligible screening credits.');
      }

      if (existing) {
        const reservation = await ScreeningCreditReservation.findOneAndUpdate(
          { _id:existing._id, status:'released' },
          { $set:{lotId:lot._id,status:'reserved'}, $unset:{settledAt:1} }, { returnDocument:'after' }
        );
        if (!reservation) throw new Error('Screening reservation conflict.');
        return reservation;
      }
      return ScreeningCreditReservation.create({
          agencyId,
          lotId: lot._id,
          idempotencyKey,
          purpose,
          fileHash,
          credits: 1,
          status: 'reserved',
        });
    });
  }

  /**
   * Finalizes a reserved credit only after successful, usable extraction.
   */
  static async consumeReservation(idempotencyKey: string, targetId?: string) {
    return financialTransaction(async () => {
      const reservation = await ScreeningCreditReservation.findOneAndUpdate(
        { idempotencyKey, status: 'reserved' },
        { $set: { status: 'consumed', targetId, settledAt: new Date() } },
        { returnDocument: 'after' }
      );
      if (!reservation) return null;

      const updatedLot = await ScreeningCreditLot.findByIdAndUpdate(
        reservation.lotId,
        { $inc: { reservedCredits: -1 } },
        { returnDocument: 'after' }
      );
      if (updatedLot && updatedLot.remainingCredits <= 0 && updatedLot.reservedCredits <= 0) {
        updatedLot.status = 'exhausted';
        await updatedLot.save();
      }
      return reservation;
    });
  }

  /**
   * Releases a reserved credit on failed or cancelled extraction.
   */
  static async releaseReservation(idempotencyKey: string) {
    return financialTransaction(async () => {
      const reservation = await ScreeningCreditReservation.findOneAndUpdate(
        { idempotencyKey, status: 'reserved' },
        { $set: { status: 'released', settledAt: new Date() } },
        { returnDocument: 'after' }
      );
      if (!reservation) return null;

      await ScreeningCreditLot.findByIdAndUpdate(reservation.lotId, {
        $inc: { remainingCredits: 1, reservedCredits: -1 },
        $set: { status: 'active' },
      });
      return reservation;
    });
  }
}
