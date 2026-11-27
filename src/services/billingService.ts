import mongoose from 'mongoose';
import crypto from 'crypto';
import { Agency } from '../models/Agency.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { ProfileReveal } from '../models/ProfileReveal.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { Payment } from '../models/Payment.js';
import { Notification } from '../models/Notification.js';
import { SystemSettings, ISystemSettings } from '../models/SystemSettings.js';
import { SYSTEM_DEFAULTS } from '../config/constants.js';
import { v4 as uuidv4 } from 'uuid';

export class BillingService {
  /**
   * Get active system commercial settings. Always guarantees non-null default settings.
   */
  static async getPricingSettings(): Promise<ISystemSettings> {
    let settings = await SystemSettings.findOne();
    if (!settings) {
      settings = await SystemSettings.create({
        requirementSlotPriceRupees: SYSTEM_DEFAULTS.DEFAULT_SLOT_PRICE,
        profilePackage30PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_30_PRICE,
        profilePackage50PriceRupees: SYSTEM_DEFAULTS.DEFAULT_PKG_50_PRICE,
        jobAssistPriceRupees: SYSTEM_DEFAULTS.DEFAULT_JOB_ASSIST_PRICE,
        jobAssistDurationMonths: SYSTEM_DEFAULTS.DEFAULT_JOB_ASSIST_MONTHS,
        gstRatePercent: SYSTEM_DEFAULTS.DEFAULT_GST_RATE_PERCENT,
        defaultSlotValidityDays: SYSTEM_DEFAULTS.DEFAULT_SLOT_VALIDITY_DAYS,
        walletExpiryDays: SYSTEM_DEFAULTS.DEFAULT_WALLET_EXPIRY_DAYS,
      });
    }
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
   * Purchase requirement slots for an agency.
   */
  static async purchaseRequirementSlots(agencyId: string, quantity: number, userId: string) {
    const agency = await Agency.findById(agencyId);
    if (!agency) throw new Error('Agency not found.');

    const pricing = await this.getPricingSettings();
    const baseTotal = pricing.requirementSlotPriceRupees * quantity;
    const bill = this.calculateGST(baseTotal, pricing.gstRatePercent);

    const createdSlots = [];
    for (let i = 0; i < quantity; i++) {
      const slot = await RequirementSlot.create({
        agencyId: agency._id,
        slotCode: `SLOT-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`,
        status: 'available',
        pricePaidRupees: pricing.requirementSlotPriceRupees,
        gstPaidRupees: Math.round((bill.gstAmountRupees / quantity) * 100) / 100,
        purchaseDate: new Date(),
      });
      createdSlots.push(slot);
    }

    agency.availableSlots += quantity;
    agency.totalSlotsPurchased += quantity;
    await agency.save();

    // Create payment ledger record
    const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    await Payment.create({
      orderId: `ORD-SLOT-${uuidv4().slice(0, 8)}`,
      paymentId: `PAY-${Date.now()}`,
      userId,
      agencyId: agency._id,
      itemType: 'requirement_slots',
      amountRupees: bill.basePriceRupees,
      gstAmountRupees: bill.gstAmountRupees,
      totalAmountRupees: bill.totalAmountRupees,
      status: 'paid',
      paymentMethod: 'razorpay',
      invoiceNumber,
      metadata: { quantity, slotsCount: createdSlots.length },
    });

    return {
      slots: createdSlots,
      bill,
      totalAvailableSlots: agency.availableSlots,
      invoiceNumber,
    };
  }

  /**
   * Purchase a candidate profile package for a specific requirement.
   */
  static async purchaseProfilePackage(
    agencyId: string,
    requirementId: string,
    packageType: 'pkg_30' | 'pkg_50',
    userId: string
  ) {
    const agency = await Agency.findById(agencyId);
    if (!agency) throw new Error('Agency not found.');

    const pricing = await this.getPricingSettings();
    const basePrice = packageType === 'pkg_30'
      ? pricing.profilePackage30PriceRupees
      : pricing.profilePackage50PriceRupees;
    const profileAllowance = packageType === 'pkg_30' ? 30 : 50;

    const bill = this.calculateGST(basePrice, pricing.gstRatePercent);

    const profilePackage = await ProfilePackage.create({
      agencyId: agency._id,
      requirementId: new mongoose.Types.ObjectId(requirementId),
      packageType,
      profileAllowance,
      profilesRevealedCount: 0,
      pricePaidRupees: bill.basePriceRupees,
      gstAmountRupees: bill.gstAmountRupees,
      status: 'active',
      purchasedByUserId: new mongoose.Types.ObjectId(userId),
    });

    const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    await Payment.create({
      orderId: `ORD-PKG-${uuidv4().slice(0, 8)}`,
      paymentId: `PAY-${Date.now()}`,
      userId,
      agencyId: agency._id,
      itemType: 'profile_package',
      itemId: profilePackage._id.toString(),
      amountRupees: bill.basePriceRupees,
      gstAmountRupees: bill.gstAmountRupees,
      totalAmountRupees: bill.totalAmountRupees,
      status: 'paid',
      paymentMethod: 'razorpay',
      invoiceNumber,
      metadata: { packageType, profileAllowance },
    });

    return {
      profilePackage,
      bill,
      invoiceNumber,
    };
  }

  /**
   * Reveal candidate profiles in batches under an active package without double-charging.
   * STRICT COMMERCIAL RULES:
   * 1. Multi-batch reveals under same requirement.
   * 2. Already revealed candidates are unlocked at ZERO charge.
   * 3. Candidates who applied through Job Assist are unlocked at ZERO charge (never double charge agency!).
   * 4. Deductions apply only to genuinely new profile reveals.
   */
  static async revealCandidateProfiles(
    agencyId: string,
    requirementId: string,
    candidateIds: string[],
    recruiterUserId: string
  ) {
    // 1. Find active package for requirement
    const activePackage = await ProfilePackage.findOne({
      agencyId,
      requirementId,
      status: 'active',
    });

    if (!activePackage) {
      throw new Error('No active profile package found for this requirement. Please purchase a profile package first.');
    }

    const remainingQuota = activePackage.profileAllowance - activePackage.profilesRevealedCount;
    if (remainingQuota <= 0) {
      throw new Error('Profile package quota exhausted. Please upgrade or purchase a new package.');
    }

    // 2. Identify candidates already revealed under this requirement (prevent duplicate reveal charges)
    const existingReveals = await ProfileReveal.find({
      requirementId,
      candidateId: { $in: candidateIds },
    }).lean();

    const alreadyRevealedIds = new Set(existingReveals.map((r) => r.candidateId.toString()));

    // 3. Identify candidates who already applied to this opening through Job Assist
    // Section 5 rule: "Do not charge an agency again for a candidate merely because that candidate applied through Job Assist."
    const jobAssistApplications = await JobApplication.find({
      requirementId,
      candidateId: { $in: candidateIds },
    }).lean();

    const jobAssistAppliedIds = new Set(jobAssistApplications.map((a) => a.candidateId.toString()));

    // Candidates needing a paid reveal from package quota (neither already revealed nor applied via Job Assist)
    const candidatesNeedingQuotaReveal = candidateIds.filter(
      (cid) => !alreadyRevealedIds.has(cid) && !jobAssistAppliedIds.has(cid)
    );

    // Candidates already accessible for free (either previously revealed or applied via Job Assist)
    const freeToAccessCandidates = candidateIds.filter(
      (cid) => alreadyRevealedIds.has(cid) || jobAssistAppliedIds.has(cid)
    );

    // For candidates who applied via Job Assist but weren't formally in ProfileReveal table, unlock them in CandidateMatch without deducting package quota!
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

    // Limit to remaining allowance
    const candidatesToReveal = candidatesNeedingQuotaReveal.slice(0, remainingQuota);

    const newlyRevealed = [];
    for (const candId of candidatesToReveal) {
      const match = await CandidateMatch.findOne({ requirementId, candidateId: candId });

      const reveal = await ProfileReveal.create({
        agencyId,
        requirementId,
        candidateId: candId,
        packageId: activePackage._id,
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
        match.packageId = activePackage._id;
        await match.save();
      }

      newlyRevealed.push(reveal);
    }

    activePackage.profilesRevealedCount += newlyRevealed.length;
    if (activePackage.profilesRevealedCount >= activePackage.profileAllowance) {
      activePackage.status = 'exhausted';
    }
    await activePackage.save();

    return {
      newlyRevealedCount: newlyRevealed.length,
      alreadyRevealedCount: freeToAccessCandidates.length,
      jobAssistFreeCount: jobAssistAppliedIds.size,
      remainingPackageAllowance: activePackage.profileAllowance - activePackage.profilesRevealedCount,
      totalRevealedUnderPackage: activePackage.profilesRevealedCount,
      packageAllowance: activePackage.profileAllowance,
    };
  }

  /**
   * Rupee-based Wallet: Credit funds with 60-day expiry lot tracking.
   */
  static async creditWallet(agencyId: string, amountRupees: number, source: string, description: string) {
    const agency = await Agency.findById(agencyId);
    if (!agency) throw new Error('Agency not found.');

    const pricing = await this.getPricingSettings();
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + (pricing.walletExpiryDays || 60));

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
  }

  /**
   * Rupee-based Wallet: Debit funds with FIFO deduction from active credit lots.
   */
  static async debitWallet(agencyId: string, amountRupees: number, description: string) {
    const agency = await Agency.findById(agencyId);
    if (!agency) throw new Error('Agency not found.');

    if (agency.walletBalanceRupees < amountRupees) {
      throw new Error(`Insufficient wallet balance. Available: ₹${agency.walletBalanceRupees}, Required: ₹${amountRupees}`);
    }

    // 1. Deduct from active credit lots using FIFO (First-In-First-Out)
    const activeLots = await WalletTransaction.find({
      agencyId,
      type: 'credit',
      isExpired: false,
      remainingAmountRupees: { $gt: 0 },
    }).sort({ createdAt: 1 });

    let amountToDeduct = amountRupees;
    for (const lot of activeLots) {
      if (amountToDeduct <= 0) break;

      const deduction = Math.min(lot.remainingAmountRupees, amountToDeduct);
      lot.remainingAmountRupees -= deduction;
      amountToDeduct -= deduction;
      await lot.save();
    }

    // 2. Update agency total balance
    const newBalance = agency.walletBalanceRupees - amountRupees;
    agency.walletBalanceRupees = newBalance;
    await agency.save();

    // 3. Record debit ledger transaction
    const tx = await WalletTransaction.create({
      agencyId: agency._id,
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
  }

  /**
   * Expire wallet credit lots past 60 days strictly using remaining unspent balance.
   */
  static async expireOverdueCreditLots(agencyId?: string) {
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
  }

  /**
   * Razorpay Payment Signature Verification.
   */
  static verifyRazorpaySignature(orderId: string, paymentId: string, signature: string, secret?: string): boolean {
    const keySecret = secret || process.env.RAZORPAY_KEY_SECRET || 'workessy_test_secret';
    const body = `${orderId}|${paymentId}`;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(body.toString())
      .digest('hex');

    return expectedSignature === signature;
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
