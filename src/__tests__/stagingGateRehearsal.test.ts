import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { Candidate } from '../models/Candidate.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { ScreeningCreditLot } from '../models/ScreeningCredit.js';
import { JobApplication } from '../models/JobApplication.js';
import { Subscription } from '../models/Subscription.js';
import { inventoryOrganization } from '../scripts/organizationDryRun.js';
import { ROLES } from '../config/constants.js';
import { RazorpayService } from '../services/razorpayService.js';

describe('Staging Gate — Backup/Restore Rehearsal, Migration Parity & Razorpay HMAC Verification', () => {
  const sourceUri = isolatedDatabase('rehearsal_src');
  const targetUri = isolatedDatabase('rehearsal_restored');

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(sourceUri);
  }, 60000);

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  it('snapshots representative source records, restores into isolated replica DB, and passes organizationDryRun parity', async () => {
    const owner = await User.create({
      fullName: 'Rehearsal Owner',
      email: 'rehearsal@agency.test',
      passwordHash: 'hash',
      role: ROLES.AGENCY_ADMIN,
      status: 'active',
    });
    const agency = await Agency.create({
      name: 'Rehearsal Agency',
      city: 'Bengaluru',
      officialEmail: 'rehearsal@agency.test',
      phone: '9999999999',
      availableSlots: 2,
      walletBalanceRupees: 1500,
      status: 'active',
    });
    owner.agencyId = agency._id;
    await owner.save();

    await WalletTransaction.create({
      agencyId: agency._id,
      userId: owner._id,
      lotId: `lot_${Date.now()}`,
      type: 'credit',
      amountRupees: 1500,
      remainingAmountRupees: 1500,
      balanceAfterRupees: 1500,
      source: 'razorpay_topup',
      description: 'Rehearsal lot',
      expiresAt: new Date(Date.now() + 60 * 86400000),
    });

    const reqDoc = await JobRequirement.create({
      agencyId: agency._id,
      createdById: owner._id,
      title: 'Staff Engineer',
      description: 'Distributed systems',
      status: 'active',
    });
    await ProfilePackage.create({
      agencyId: agency._id,
      requirementId: reqDoc._id,
      purchasedByUserId: owner._id,
      packageType: 'pkg_50',
      profileAllowance: 50,
      profilesRevealedCount: 0,
      pricePaidRupees: 1260, // legacy ₹1,260 preserved
      gstAmountRupees: 226.8,
      status: 'active',
    });
    await ScreeningCreditLot.create({
      agencyId: agency._id,
      purchasedByUserId: owner._id,
      source: 'screen_50',
      totalCredits: 50,
      remainingCredits: 50,
      reservedCredits: 0,
      resultAllowance: 15,
      remainingResults: 15,
      status: 'active',
    });
    const cand = await Candidate.create({
      userId: new mongoose.Types.ObjectId(),
      fullName: 'Rehearsal Candidate',
      email: 'cand_reh@test.com',
      totalExperienceYears: 4,
      hasActiveJobAssist: true,
    });
    await JobApplication.create({
      requirementId: reqDoc._id,
      candidateId: cand._id,
      source: 'candidate_manual',
      status: 'shortlisted',
      matchScore: 85,
      matchExplanation: 'Strong fit',
    });
    await Subscription.create({
      candidateId: cand._id,
      userId: cand.userId,
      planType: 'job_assist_6m',
      durationMonths: 6,
      pricePaidRupees: 200,
      gstPaidRupees: 36,
      isActive: true,
      startDate: new Date(),
      expiresDate: new Date(Date.now() + 180 * 86400000),
    });

    // Export JSON backup snapshot of all collections
    const models = [Agency, User, WalletTransaction, JobRequirement, ProfilePackage, ScreeningCreditLot, Candidate, JobApplication, Subscription];
    const backup: Record<string, any[]> = {};
    for (const m of models) {
      backup[m.modelName] = await m.collection.find({}).toArray();
    }

    // Restore into isolated target replica database
    await mongoose.disconnect();
    await mongoose.connect(targetUri);
    for (const m of models) {
      if (backup[m.modelName].length > 0) {
        await m.collection.insertMany(backup[m.modelName]);
      }
    }

    const dryRun = await inventoryOrganization();
    expect(dryRun.replicaPresent).toBe(true);
    expect(dryRun.orphanedUsers).toBe(0);
    expect(dryRun.ownershipConflicts).toBe(0);
    expect(dryRun.balanceConflicts).toBe(0);
    expect(dryRun.inventory.Agency).toBe(1);
    expect(dryRun.inventory.ProfilePackage).toBe(1);
    expect(dryRun.inventory.ScreeningCreditLot).toBe(1);
    expect(dryRun.inventory.Candidate).toBe(1);
    expect(dryRun.inventory.JobApplication).toBe(1);

    const restoredPkg = await ProfilePackage.findOne({ agencyId: agency._id }).lean<any>();
    expect(restoredPkg.pricePaidRupees).toBe(1260);
  });

  it('verifies Razorpay HMAC payment & webhook signature verification in test mode without real charges', () => {
    process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_rehearsal';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_rehearsal_secret';
    const orderId = 'order_test_reh_1';
    const paymentId = 'pay_test_reh_1';
    const sig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
    expect(RazorpayService.verifyCheckoutSignature(orderId, paymentId, sig)).toBe(true);

    const webhookBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: orderId } } } });
    const whSig = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(webhookBody).digest('hex');
    expect(RazorpayService.verifyWebhookSignature(webhookBody, whSig)).toBe(true);
  });
});
