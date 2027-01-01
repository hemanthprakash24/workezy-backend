import { financialTransaction } from './financialTransaction.js';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { Agency } from '../models/Agency.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { ProfileReveal } from '../models/ProfileReveal.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { Candidate } from '../models/Candidate.js';
import { agencySharingFilter } from './candidateSharingConsent.js';
import { JobApplication } from '../models/JobApplication.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { Payment } from '../models/Payment.js';
import { Notification } from '../models/Notification.js';
import { SystemSettings, ISystemSettings } from '../models/SystemSettings.js';
import { SYSTEM_DEFAULTS } from '../config/constants.js';
import { UpstashRedisService } from './upstashRedisService.js';
import { v4 as uuidv4 } from 'uuid';

const PRICING_CACHE_KEY = 'config:system_settings:v3';

export class BillingService {
  static applyCommercialPolicy(settings: ISystemSettings) {
    settings.screeningTrialCredits = 0;
    settings.externalAppFreeAllowance = 0;
    settings.launchControls = {
      ...settings.launchControls,
      recruitmentPaymentsEnabled: settings.launchControls?.recruitmentPaymentsEnabled ?? true,
      paidScreeningEnabled: settings.launchControls?.paidScreeningEnabled ?? true,
      requireSlotForRequirement: false,
    } as ISystemSettings['launchControls'];
    if (!settings.raasCatalogVersion) {
      const legacy = [1260,299,499,999,1799,2999];
      const keys = ['profilePackage50PriceRupees', ...[50,100,250,500,1000].map(n => 'screeningPackage'+n+'PriceRupees')];
      const prices = [1249,499,799,1499,2499,3999];
      keys.forEach((key, i) => {
        if ((settings as any)[key] === legacy[i]) (settings as any)[key] = prices[i];
      });
      settings.raasCatalogVersion = 2;
    }
    return settings;
  }
  static async invalidatePricingCache(): Promise<void> {
    await UpstashRedisService.del(PRICING_CACHE_KEY);
  }

  /**
   * Get active system commercial settings. Always guarantees non-null default settings.
   * Uses Upstash Redis cache with safe MongoDB fallback.
   */
  static async getPricingSettings(): Promise<ISystemSettings> {
    const cached = await UpstashRedisService.get<ISystemSettings>(PRICING_CACHE_KEY);
    if (cached && typeof cached.requirementSlotPriceRupees === 'number') {
      cached.screeningTrialCredits = 0;
      cached.externalAppFreeAllowance = 0;
      return this.applyCommercialPolicy(cached);
    }

    let settings = await SystemSettings.findOne();
    if (!settings) {
      settings = await SystemSettings.create({
        requirementSlotPriceRupees: SYSTEM_DEFAULTS.DEFAULT_SLOT_PRICE,
        profilePackage10PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_10_PRICE,
        profilePackage30PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_30_PRICE,
        profilePackage50PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_50_PRICE,
        profilePackage100PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_100_PRICE,
        screeningTrialCredits: SYSTEM_DEFAULTS.DEFAULT_SCREENING_TRIAL_CREDITS,
        externalAppFreeAllowance: SYSTEM_DEFAULTS.DEFAULT_EXTERNAL_APP_ALLOWANCE,
        screeningPackage50PriceRupees: SYSTEM_DEFAULTS.DEFAULT_SCREENING_50_PRICE,
        screeningPackage100PriceRupees: SYSTEM_DEFAULTS.DEFAULT_SCREENING_100_PRICE,
        screeningPackage250PriceRupees: SYSTEM_DEFAULTS.DEFAULT_SCREENING_250_PRICE,
        screeningPackage500PriceRupees: SYSTEM_DEFAULTS.DEFAULT_SCREENING_500_PRICE,
        screeningPackage1000PriceRupees: SYSTEM_DEFAULTS.DEFAULT_SCREENING_1000_PRICE,
        jobAssistPriceRupees: SYSTEM_DEFAULTS.DEFAULT_JOB_ASSIST_PRICE,
        jobAssistDurationMonths: SYSTEM_DEFAULTS.DEFAULT_JOB_ASSIST_MONTHS,
        gstRatePercent: SYSTEM_DEFAULTS.DEFAULT_GST_RATE_PERCENT,
        defaultSlotValidityDays: SYSTEM_DEFAULTS.DEFAULT_SLOT_VALIDITY_DAYS,
        walletExpiryDays: SYSTEM_DEFAULTS.DEFAULT_WALLET_EXPIRY_DAYS,
      });
    }

    settings.screeningTrialCredits = 0;
    settings.externalAppFreeAllowance = 0;

    this.applyCommercialPolicy(settings);
    const ttlSec = Math.max(30, Number(process.env.CACHE_TTL_CONFIG_SEC) || 300);
    await UpstashRedisService.set(PRICING_CACHE_KEY, settings.toObject ? settings.toObject() : settings, ttlSec);
    return settings;
  }

  /**
   * Calculate GST & total price (18% standard GST for India).
   */
  static calculateGST(basePriceRupees: number, gstRatePercent: number = 18) {
    const gstAmountRupees = Math.round((basePriceRupees * (gstRatePercent / 100)) * 100) / 100;
    const totalAmountRupees = Math.round((basePriceRupees + gstAmountRupees) * 100) / 100;
    return {
      basePriceRupees,
      gstRatePercent,
      gstAmountRupees,
      totalAmountRupees,
    };
  }

  /**
   * Purchase requirement slots for an agency (called ONLY after verified Razorpay payment,
   * atomic wallet debit, or Super Admin grant).
   */
  static async purchaseRequirementSlots(
    agencyId: string,
    quantity: number,
    userId: string,
    options?: { paymentMethod?: 'razorpay' | 'wallet' | 'admin_grant'; skipLedger?: boolean }
  ) {
    return financialTransaction(async () => {
      const qty = Math.floor(Number(quantity));
      if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
        throw new Error('Slot purchase quantity must be an integer between 1 and 100.');
      }

      const agency = await Agency.findById(agencyId);
      if (!agency) throw new Error('Agency not found.');

      const pricing = await this.getPricingSettings();
      const baseTotal = pricing.requirementSlotPriceRupees * qty;
      const bill = this.calculateGST(baseTotal, pricing.gstRatePercent);

      if (options?.paymentMethod === 'wallet') {
        await this.debitWallet(agencyId, bill.totalAmountRupees, `Purchase of ${qty} requirement slot(s)`);
      }

      const createdSlots = [];
      for (let i = 0; i < qty; i++) {
        const slot = await RequirementSlot.create({
          agencyId: agency._id,
          slotCode: `SLOT-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`,
          status: 'available',
          pricePaidRupees: pricing.requirementSlotPriceRupees,
          gstPaidRupees: Math.round((bill.gstAmountRupees / qty) * 100) / 100,
          purchaseDate: new Date(),
        });
        createdSlots.push(slot);
      }

      agency.availableSlots += qty;
      agency.totalSlotsPurchased += qty;
      await agency.save();

      const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
      if (!options?.skipLedger && options?.paymentMethod && options.paymentMethod !== 'razorpay') {
        await Payment.create({
          orderId: `ORD-SLOT-${uuidv4().slice(0, 8)}`,
          userId,
          agencyId: agency._id,
          itemType: 'requirement_slots',
          amountRupees: bill.basePriceRupees,
          gstAmountRupees: bill.gstAmountRupees,
          totalAmountRupees: bill.totalAmountRupees,
          status: 'paid',
          paymentMethod: options.paymentMethod,
          invoiceNumber,
          metadata: { quantity: qty, slotsCount: createdSlots.length },
        });
      }

      return {
        slots: createdSlots,
        bill,
        totalAvailableSlots: agency.availableSlots,
        invoiceNumber,
      };
    });
  }

  static resolveProfilePackageSpec(
    packageType: string,
    pricing: ISystemSettings
  ): { allowance: number; basePrice: number } {
    const map: Record<string, { allowance: number; basePrice: number }> = {
      pkg_10: {
        allowance: 10,
        basePrice: Number(pricing.profilePackage10PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_PKG_10_PRICE),
      },
      pkg_30: {
        allowance: 30,
        basePrice: Number(pricing.profilePackage30PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_PKG_30_PRICE),
      },
      pkg_50: {
        allowance: 50,
        basePrice: Number(pricing.profilePackage50PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_PKG_50_PRICE),
      },
      pkg_100: {
        allowance: 100,
        basePrice: Number(pricing.profilePackage100PriceRupees ?? SYSTEM_DEFAULTS.DEFAULT_PKG_100_PRICE),
      },
    };
    const spec = Object.hasOwn(map, packageType) ? map[packageType] : null;
    if (!spec) {
      throw new Error('Invalid packageType. Must be pkg_10, pkg_30, pkg_50, or pkg_100.');
    }
    return spec;
  }

  /**
   * Purchase a candidate profile package for a specific requirement (called ONLY after
   * verified Razorpay payment, atomic wallet debit, or Super Admin grant).
   */
  static async purchaseProfilePackage(
    agencyId: string,
    requirementId: string | undefined,
    packageType: 'pkg_10' | 'pkg_30' | 'pkg_50' | 'pkg_100',
    userId: string,
    options?: { paymentMethod?: 'razorpay' | 'wallet' | 'admin_grant'; skipLedger?: boolean }
  ) {
    return financialTransaction(async () => {
      const pricing = await this.getPricingSettings();
      const { allowance: profileAllowance, basePrice } = this.resolveProfilePackageSpec(packageType, pricing);

      const agency = await Agency.findById(agencyId);
      if (!agency) throw new Error('Agency not found.');

      const bill = this.calculateGST(basePrice, pricing.gstRatePercent);

      if (options?.paymentMethod === 'wallet') {
        await this.debitWallet(agencyId, bill.totalAmountRupees, `Purchase of ${packageType} profile package`);
      }

      const requirement = requirementId ? await JobRequirement.findOne({ _id: requirementId, agencyId }) : null;
      if (!requirement && (requirementId || options?.paymentMethod !== 'razorpay')) throw new Error('Requirement not found or access denied.');
      const profilePackage = await ProfilePackage.create({
        requirementVersion: requirement?.intelligenceVersion ?? 1,
        agencyId: agency._id,
        ...(requirementId ? { requirementId: new mongoose.Types.ObjectId(requirementId) } : { pendingAssignment: true }),
        packageType,
        profileAllowance,
        profilesRevealedCount: 0,
        pricePaidRupees: bill.basePriceRupees,
        gstAmountRupees: bill.gstAmountRupees,
        status: 'active',
        purchasedByUserId: new mongoose.Types.ObjectId(userId),
      });

      const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
      if (!options?.skipLedger && options?.paymentMethod && options.paymentMethod !== 'razorpay') {
        await Payment.create({
          orderId: `ORD-PKG-${uuidv4().slice(0, 8)}`,
          userId,
          agencyId: agency._id,
          itemType: 'profile_package',
          itemId: profilePackage._id.toString(),
          amountRupees: bill.basePriceRupees,
          gstAmountRupees: bill.gstAmountRupees,
          totalAmountRupees: bill.totalAmountRupees,
          status: 'paid',
          paymentMethod: options.paymentMethod,
          invoiceNumber,
          metadata: { packageType, profileAllowance },
        });
      }

      return {
        profilePackage,
        bill,
        invoiceNumber,
      };
    });
  }

  private static packageRevealLocks = new Map<string, Promise<void>>();

  private static async withPackageLock<T>(packageId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.packageRevealLocks.get(packageId) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    this.packageRevealLocks.set(packageId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.packageRevealLocks.get(packageId) === next) {
        this.packageRevealLocks.delete(packageId);
      }
    }
  }

  /**
   * Reveal candidate profiles in batches under an active package without double-charging.
   * Atomically reserves package quota before creating ProfileReveal records and compensates on failure.
   */
  static async revealCandidateProfiles(
    agencyId: string,
    requirementId: string,
    rawIds: string[],
    recruiterUserId: string
  ) {
    return financialTransaction(async () => {
      const uniqueInputIds = Array.from(
        new Set((Array.isArray(rawIds) ? rawIds : []).map((id) => String(id).trim()).filter(Boolean))
      );
      if (uniqueInputIds.length === 0) {
        throw new Error('Please provide at least one valid candidate or match ID to reveal.');
      }

      if (uniqueInputIds.some((id) => !mongoose.isValidObjectId(id))) {
        throw new Error('One or more matchIds are invalid or do not belong to this requirement.');
      }

      // 1. Find active package for requirement
      const hasLiveDbClient = mongoose.connection.readyState === 1 && Boolean((mongoose.connection as any).client);
      const job = hasLiveDbClient
        ? await JobRequirement.findOne({ _id: requirementId, agencyId })
        : null;
      if (hasLiveDbClient && (!job || job.status !== 'active' || job.postingType === 'free_job_posting')) {
        throw new Error('Active requirement not found or access denied.');
      }
      const version = job?.intelligenceVersion ?? 1;
      const activePackage = await ProfilePackage.findOne({
        ...(version === 1 ? { $or: [{ requirementVersion: 1 }, { requirementVersion: { $exists: false } }] } : {requirementVersion:version}),
        agencyId,
        requirementId,
        status: 'active',
      });

      if (!activePackage) {
        throw new Error('No active profile package found for this requirement. Please purchase a profile package first.');
      }

      return this.withPackageLock(activePackage._id.toString(), async () => {
        // Re-fetch or read latest package state inside lock
        const freshPackage = (await ProfilePackage.findOne({
          _id: activePackage._id,
          agencyId,
          requirementId,
        })) || activePackage;

        const remainingQuota = freshPackage.profileAllowance - freshPackage.profilesRevealedCount;
        if ((freshPackage.status && freshPackage.status !== 'active') || remainingQuota <= 0) {
          throw new Error('Profile package quota exhausted. Please upgrade or purchase a new package.');
        }

        // Strictly resolve opaque matchIds (or authorized candidateIds) scoped to requirementId & agencyId
        let candidateIds = uniqueInputIds;
        if (mongoose.connection.readyState === 1) {
          const ownsRequirement = await JobRequirement.exists({ _id: requirementId, agencyId });
          if (!ownsRequirement) {
            throw new Error('Requirement not found or access denied.');
          }

          const matchedByMatchId = await CandidateMatch.find({ _id: { $in: uniqueInputIds }, requirementId }).select('_id candidateId').lean();
          const matchedByCandidateId = await CandidateMatch.find({ candidateId: { $in: uniqueInputIds }, requirementId }).select('_id candidateId').lean();
          const appliedByCandidateId = await JobApplication.find({ candidateId: { $in: uniqueInputIds }, requirementId }).select('candidateId').lean();

          const resolvedMap = new Map<string, string>();
          for (const m of matchedByMatchId) {
            resolvedMap.set(m._id.toString(), m.candidateId.toString());
          }
          for (const m of matchedByCandidateId) {
            resolvedMap.set(m.candidateId.toString(), m.candidateId.toString());
          }
          for (const a of appliedByCandidateId) {
            resolvedMap.set(a.candidateId.toString(), a.candidateId.toString());
          }

          const unauthorizedId = uniqueInputIds.find((id) => !resolvedMap.has(id));
          if (unauthorizedId) {
            throw new Error('One or more matchIds are invalid or do not belong to this requirement.');
          }

          candidateIds = Array.from(new Set(uniqueInputIds.map((id) => resolvedMap.get(id)!)));

          // Paid Talent Search only reveals candidates who currently and explicitly opt in.
          // Direct candidate applications have a separate requirement-scoped access route;
          // an application alone must not authorize a paid global talent disclosure.
          const consentedIds = await Candidate.distinct('_id', { _id: { $in: candidateIds }, ...agencySharingFilter() });
          const allowed = new Set(consentedIds.map(id => String(id)));
          if (candidateIds.some(id => !allowed.has(id))) {
            throw Object.assign(new Error('One or more candidate profiles are no longer authorized for reveal.'), {statusCode:409});
          }
        }

        // 2. Identify candidates already revealed under this requirement (prevent duplicate reveal charges)
        const existingReveals = await ProfileReveal.find({
          requirementId,
          candidateId: { $in: candidateIds },
        }).lean();

        const alreadyRevealedIds = new Set(existingReveals.map((r) => r.candidateId.toString()));

        // 3. Identify candidates who already applied to this opening through Job Assist
        const jobAssistApplications = await JobApplication.find({
          requirementId,
          candidateId: { $in: candidateIds },
        }).lean();

        const jobAssistAppliedIds = new Set(jobAssistApplications
          .filter(a => a.source === 'job_assist_auto')
          .map(a => a.candidateId.toString()));

        const candidatesNeedingQuotaReveal = candidateIds.filter(
          (cid) => !alreadyRevealedIds.has(cid) && !jobAssistAppliedIds.has(cid)
        );
        const freeToAccessCandidates = candidateIds.filter(
          (cid) => alreadyRevealedIds.has(cid) || jobAssistAppliedIds.has(cid)
        );

        for (const freeCandId of freeToAccessCandidates) {
          if (jobAssistAppliedIds.has(freeCandId) && !alreadyRevealedIds.has(freeCandId)) {
            await CandidateMatch.updateOne(
              { requirementId, candidateId: freeCandId },
              {
                $set: {
                  isRevealed: true,
                  revealedAt: new Date(),
                  revealedByRecruiterId: mongoose.isValidObjectId(recruiterUserId)
                    ? new mongoose.Types.ObjectId(recruiterUserId)
                    : undefined,
                },
              }
            );
          }
        }

        if (candidatesNeedingQuotaReveal.length === 0) {
          return {
            newlyRevealedCount: 0,
            alreadyRevealedCount: freeToAccessCandidates.length,
            jobAssistFreeCount: jobAssistAppliedIds.size,
            remainingPackageAllowance: remainingQuota,
            message: 'All selected profiles are accessible at no package charge (either previously revealed or candidate applied through Job Assist).',
          };
        }

        const newlyRevealed = [];
        for (const candId of candidatesNeedingQuotaReveal) {
          // Atomic quota reservation BEFORE creating ProfileReveal
          let reserved = false;
          if (mongoose.connection.readyState === 1) {
            const updatedPkg = await ProfilePackage.findOneAndUpdate(
              {
                _id: freshPackage._id,
                agencyId,
                requirementId,
                status: 'active',
                $expr: { $lt: ['$profilesRevealedCount', '$profileAllowance'] },
              },
              { $inc: { profilesRevealedCount: 1 } },
              { returnDocument: 'after' }
            );
            if (!updatedPkg) break;
            freshPackage.profilesRevealedCount = updatedPkg.profilesRevealedCount;
            reserved = true;
          } else {
            if (freshPackage.profilesRevealedCount >= freshPackage.profileAllowance) break;
            freshPackage.profilesRevealedCount += 1;
            reserved = true;
          }

          try {
            const match = await CandidateMatch.findOne({ requirementId, candidateId: candId });

            const reveal = await ProfileReveal.create({
              agencyId,
              requirementId,
              candidateId: candId,
              packageId: freshPackage._id,
              revealedByRecruiterId: recruiterUserId,
              revealedAt: new Date(),
              matchScore: match ? match.overallScore : 0,
            });

            if (match) {
              match.isRevealed = true;
              match.revealedAt = new Date();
              match.revealedByRecruiterId = mongoose.isValidObjectId(recruiterUserId)
                ? new mongoose.Types.ObjectId(recruiterUserId)
                : undefined;
              match.packageId = freshPackage._id;
              await match.save();
            }

            newlyRevealed.push(reveal);
          } catch (revealErr) {
            // Compensation: release reserved quota slot if ProfileReveal creation fails
            if (reserved) {
              if (mongoose.connection.readyState === 1) {
                await ProfilePackage.updateOne(
                  { _id: freshPackage._id, profilesRevealedCount: { $gt: 0 } },
                  { $inc: { profilesRevealedCount: -1 } }
                );
              }
              freshPackage.profilesRevealedCount = Math.max(0, freshPackage.profilesRevealedCount - 1);
            }
            // If duplicate key (already revealed concurrently), continue without failing batch
            if ((revealErr as any)?.code !== 11000) {
              throw revealErr;
            }
          }
        }

        if (freshPackage.profilesRevealedCount >= freshPackage.profileAllowance) {
          freshPackage.status = 'exhausted';
        }
        await freshPackage.save();

        return {
          newlyRevealedCount: newlyRevealed.length,
          alreadyRevealedCount: freeToAccessCandidates.length,
          jobAssistFreeCount: jobAssistAppliedIds.size,
          remainingPackageAllowance: Math.max(0, freshPackage.profileAllowance - freshPackage.profilesRevealedCount),
          totalRevealedUnderPackage: freshPackage.profilesRevealedCount,
          packageAllowance: freshPackage.profileAllowance,
        };
      });
    });
  }

  /**
   * Rupee-based Wallet: Credit funds with 60-day expiry lot tracking.
   */
  static async creditWallet(agencyId: string, amountRupees: number, source: string, description: string) {
    if (!Number.isFinite(amountRupees) || amountRupees <= 0) throw new Error('Credit amount must be positive.');
    return financialTransaction(async () => {
      const agency = await Agency.findById(agencyId);
      if (!agency) throw new Error('Agency not found.');

      const pricing = await this.getPricingSettings();
      const expiryDate = new Date();
      expiryDate.setUTCDate(expiryDate.getUTCDate() + (source === 'membership' ? 60 : pricing.walletExpiryDays || 60));

      const lotId = `LOT-${Date.now().toString(36).toUpperCase()}-${uuidv4().slice(0, 4)}`;

      const newBalance = agency.walletBalanceRupees + amountRupees;
      agency.walletBalanceRupees = newBalance;
      await agency.save();

      const tx = await WalletTransaction.create({
        agencyId: agency._id,
        lotId,
        type: 'credit',
        amountRupees,
        remainingAmountRupees: amountRupees, // Entire credit lot is initially unspent
        balanceAfterRupees: newBalance,
        source,
        description,
        expiryDate,
        isExpired: false,
      });

      return { transaction: tx, newBalance };
    });
  }

  /**
   * Rupee-based Wallet: Atomically debit funds with FIFO deduction from active credit lots.
   */
  static async debitWallet(agencyId: string, amountRupees: number, description: string) {
    return financialTransaction(async () => {
      if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
        throw new Error('Debit amount must be positive.');
      }

      let updatedAgency: any = null;
      if (mongoose.connection.readyState === 1) {
        updatedAgency = await Agency.findOneAndUpdate(
          { _id: agencyId, walletBalanceRupees: { $gte: amountRupees } },
          { $inc: { walletBalanceRupees: -amountRupees } },
          { returnDocument: 'after' }
        );
        if (!updatedAgency) {
          const exists = await Agency.findById(agencyId).select('walletBalanceRupees').lean();
          if (!exists) throw new Error('Agency not found.');
          throw new Error(`Insufficient wallet balance. Available: ₹${exists.walletBalanceRupees}, Required: ₹${amountRupees}`);
        }
      } else {
        const agency = await Agency.findById(agencyId);
        if (!agency) throw new Error('Agency not found.');
        if (agency.walletBalanceRupees < amountRupees) {
          throw new Error(`Insufficient wallet balance. Available: ₹${agency.walletBalanceRupees}, Required: ₹${amountRupees}`);
        }
        agency.walletBalanceRupees -= amountRupees;
        await agency.save();
        updatedAgency = agency;
      }

      // 1. Deduct from active credit lots using FIFO (First-In-First-Out)
      const activeLots = await WalletTransaction.find({
        agencyId,
        type: 'credit',
        isExpired: false,
        remainingAmountRupees: { $gt: 0 },
        $or: [{expiryDate:null}, {expiryDate:{$gt:new Date()}}],
      }).sort({ createdAt: 1, _id: 1 });

      let amountToDeduct = amountRupees;
      for (const lot of activeLots) {
        if (amountToDeduct <= 0) break;

        const deduction = Math.min(lot.remainingAmountRupees, amountToDeduct);
        lot.remainingAmountRupees -= deduction;
        amountToDeduct -= deduction;
        await lot.save();
      }

      if (amountToDeduct > 0.00001) throw new Error('Insufficient unexpired wallet credits.');
      const newBalance = updatedAgency.walletBalanceRupees;

      // 2. Record debit ledger transaction
      const tx = await WalletTransaction.create({
        agencyId: updatedAgency._id,
        lotId: `DEBIT-${Date.now().toString(36).toUpperCase()}`,
        type: 'debit',
        amountRupees,
        remainingAmountRupees: 0,
        balanceAfterRupees: newBalance,
        source: 'wallet_debit',
        description,
        isExpired: false,
      });

      return { transaction: tx, newBalance };
    });
  }

  /**
   * Expire wallet credit lots past 60 days strictly using remaining unspent balance.
   */
  static async expireOverdueCreditLots(agencyId?: string) {
    return financialTransaction(async () => {
      const now = new Date();
      const query: any = {
        type: 'credit',
        isExpired: false,
        expiryDate: { $lte: now },
      };
      if (agencyId) query.agencyId = agencyId;

      const expiredLots = await WalletTransaction.find(query);
      let totalDeducted = 0;

      for (const lot of expiredLots) {
        lot.isExpired = true;
        const unspentLotAmount = lot.remainingAmountRupees;
        lot.remainingAmountRupees = 0;
        await lot.save();

        // Only deduct the unspent portion of this lot from agency balance
        if (unspentLotAmount > 0) {
          const agency = await Agency.findById(lot.agencyId);
          if (agency && agency.walletBalanceRupees > 0) {
            const deductAmount = Math.min(agency.walletBalanceRupees, unspentLotAmount);
            agency.walletBalanceRupees -= deductAmount;
            totalDeducted += deductAmount;
            await agency.save();

            await WalletTransaction.create({
              agencyId: agency._id,
              lotId: `EXPIRED-${lot.lotId}`,
              type: 'debit',
              amountRupees: deductAmount,
              remainingAmountRupees: 0,
              balanceAfterRupees: agency.walletBalanceRupees,
              source: 'credit_expiry',
              description: `Automatic expiration of unspent credit lot ${lot.lotId} after 60-day validity.`,
              isExpired: true,
            });

            // Notification to agency
            await Notification.create({
              userId: agency._id,
              userRole: 'agency_admin',
              title: 'Wallet Credit Expired',
              message: `Credit lot ${lot.lotId} of ₹${deductAmount} has expired after 60 days.`,
              type: 'warning',
            });
          }
        }
      }

      return { expiredLotsCount: expiredLots.length, totalDeductedRupees: totalDeducted };
    });
  }

  /**
   * Razorpay Payment Signature Verification.
   */
  static verifyRazorpaySignature(orderId: string, paymentId: string, signature: string, secret?: string): boolean {
    if (!orderId || !paymentId || !signature) return false;
    const keySecret = secret || (process.env.NODE_ENV === 'production'
      ? (process.env.RAZORPAY_KEY_SECRET || '')
      : (process.env.RAZORPAY_KEY_SECRET || 'workessy_test_secret'));
    if (!keySecret || (process.env.NODE_ENV === 'production' && keySecret === 'workessy_test_secret')) {
      return false;
    }
    const body = `${orderId}|${paymentId}`;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(body.toString())
      .digest('hex');

    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const actualBuf = Buffer.from(signature, 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  /**
   * Check Requirement Slots nearing 30-day validity expiration (Day 15 and Day 25 reminders).
   */
  static async checkRequirementSlotReminders() {
    const now = new Date();
    const occupiedSlots = await RequirementSlot.find({
      status: 'occupied',
      expiresDate: { $gt: now },
    }).populate('currentRequirementId');

    const remindersSent = [];
    for (const slot of occupiedSlots) {
      if (!slot.expiresDate) continue;
      const daysRemaining = Math.ceil((slot.expiresDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));

      if (daysRemaining <= 5 && !slot.remindersSent.includes(25)) {
        slot.remindersSent.push(25);
        await slot.save();
        await Notification.create({
          userId: slot.agencyId,
          userRole: 'agency_admin',
          title: 'Requirement Slot Expiring Soon',
          message: `Slot ${slot.slotCode} has ${daysRemaining} days remaining. Confirm if client is still hiring to apply 15-day extension.`,
          type: 'warning',
        });
        remindersSent.push({ slotCode: slot.slotCode, reminder: 'Day 25' });
      } else if (daysRemaining <= 15 && !slot.remindersSent.includes(15)) {
        slot.remindersSent.push(15);
        await slot.save();
        await Notification.create({
          userId: slot.agencyId,
          userRole: 'agency_admin',
          title: 'Requirement Slot Mid-Term Notice',
          message: `Slot ${slot.slotCode} has reached Day 15 of its 30-day lifecycle.`,
          type: 'info',
        });
        remindersSent.push({ slotCode: slot.slotCode, reminder: 'Day 15' });
      }
    }

    return { remindersSent };
  }
}
