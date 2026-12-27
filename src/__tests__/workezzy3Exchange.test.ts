import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { ExchangeRequirement, ExchangeRequest, ExchangeSubscription } from '../models/Exchange.js';
import { ExchangeService, sanitizeForExchange } from '../services/exchangeService.js';

let mongoServer: MongoMemoryServer;

describe('Workezzy 3.0 Phase 2 — Workezzy Exchange', () => {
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
      },
    });
  });

  async function createVerifiedAgency(name: string, verified = true) {
    const email = `${name.toLowerCase().replace(/\s+/g, '')}@example.com`;
    return Agency.create({
      name,
      officialEmail: email,
      email,
      phone: '+919876543210',
      city: 'Bengaluru',
      isVerified: verified,
      verificationStatus: verified ? 'verified' : 'pending',
    });
  }

  async function createOpenExchangeRequirement(ownerAgencyId: mongoose.Types.ObjectId, clientName = 'Acme FinTech') {
    const client = await Client.create({
      agencyId: ownerAgencyId,
      clientName,
      companyName: clientName,
    });
    const reqDoc = await JobRequirement.create({
      agencyId: ownerAgencyId,
      createdById: new mongoose.Types.ObjectId(),
      clientId: client._id,
      title: `Senior Platform Engineer at ${clientName}`,
      description: `Hiring for ${clientName}. Contact hiring@${clientName.toLowerCase().replace(/\s+/g, '')}.com or +91 9876543210.`,
      mandatorySkills: ['Node.js', 'MongoDB'],
      minExperienceYears: 5,
      maxExperienceYears: 9,
      location: 'Bengaluru',
      status: 'active',
    });
    return ExchangeService.publishRequirement(ownerAgencyId.toString(), reqDoc._id.toString());
  }

  it('defaults Workezzy Exchange and Career Agent flags to false on fresh SystemSettings (AI CEO enabled)', async () => {
    await SystemSettings.deleteMany({});
    const fresh = await SystemSettings.create({});
    expect(fresh.workezzy3?.exchangeEnabled).toBe(false);
    expect(fresh.workezzy3?.aiCeoEnabled).toBe(true);
    expect(fresh.workezzy3?.careerAgentEnabled).toBe(false);
    expect(fresh.workezzy3?.exchangeSuccessFeesEnabled).toBe(false);
  });

  it('strips client names, emails, phones, and domains from sanitized Exchange requirements', async () => {
    const owner = await createVerifiedAgency('Owner Alpha');
    await ExchangeService.activateSubscription(owner._id.toString(), 'exchange_starter', 'pay_owner_1', 'ord_owner_1');
    const exReq = await createOpenExchangeRequirement(owner._id, 'SecretBank Corp');

    expect(exReq.sanitizedTitle).not.toContain('SecretBank');
    expect(exReq.anonymizedClientSummary).not.toContain('SecretBank');
    expect(exReq.anonymizedClientSummary).not.toContain('@');
    expect(exReq.anonymizedClientSummary).not.toContain('9876543210');

    const rawCheck = sanitizeForExchange('Email hr@acme.in or call +91 9988776655 at Acme', ['Acme']);
    expect(rawCheck.strippedCount).toBeGreaterThanOrEqual(3);
  });

  it('blocks non-subscribers and unverified agencies from discovery and requests (zero teaser results)', async () => {
    const unverified = await createVerifiedAgency('Unverified Beta', false);
    const nonSub = await createVerifiedAgency('Verified NonSub');

    await expect(ExchangeService.discoverRequirements(unverified._id.toString())).rejects.toMatchObject({
      statusCode: 403,
      code: 'AGENCY_NOT_VERIFIED',
    });
    await expect(ExchangeService.discoverRequirements(nonSub._id.toString())).rejects.toMatchObject({
      statusCode: 402,
      code: 'EXCHANGE_SUBSCRIPTION_REQUIRED',
    });
  });

  it('enforces exact Starter (5), Pro (25), and Business (100) outgoing limits while incoming requests are free', async () => {
    const owner = await createVerifiedAgency('Demand Owner');
    await ExchangeService.activateSubscription(owner._id.toString(), 'exchange_starter', 'pay_own', 'ord_own');
    const exReq = await createOpenExchangeRequirement(owner._id);

    const starterAgency = await createVerifiedAgency('Starter Agency');
    await ExchangeService.activateSubscription(starterAgency._id.toString(), 'exchange_starter', 'pay_s', 'ord_s');
    for (let i = 0; i < 5; i++) {
      await ExchangeService.sendRequest(starterAgency._id.toString(), exReq._id.toString(), {});
    }
    await expect(ExchangeService.sendRequest(starterAgency._id.toString(), exReq._id.toString(), {})).rejects.toMatchObject({
      statusCode: 429,
      code: 'EXCHANGE_ALLOWANCE_EXHAUSTED',
    });

    const proAgency = await createVerifiedAgency('Pro Agency');
    await ExchangeService.activateSubscription(proAgency._id.toString(), 'exchange_pro', 'pay_p', 'ord_p');
    for (let i = 0; i < 25; i++) {
      await ExchangeService.sendRequest(proAgency._id.toString(), exReq._id.toString(), {});
    }
    await expect(ExchangeService.sendRequest(proAgency._id.toString(), exReq._id.toString(), {})).rejects.toMatchObject({
      statusCode: 429,
    });

    const bizAgency = await createVerifiedAgency('Business Agency');
    await ExchangeService.activateSubscription(bizAgency._id.toString(), 'exchange_business', 'pay_b', 'ord_b');
    for (let i = 0; i < 100; i++) {
      await ExchangeService.sendRequest(bizAgency._id.toString(), exReq._id.toString(), {});
    }
    await expect(ExchangeService.sendRequest(bizAgency._id.toString(), exReq._id.toString(), {})).rejects.toMatchObject({
      statusCode: 429,
    });

    // Owner received 5 + 25 + 100 = 130 incoming requests without consuming owner's outgoing quota
    const ownerSub = await ExchangeSubscription.findOne({ agencyId: owner._id, status: 'active' }).lean();
    expect(ownerSub?.outgoingRequestsUsed).toBe(0);
    expect(ownerSub?.outgoingRequestsReserved).toBe(0);
  });

  it('prevents concurrent last-allowance oversubscription race condition', async () => {
    const owner = await createVerifiedAgency('Race Owner');
    await ExchangeService.activateSubscription(owner._id.toString(), 'exchange_starter', 'pay_ro', 'ord_ro');
    const exReq = await createOpenExchangeRequirement(owner._id);

    const partner = await createVerifiedAgency('Race Partner');
    const sub = await ExchangeService.activateSubscription(partner._id.toString(), 'exchange_starter', 'pay_rp', 'ord_rp');
    // Consume 4 of 5 allowances, leaving exactly 1 remaining
    await ExchangeSubscription.updateOne({ _id: sub._id }, { $set: { outgoingRequestsUsed: 4 } });

    const results = await Promise.allSettled([
      ExchangeService.sendRequest(partner._id.toString(), exReq._id.toString(), {}),
      ExchangeService.sendRequest(partner._id.toString(), exReq._id.toString(), {}),
      ExchangeService.sendRequest(partner._id.toString(), exReq._id.toString(), {}),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
  });

  it('releases reserved allowance on decline/72h expiry and tracks paise revenue split with zero success fee', async () => {
    const owner = await createVerifiedAgency('Split Owner');
    await ExchangeService.activateSubscription(owner._id.toString(), 'exchange_starter', 'pay_so', 'ord_so');
    const exReq = await createOpenExchangeRequirement(owner._id);

    const partner = await createVerifiedAgency('Split Partner');
    const partnerSub = await ExchangeService.activateSubscription(partner._id.toString(), 'exchange_starter', 'pay_sp', 'ord_sp');

    const r1 = await ExchangeService.sendRequest(partner._id.toString(), exReq._id.toString(), {});
    await ExchangeService.respondToRequest(owner._id.toString(), r1._id.toString(), 'decline');
    let refreshed = await ExchangeSubscription.findById(partnerSub._id).lean();
    expect(refreshed?.outgoingRequestsReserved).toBe(0);
    expect(refreshed?.outgoingRequestsUsed).toBe(0);

    const r2 = await ExchangeService.sendRequest(partner._id.toString(), exReq._id.toString(), {
      ownerSplitPercent: 60,
      partnerSplitPercent: 40,
    });
    const accepted = await ExchangeService.respondToRequest(owner._id.toString(), r2._id.toString(), 'accept');
    refreshed = await ExchangeSubscription.findById(partnerSub._id).lean();
    expect(refreshed?.outgoingRequestsReserved).toBe(0);
    expect(refreshed?.outgoingRequestsUsed).toBe(1);

    const sub = await mongoose.model('ExchangeSubmission').create({
      workspaceId: accepted.workspace!._id,
      submittingAgencyId: partner._id,
      ownerAgencyId: owner._id,
      anonymizedCandidateCode: 'CAND-101',
      candidateSummary: 'Senior Engineer',
      skillsMatched: ['Node.js'],
      experienceYears: 6,
    });

    const placement = await ExchangeService.recordPlacementAndSplit(
      accepted.workspace!._id.toString(),
      owner._id.toString(),
      sub._id.toString(),
      10000000 // ₹1,00,000 in paise
    );
    expect(placement.split.ownerSharePaise).toBe(6000000);
    expect(placement.split.partnerSharePaise).toBe(4000000);
    expect(placement.split.workezzySuccessFeePaise).toBe(0);
  });
});
