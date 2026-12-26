import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { ExchangeRequest, ExchangeRequirement, ExchangeSubscription } from '../models/Exchange.js';
import { ExchangeService } from '../services/exchangeService.js';
import { AiCeoService } from '../services/aiCeoService.js';
import { CareerAgentService } from '../services/careerAgentService.js';

let mongoServer: MongoMemoryServer;

describe('Workezzy 3.0 Phase 5 — Full Synthetic E2E Acceptance', () => {
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      Agency.deleteMany({}),
      Client.deleteMany({}),
      Candidate.deleteMany({}),
      JobRequirement.deleteMany({}),
      SystemSettings.deleteMany({}),
      ExchangeSubscription.deleteMany({}),
      ExchangeRequirement.deleteMany({}),
      ExchangeRequest.deleteMany({}),
    ]);

    await SystemSettings.create({
      workezzy3: {
        exchangeEnabled: true,
        exchangeDiscoveryEnabled: true,
        exchangeRequestsEnabled: true,
        exchangeMessagingEnabled: true,
        exchangeSuccessFeesEnabled: false,
        aiCeoEnabled: true,
        careerAgentEnabled: true,
        careerAgentAutoApplyEnabled: true,
        careerAgentReverseRecruitmentEnabled: true,
      },
    });
  });

  it('validates 5 verified + 2 unverified agencies, 20 reqs, 100 candidates, expired plans, confidential markers, and Career Agent isolation', async () => {
    const verifiedAgencies = [];
    for (let i = 0; i < 5; i++) {
      const email = `verified${i}@agency.example.com`;
      const a = await Agency.create({
        name: `Verified Agency ${i}`,
        officialEmail: email,
        email,
        phone: `+91980000000${i}`,
        city: 'Bengaluru',
        isVerified: true,
        verificationStatus: 'verified',
      });
      verifiedAgencies.push(a);
      await ExchangeService.activateSubscription(
        a._id.toString(),
        i === 0 ? 'exchange_business' : i === 1 ? 'exchange_pro' : 'exchange_starter',
        `pay_v_${i}`,
        `ord_v_${i}`
      );
    }

    const unverifiedAgencies = [];
    for (let i = 0; i < 2; i++) {
      const email = `unverified${i}@agency.example.com`;
      const a = await Agency.create({
        name: `Unverified Agency ${i}`,
        officialEmail: email,
        email,
        phone: `+91981111111${i}`,
        city: 'Pune',
        isVerified: false,
        verificationStatus: 'pending',
      });
      unverifiedAgencies.push(a);
    }

    // Expired subscription check on agency[4]
    await ExchangeSubscription.updateMany(
      { agencyId: verifiedAgencies[4]._id },
      { $set: { billingPeriodEnd: new Date(Date.now() - 86400000), status: 'expired' } }
    );

    // 20 requirements across verified agencies
    const reqs = [];
    for (let i = 0; i < 20; i++) {
      const owner = verifiedAgencies[i % 4];
      const client = await Client.create({
        agencyId: owner._id,
        clientName: i === 0 ? 'Confidential Stealth FinTech' : `ClientOrg${i}`,
        companyName: i === 0 ? 'Confidential Stealth FinTech' : `ClientOrg${i}`,
      });
      const jr = await JobRequirement.create({
        agencyId: owner._id,
        createdById: new mongoose.Types.ObjectId(),
        clientId: client._id,
        title: `Role ${i} for ${client.clientName}`,
        description: `Looking for Node.js & TypeScript engineer at ${client.clientName}. Contact hr@client${i}.com.`,
        mandatorySkills: ['Node.js', 'TypeScript'],
        status: 'active',
      });
      reqs.push(jr);
      await ExchangeService.publishRequirement(owner._id.toString(), jr._id.toString());
    }

    // 100 synthetic candidates
    const candidates = [];
    for (let i = 0; i < 100; i++) {
      const c = await Candidate.create({
        userId: new mongoose.Types.ObjectId(),
        fullName: `Candidate ${i}`,
        email: `cand${i}@example.com`,
        phone: `+919700000${String(i).padStart(3, '0')}`,
        skills: i % 2 === 0 ? ['Node.js', 'TypeScript'] : ['Java', 'Spring Boot'],
        totalExperienceYears: (i % 10) + 1,
      });
      candidates.push(c);
    }

    // Verify unverified and expired agencies are strictly blocked
    await expect(ExchangeService.discoverRequirements(unverifiedAgencies[0]._id.toString())).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(ExchangeService.discoverRequirements(verifiedAgencies[4]._id.toString())).rejects.toMatchObject({
      statusCode: 402,
    });

    // Verify active subscriber sees sanitized requirements without client names/emails
    const discovered = await ExchangeService.discoverRequirements(verifiedAgencies[0]._id.toString());
    expect(discovered.length).toBeGreaterThanOrEqual(15);
    for (const item of discovered) {
      expect(item.sanitizedTitle).not.toMatch(/ClientOrg\d+/);
      expect(item.anonymizedClientSummary).not.toContain('@');
    }

    // AI CEO backward target check on agency[0]
    const ceoPlan = await AiCeoService.upsertGoalPlan(verifiedAgencies[0]._id.toString(), {
      annualRevenueTargetRupees: 12000000,
      achievedRevenueRupees: 2000000,
      averageFeePerPlacementRupees: 100000,
      offerToPlacementRatePercent: 50,
      interviewToOfferRatePercent: 35,
      approve: true,
    });
    expect(ceoPlan.requiredPlacements).toBe(100);
    expect(ceoPlan.requiredOffers).toBe(200);
    expect(ceoPlan.approvedByOwner).toBe(true);

    // Career Agent opt-out & consent revocation on candidate[0]
    const c0 = candidates[0];
    await CareerAgentService.updateProfile(c0._id.toString(), c0.userId!.toString(), {
      targetRole: 'Backend Architect',
      consents: { autoApplyEnabled: true, reverseRecruitmentOptIn: true },
    });
    await CareerAgentService.updateProfile(c0._id.toString(), c0.userId!.toString(), {
      consents: { autoApplyEnabled: false, reverseRecruitmentOptIn: false },
    });
    await expect(
      CareerAgentService.sendReverseInvite(c0._id.toString(), verifiedAgencies[0]._id.toString(), 'Hello')
    ).rejects.toMatchObject({ statusCode: 403, code: 'REVERSE_OPT_IN_REQUIRED' });
  });
});
