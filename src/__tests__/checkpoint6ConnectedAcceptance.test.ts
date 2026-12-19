import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import crypto from 'crypto';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES, SYSTEM_DEFAULTS } from '../config/constants.js';
import { BillingService } from '../services/billingService.js';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Organization } from '../models/Organization.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { ScreeningCreditLot, ScreeningCreditReservation } from '../models/ScreeningCredit.js';
import { ProcessingRun, ResultGrant, recordResult, screeningResults } from '../services/screeningResults.js';
import { safeDistributionWithSuppression } from '../services/premiumAccess.js';
import { inventoryOrganization } from '../scripts/organizationDryRun.js';

describe('Checkpoint 6 — Practical RaaS 50/40/15 Acceptance, Commercial Catalog & Migration Parity', () => {
  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(isolatedDatabase('cp6_connected'));
  }, 60000);

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      Agency.deleteMany({}),
      User.deleteMany({}),
      Organization.deleteMany({}),
      JobRequirement.deleteMany({}),
      JobRequirementSkill.deleteMany({}),
      PrivateAgencyCandidate.deleteMany({}),
      ScreeningCreditLot.deleteMany({}),
      ScreeningCreditReservation.deleteMany({}),
      ProcessingRun.deleteMany({}),
      ResultGrant.deleteMany({}),
    ]);
  });

  it('verifies commercial catalog prices and zero free-trial defaults', async () => {
    expect(SYSTEM_DEFAULTS.DEFAULT_PKG_10_PRICE).toBe(399);
    expect(SYSTEM_DEFAULTS.DEFAULT_PKG_30_PRICE).toBe(999);
    expect(SYSTEM_DEFAULTS.DEFAULT_PKG_50_PRICE).toBe(1249);
    expect(SYSTEM_DEFAULTS.DEFAULT_PKG_100_PRICE).toBe(1999);
    expect(SYSTEM_DEFAULTS.DEFAULT_SCREENING_50_PRICE).toBe(499);
    expect(SYSTEM_DEFAULTS.DEFAULT_SCREENING_100_PRICE).toBe(799);
    expect(SYSTEM_DEFAULTS.DEFAULT_SCREENING_250_PRICE).toBe(1499);
    expect(SYSTEM_DEFAULTS.DEFAULT_SCREENING_500_PRICE).toBe(2499);
    expect(SYSTEM_DEFAULTS.DEFAULT_SCREENING_1000_PRICE).toBe(3999);
    expect(SYSTEM_DEFAULTS.DEFAULT_JOB_ASSIST_PRICE).toBe(200);
    expect(SYSTEM_DEFAULTS.DEFAULT_GST_RATE_PERCENT).toBe(18);
    expect(SYSTEM_DEFAULTS.DEFAULT_WALLET_EXPIRY_DAYS).toBe(60);
    expect(SYSTEM_DEFAULTS.DEFAULT_SCREENING_TRIAL_CREDITS).toBe(0);
    expect(SYSTEM_DEFAULTS.DEFAULT_EXTERNAL_APP_ALLOWANCE).toBe(0);

    const pricing = await BillingService.getPricingSettings();
    expect(pricing.screeningTrialCredits).toBe(0);
    expect(pricing.externalAppFreeAllowance).toBe(0);
  });

  it('enforces 50 processed / 40 qualifying / 15 result unlock cap + 5-result add-on without re-extraction + suppression', async () => {
    const owner = await User.create({
      fullName: 'Agency Owner',
      email: 'raas@org.com',
      passwordHash: 'hash',
      role: ROLES.AGENCY_ADMIN,
      status: 'active',
    });
    const agency = await Agency.create({
      name: 'RaaS Test Org',
      city: 'Bengaluru',
      officialEmail: 'raas@org.com',
      phone: '9999999999',
      availableSlots: 0,
      walletBalanceRupees: 0,
      status: 'active',
    });
    owner.agencyId = agency._id;
    await owner.save();
    await Organization.create({ agencyId: agency._id, owner: owner._id, plan: 'solo', seats: 1, review: 'verified', members: [] });

    const reqDoc = await JobRequirement.create({
      agencyId: agency._id,
      createdById: owner._id,
      title: 'Java Backend Engineer',
      description: 'Core Java required',
      intelligenceVersion: 1,
      status: 'active',
    });
    await JobRequirementSkill.create({
      requirementId: reqDoc._id,
      skillName: 'Java',
      normalizedSkillName: 'java',
      matchRule: 'mandatory_current_project',
      weight: 10,
    });

    const lot = await ScreeningCreditLot.create({
      agencyId: agency._id,
      purchasedByUserId: owner._id,
      source: 'screen_50',
      requirementId: reqDoc._id,
      requirementVersion: 1,
      scopeSource: 'private_cv',
      packageType: 'screen_50',
      totalCredits: 50,
      remainingCredits: 0,
      reservedCredits: 0,
      consumedCredits: 50,
      resultAllowance: 15,
      remainingResults: 15,
      resultExpiresAt: new Date(Date.now() + 30 * 86400000),
      status: 'active',
    });

    // Seed 50 private CVs: 40 with strong Java, 10 without Java
    for (let i = 0; i < 50; i++) {
      const qualifies = i < 40;
      const priv = await PrivateAgencyCandidate.create({
        agencyId: agency._id,
        uploadedByUserId: owner._id,
        fullName: `Private Candidate ${i}`,
        totalExperienceYears: 4,
        skills: qualifies
          ? [{ skillName: 'Java', category: 'current_project', evidenceStrength: 'strong', yearsExperience: 4 }]
          : [{ skillName: 'Excel', category: 'general', evidenceStrength: 'weak', yearsExperience: 1 }],
        projects: [],
        sourceFileHash: crypto.createHash('sha256').update(`cv-${i}`).digest('hex'),
        originalFileName: `cv-${i}.pdf`,
        mimeType: 'application/pdf',
        internalStoragePath: `private-cvs/${agency._id}/cv-${i}.pdf`,
        storageType: 'local',
        fileSizeBytes: 1024,
        extractionStatus: 'verified',
      });
      const key = `key-${i}`;
      await ScreeningCreditReservation.create({
        agencyId: agency._id,
        lotId: lot._id,
        idempotencyKey: key,
        purpose: 'private_cv',
        targetId: String(priv._id),
        status: 'consumed',
      });
      await recordResult(key, String(priv._id));
    }

    // Unlock initial 15 results
    const firstUnlock = await screeningResults({
      agencyId: String(agency._id),
      requirementId: String(reqDoc._id),
      requirementVersion: 1,
      source: 'private_cv',
      actor: String(owner._id),
      requestId: 'unlock-req-15-results-0001',
      count: 15,
    });
    expect(firstUnlock.qualifying).toBe(40);
    expect(firstUnlock.suppressed).toBe(false);
    expect(firstUnlock.results).toHaveLength(15);
    expect(firstUnlock.remaining).toBe(0);

    // Concurrent attempt to unlock more without add-on grants 0 extra
    const extraAttempt = await screeningResults({
      agencyId: String(agency._id),
      requirementId: String(reqDoc._id),
      requirementVersion: 1,
      source: 'private_cv',
      actor: String(owner._id),
      requestId: 'unlock-req-extra-0002',
      count: 5,
    });
    expect(extraAttempt.results).toHaveLength(15);

    // Simulate 5-result add-on (no re-extraction!) -> unlocks 5 more (20 total)
    await ScreeningCreditLot.findByIdAndUpdate(lot._id, { $inc: { resultAllowance: 5, remainingResults: 5 } });
    const addonUnlock = await screeningResults({
      agencyId: String(agency._id),
      requirementId: String(reqDoc._id),
      requirementVersion: 1,
      source: 'private_cv',
      actor: String(owner._id),
      requestId: 'unlock-req-addon-5-0003',
      count: 5,
    });
    expect(addonUnlock.results).toHaveLength(20);
    expect(addonUnlock.remaining).toBe(0);

    // Small-cohort suppression clearly distinguishes suppressed from actual zero
    const supp = safeDistributionWithSuppression({ '80_plus': 3, '70_to_79': 0, '50_to_69': 7, below_50: 2 });
    expect(supp.counts['80_plus']).toBe(0);
    expect(supp.suppressedCategories).toContain('80_plus');
    expect(supp.suppressedCategories).toContain('below_50');
    expect(supp.suppressedCategories).not.toContain('70_to_79');
    expect(supp.counts['50_to_69']).toBe(7);

    // Migration inventory dry-run parity check
    const inv = await inventoryOrganization();
    expect(inv.replicaPresent).toBe(true);
    expect(inv.orphanedUsers).toBe(0);
    expect(inv.balanceConflicts).toBe(0);
  }, 60000);
});
