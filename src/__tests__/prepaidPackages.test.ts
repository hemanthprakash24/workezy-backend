import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../index.js';
import { Agency } from '../models/Agency.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { ScreeningCreditLot } from '../models/ScreeningCredit.js';
import { BillingService } from '../services/billingService.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { generateToken } from '../utils/jwt.js';

let db: MongoMemoryReplSet;
const agency = new Types.ObjectId();
const userId = new Types.ObjectId().toString();
const job = new Types.ObjectId();
const foreign = new Types.ObjectId();
beforeAll(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(db.getUri());
  await Agency.collection.insertOne({ _id: agency });
  await JobRequirement.collection.insertMany([agency, foreign].map(agencyId => ({
    _id: agencyId === agency ? job : new Types.ObjectId(), agencyId, status: 'active', intelligenceVersion: 3,
  })));
  vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
    gstRatePercent: 18, launchControls: { paidScreeningEnabled: true },
  } as any);
}, 30000);
afterAll(async () => {
  vi.restoreAllMocks();
  await mongoose.disconnect();
  await db?.stop();
});

it.each(['reveal', 'screening'])('assigns a prepaid %s package once within the purchasing agency', async kind => {
  const pkg = kind === 'reveal'
    ? (await BillingService.purchaseProfilePackage(String(agency), undefined, 'pkg_10', userId, { paymentMethod: 'razorpay' })).profilePackage
    : (await ScreeningCreditService.purchaseScreeningPackage(String(agency), 'screen_250', userId,
        { pendingAssignment: true, scopeSource: 'external_app' })).lot;
  expect(pkg.pendingAssignment).toBe(true);
  expect(pkg.requirementId).toBeUndefined();
  const assign = (agencyId: Types.ObjectId, requirementId: Types.ObjectId) =>
    request(app).post('/api/agency/assign-package').set('Authorization', 'Bearer ' + generateToken({
      agencyId: String(agencyId), userId, role: 'agency_admin', email: 'buyer@example.com',
    })).send({ kind, packageId: pkg._id, requirementId });
  const otherJob = await JobRequirement.findOne({ agencyId: foreign }).orFail();
  await assign(foreign, otherJob._id).expect(409);
  await assign(agency, otherJob._id).expect(409);
  await assign(agency, job).expect(200);
  await assign(agency, job).expect(409);
  const saved = kind === 'reveal' ? await ProfilePackage.findById(pkg._id) : await ScreeningCreditLot.findById(pkg._id);
  expect(String(saved?.requirementId)).toBe(String(job));
  expect(saved?.requirementVersion).toBe(3);
  expect(saved?.pendingAssignment).toBeUndefined();
  if (kind === 'screening') expect(saved).toMatchObject({ remainingCredits: 250, scopeSource: 'external_app', remainingResults: 25 });
});
