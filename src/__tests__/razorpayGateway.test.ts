import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { RazorpayService } from '../services/razorpayService.js';
import { BillingService } from '../services/billingService.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { Payment } from '../models/Payment.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../config/constants.js';
import { runPaymentIndexPreflight, applyPaymentIndexMigration, UnresolvedMigrationConflictError } from '../scripts/migratePaymentIndex.js';

function signCheckout(orderId: string, paymentId: string, secret = 'workessy_test_secret') {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

function signWebhook(body: unknown, secret = 'workessy_webhook_secret') {
  return crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');
}

describe('Razorpay Gateway & MongoDB Payment Index Comprehensive Suite', () => {
  const originalEnv = { ...process.env };
  const agencyId = new mongoose.Types.ObjectId().toString();
  const userId = new mongoose.Types.ObjectId().toString();
  const otherUserId = new mongoose.Types.ObjectId().toString();
  const superAdminId = new mongoose.Types.ObjectId().toString();
  const reqId = new mongoose.Types.ObjectId().toString();

  const agencyToken = generateToken({ userId, email: 'ag@test.com', role: ROLES.AGENCY_ADMIN, agencyId });
  const otherToken = generateToken({ userId: otherUserId, email: 'other@test.com', role: ROLES.AGENCY_ADMIN, agencyId: new mongoose.Types.ObjectId().toString() });
  const candToken = generateToken({ userId, email: 'cand@test.com', role: ROLES.CANDIDATE });
  const adminToken = generateToken({ userId: superAdminId, email: 'admin@test.com', role: ROLES.SUPER_ADMIN });

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('1. MongoDB Payment Unique Sparse Index Migration & Constraints', () => {
    it('enforces unique sparse paymentId index while allowing multiple missing paymentIds and rejecting concurrent duplicates', async () => {
      const conn = await mongoose.createConnection(isolatedDatabase('workessy_index_test')).asPromise();
      const db = conn.db!;
      const col = db.collection('payments');
      try {
        await col.deleteMany({});
        await col.dropIndexes().catch(() => {});
        await col.createIndex({ paymentId: 1 }, { name: 'paymentId_1', background: true });

        // Seed existing records (2 without paymentId, 1 with paymentId)
        await col.insertMany([
          { orderId: 'ord_pre_1', invoiceNumber: 'INV-P1', status: 'created', userId: new mongoose.Types.ObjectId(), itemType: 'wallet_topup', amountRupees: 100, gstAmountRupees: 18, totalAmountRupees: 118 },
          { orderId: 'ord_pre_2', invoiceNumber: 'INV-P2', status: 'created', userId: new mongoose.Types.ObjectId(), itemType: 'wallet_topup', amountRupees: 100, gstAmountRupees: 18, totalAmountRupees: 118 },
          { orderId: 'ord_pre_3', paymentId: 'pay_pre_1', invoiceNumber: 'INV-P3', status: 'paid', userId: new mongoose.Types.ObjectId(), itemType: 'wallet_topup', amountRupees: 100, gstAmountRupees: 18, totalAmountRupees: 118 },
        ]);

        const preflight = await runPaymentIndexPreflight(db);
        expect(preflight.readyToMigrate).toBe(true);
        expect(preflight.alreadyMigrated).toBe(false);
        expect(preflight.missingPaymentIdCount).toBe(2);
        expect(preflight.duplicateNonNullPaymentIds).toEqual([]);
        // Dry-run preflight must NEVER modify existing non-unique index
        const beforeApplyIdxs = await col.indexes();
        expect(beforeApplyIdxs.find((i) => i.name === 'paymentId_1')?.unique).not.toBe(true);

        const migrated = await applyPaymentIndexMigration(db);
        expect(migrated.action).toBe('migrated');
        const idxs = await col.indexes();
        const pidIdx = idxs.find((i) => i.name === 'paymentId_1');
        expect(pidIdx?.unique).toBe(true);
        expect(pidIdx?.sparse).toBe(true);

        // Idempotent rerun returns already_migrated without error
        const rerun = await applyPaymentIndexMigration(db);
        expect(rerun.action).toBe('already_migrated');

        // ProfileReveal unique (requirementId, candidateId) index verified & enforced
        const revCol = db.collection('profilereveals');
        const revIdxs = await revCol.indexes();
        expect(revIdxs.some((i) => i.unique === true && i.key.requirementId === 1 && i.key.candidateId === 1)).toBe(true);
        const rReq = new mongoose.Types.ObjectId();
        const rCand = new mongoose.Types.ObjectId();
        await revCol.insertOne({ requirementId: rReq, candidateId: rCand });
        await expect(revCol.insertOne({ requirementId: rReq, candidateId: rCand })).rejects.toThrow(/E11000/);

        // Existing records remain intact
        expect(await col.countDocuments()).toBe(3);

        // Multiple docs without paymentId succeed
        await col.insertOne({ orderId: 'ord_sparse_3', invoiceNumber: 'INV-S3', status: 'created' });
        expect(await col.countDocuments()).toBe(4);

        // Different paymentId succeeds
        await col.insertOne({ orderId: 'ord_diff_1', paymentId: 'pay_unique_2', invoiceNumber: 'INV-D1', status: 'paid' });

        // Duplicate paymentId fails with E11000
        await expect(
          col.insertOne({ orderId: 'ord_dup_1', paymentId: 'pay_unique_2', invoiceNumber: 'INV-DUP1', status: 'paid' })
        ).rejects.toThrow(/E11000/);

        // Concurrent duplicate paymentId insertion creates only 1 record
        const raceResults = await Promise.allSettled([
          col.insertOne({ orderId: 'ord_race_1', paymentId: 'pay_race_1', invoiceNumber: 'INV-R1', status: 'paid' }),
          col.insertOne({ orderId: 'ord_race_2', paymentId: 'pay_race_1', invoiceNumber: 'INV-R2', status: 'paid' }),
        ]);
        const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
        const rejected = raceResults.filter((r) => r.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
      } finally {
        await db.dropDatabase().catch(() => {});
        await conn.close();
      }
    });

    it('blocks migration on duplicate, explicit null, or empty-string paymentIds without deleting financial records', async () => {
      const conn = await mongoose.createConnection(isolatedDatabase('workessy_conflict_test')).asPromise();
      const db = conn.db!;
      const col = db.collection('payments');
      try {
        await col.deleteMany({});
        await col.dropIndexes().catch(() => {});
        await col.insertMany([
          { orderId: 'ord_c1', paymentId: 'pay_dup', status: 'paid' },
          { orderId: 'ord_c2', paymentId: 'pay_dup', status: 'paid' },
          { orderId: 'ord_c3', paymentId: null, status: 'created' },
          { orderId: 'ord_c4', paymentId: null, status: 'created' },
          { orderId: 'ord_c5', paymentId: '', status: 'created' },
          { orderId: 'ord_c6', paymentId: '', status: 'created' },
        ]);

        const preflight = await runPaymentIndexPreflight(db);
        expect(preflight.readyToMigrate).toBe(false);
        expect(preflight.duplicateNonNullPaymentIds).toHaveLength(1);
        expect(preflight.explicitNullPaymentIdCount).toBe(2);
        expect(preflight.emptyStringPaymentIdCount).toBe(2);
        expect(preflight.explicitNullConflicts).toHaveLength(2);
        expect(preflight.emptyStringConflicts).toHaveLength(2);

        await expect(applyPaymentIndexMigration(db)).rejects.toThrow(UnresolvedMigrationConflictError);
        // Must NEVER delete legitimate financial records
        expect(await col.countDocuments()).toBe(6);
      } finally {
        await db.dropDatabase().catch(() => {});
        await conn.close();
      }
    });
  });

  describe('2. RazorpayService Orders API & Signature Verification', () => {
    it('uses official Razorpay Orders API when test/live credentials are configured and falls back to dummy mode otherwise', async () => {
      // Dummy mode when unconfigured
      delete process.env.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;
      expect(RazorpayService.isLiveGatewayConfigured()).toBe(false);
      const dummyOrder = await RazorpayService.createGatewayOrder({ amountPaise: 236000, receipt: 'INV-1' });
      expect(dummyOrder.mode).toBe('dummy_test_mode');
      expect(dummyOrder.id).toMatch(/^order_/);

      // Configured Razorpay test credentials -> calls https://api.razorpay.com/v1/orders
      process.env.RAZORPAY_KEY_ID = 'rzp_test_custom123';
      process.env.RAZORPAY_KEY_SECRET = 'secret_custom123';
      expect(RazorpayService.isLiveGatewayConfigured()).toBe(true);

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ id: 'order_rzp_live_1', amount: 236000, currency: 'INR', receipt: 'INV-2', status: 'created' }),
      } as any);

      const liveOrder = await RazorpayService.createGatewayOrder({ amountPaise: 236000, receipt: 'INV-2' });
      expect(liveOrder.mode).toBe('razorpay_test_mode');
      expect(liveOrder.id).toBe('order_rzp_live_1');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.razorpay.com/v1/orders',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  describe('3. Checkout, Verification, Webhooks, Failures & Reconciliation', () => {
    it('creates server-priced order (never trusts frontend amount) and rejects expired order verification (410)', async () => {
      vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
        requirementSlotPriceRupees: 2000,
        profilePackage30PriceRupees: 999,
        profilePackage50PriceRupees: 1260,
        jobAssistPriceRupees: 200,
        gstRatePercent: 18,
      } as any);

      const createSpy = vi.spyOn(Payment, 'create').mockImplementation(async (doc: any) => ({ _id: 'p1', ...doc }));

      const res = await request(app)
        .post('/api/payments/create-order')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({ itemType: 'requirement_slots', quantity: 2, amountRupees: 1 }); // tampered frontend amount ignored

      expect(res.status).toBe(200);
      expect(res.body.order.amount).toBe(472000); // 2 * 2000 + 18% = 4720 INR = 472000 paise
      expect(res.body.order.currency).toBe('INR');
      expect(res.body.order.keyId).toBeDefined();
      expect(JSON.stringify(res.body)).not.toContain('workessy_test_secret');
      expect(createSpy).toHaveBeenCalled();

      // Expired order -> 410 Gone
      vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId: 'order_expired_1',
        userId,
        agencyId,
        status: 'created',
        expiresAt: new Date(Date.now() - 60_000),
      } as any);

      const expRes = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({ orderId: 'order_expired_1', paymentId: 'pay_1', signature: signCheckout('order_expired_1', 'pay_1') });
      expect(expRes.status).toBe(410);
    });

    it('rejects wrong currency, wrong amount, wrong order ID, and cross-user verify attempts', async () => {
      // Wrong currency
      const curRes = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({ orderId: 'o1', paymentId: 'p1', signature: 'sig', currency: 'USD' });
      expect(curRes.status).toBe(400);

      // Wrong order ID
      vi.spyOn(Payment, 'findOne').mockResolvedValue(null);
      const notFoundRes = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({ orderId: 'order_missing', paymentId: 'p1', signature: 'sig' });
      expect(notFoundRes.status).toBe(404);

      // Cross-user attempt -> 403
      vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId: 'order_owned_by_a',
        userId,
        agencyId,
        status: 'created',
        amountRupees: 2000,
        totalAmountRupees: 2360,
      } as any);
      const crossRes = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${otherToken}`)
        .send({ orderId: 'order_owned_by_a', paymentId: 'p1', signature: 'sig' });
      expect(crossRes.status).toBe(403);

      // Tampered amount -> 400
      const amtRes = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({ orderId: 'order_owned_by_a', paymentId: 'p1', signature: 'sig', amountRupees: 10 });
      expect(amtRes.status).toBe(400);
    });

    it('does NOT fulfill entitlements on payment.authorized webhook; fulfills once on concurrent webhooks/callbacks', async () => {
      const slotSpy = vi.spyOn(BillingService, 'purchaseRequirementSlots').mockResolvedValue({ slots: [], totalAvailableSlots: 1 } as any);

      // 1. payment.authorized -> records authorized, zero fulfillment
      const authOrder: any = {
        orderId: 'order_auth_only',
        userId,
        agencyId,
        itemType: 'requirement_slots',
        status: 'created',
        amountRupees: 2000,
        totalAmountRupees: 2360,
        processedWebhookEvents: [],
        save: vi.fn(),
      };
      vi.spyOn(Payment, 'findOne').mockResolvedValue(authOrder);

      const authBody = {
        event: 'payment.authorized',
        payload: { payment: { entity: { id: 'pay_auth_1', order_id: 'order_auth_only', amount: 236000, currency: 'INR', status: 'authorized' } } },
      };
      process.env.STRICT_WEBHOOK_CHECK = 'true';
      const authRes = await request(app)
        .post('/api/payments/webhook')
        .set('x-razorpay-signature', signWebhook(authBody))
        .send(authBody);
      expect(authRes.status).toBe(200);
      expect(authOrder.status).toBe('authorized');
      expect(slotSpy).not.toHaveBeenCalled();

      // 2. Concurrent payment.captured webhooks -> fulfilled exactly once with paymentMethod: 'razorpay'
      const capOrder: any = {
        orderId: 'order_cap_race',
        userId,
        agencyId,
        itemType: 'requirement_slots',
        status: 'authorized',
        amountRupees: 2000,
        totalAmountRupees: 2360,
        metadata: { quantity: 1 },
        processedWebhookEvents: [],
        save: vi.fn(),
      };
      vi.spyOn(Payment, 'findOne').mockResolvedValue(capOrder);
      const capBody = {
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_cap_1', order_id: 'order_cap_race', amount: 236000, currency: 'INR', status: 'captured' } } },
      };
      const sig = signWebhook(capBody);

      const [r1, r2] = await Promise.all([
        request(app).post('/api/payments/webhook').set('x-razorpay-signature', sig).send(capBody),
        request(app).post('/api/payments/webhook').set('x-razorpay-signature', sig).send(capBody),
      ]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(slotSpy).toHaveBeenCalledTimes(1);
      expect(slotSpy).toHaveBeenCalledWith(agencyId, 1, userId, { paymentMethod: 'razorpay', skipLedger: true });
    });

    it('records fulfillmentStatus=failed when fulfillment throws and allows safe admin reconciliation retry', async () => {
      const payDoc: any = {
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_fail_retry',
        userId,
        agencyId,
        itemType: 'profile_package',
        itemId: reqId,
        amountRupees: 999,
        totalAmountRupees: 1178.82,
        status: 'created',
        fulfillmentStatus: 'pending',
        metadata: { packageType: 'pkg_30', requirementId: reqId },
        save: vi.fn(),
      };

      vi.spyOn(Payment, 'findOne').mockResolvedValue(payDoc);
      vi.spyOn(Payment, 'findOneAndUpdate').mockResolvedValue(payDoc);
      vi.spyOn(JobRequirement, 'findByIdAndUpdate').mockResolvedValue({ _id: reqId } as any);
      const pkgSpy = vi
        .spyOn(BillingService, 'purchaseProfilePackage')
        .mockRejectedValueOnce(new Error('Transient DB timeout'))
        .mockResolvedValueOnce({ profilePackage: { _id: 'pkg_1' } } as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      // Initial verify -> payment captured, fulfillment fails
      const failVerify = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({
          orderId: 'order_fail_retry',
          paymentId: 'pay_retry_1',
          signature: signCheckout('order_fail_retry', 'pay_retry_1'),
        });
      expect(failVerify.status).toBe(500);
      expect(payDoc.status).toBe('paid');
      expect(payDoc.fulfillmentStatus).toBe('failed');

      // Reconciliation endpoint surfaces paidWithoutFulfillment
      vi.spyOn(Payment, 'find').mockReturnValue({
        sort: () => ({ limit: () => ({ lean: () => Promise.resolve([payDoc]) }) }),
      } as any);
      const recRes = await request(app)
        .get('/api/payments/reconcile')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(recRes.status).toBe(200);
      expect(recRes.body.summary.paidWithoutFulfillmentCount).toBe(1);

      // Safe admin retry fulfills once and marks fulfilled
      const retryRes = await request(app)
        .post('/api/payments/reconcile/order_fail_retry/retry')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(retryRes.status).toBe(200);
      expect(payDoc.fulfillmentStatus).toBe('fulfilled');
      expect(pkgSpy).toHaveBeenCalledTimes(2);
    });

    it('strictly blocks dummy_test_mode in staging/production and prevents dummy_test_mode payload tampering or unverified fulfillment', async () => {
      delete process.env.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;

      // 1. Cannot be enabled in staging or production
      process.env.NODE_ENV = 'staging';
      await expect(RazorpayService.createGatewayOrder({ amountPaise: 23600, receipt: 'INV-STG' })).rejects.toThrow(/Staging requires a test RAZORPAY_KEY_ID/);

      process.env.NODE_ENV = 'production';
      await expect(RazorpayService.createGatewayOrder({ amountPaise: 23600, receipt: 'INV-PRD' })).rejects.toThrow(/Production requires a live RAZORPAY_KEY_ID/);

      // 2. Even in test/dev dummy mode, client-injected mode/status/amount cannot bypass pricing or signature verification
      process.env.NODE_ENV = 'test';
      vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
        requirementSlotPriceRupees: 2500,
        profilePackage30PriceRupees: 999,
        profilePackage50PriceRupees: 1260,
        jobAssistPriceRupees: 200,
        gstRatePercent: 18,
      } as any);

      let storedOrder: any;
      vi.spyOn(Payment, 'create').mockImplementation(async (doc: any) => {
        storedOrder = { _id: 'p_dummy', ...doc };
        return storedOrder;
      });
      const creditSpy = vi.spyOn(BillingService, 'creditWallet');
      const slotSpy = vi.spyOn(BillingService, 'purchaseRequirementSlots');
      const pkgSpy = vi.spyOn(BillingService, 'purchaseProfilePackage');

      const orderRes = await request(app)
        .post('/api/payments/create-order')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({
          itemType: 'requirement_slots',
          quantity: 1,
          amountRupees: 1,
          status: 'paid',
          mode: 'dummy_test_mode',
        });

      expect(orderRes.status).toBe(200);
      expect(orderRes.body.order.amount).toBe(295000); // Server-calculated ₹2,500 + 18% GST = ₹2,950
      expect(storedOrder.status).toBe('created');
      expect(creditSpy).not.toHaveBeenCalled();
      expect(slotSpy).not.toHaveBeenCalled();
      expect(pkgSpy).not.toHaveBeenCalled();

      // Attempting /verify with client-injected dummy_test_mode and missing/forged signature fails 400
      vi.spyOn(Payment, 'findOne').mockResolvedValue(storedOrder);
      const verifyFail = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${agencyToken}`)
        .send({
          orderId: storedOrder.orderId,
          paymentId: 'pay_forged_dummy',
          signature: 'forged_sig',
          mode: 'dummy_test_mode',
        });
      expect(verifyFail.status).toBe(400);
      expect(slotSpy).not.toHaveBeenCalled();
    });
  });
});
