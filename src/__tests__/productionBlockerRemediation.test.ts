import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { isolatedDatabase } from './isolatedDatabase.js';
import app, { isOriginAllowed } from '../index.js';
import { validateProductionConfig, getJwtSecret } from '../config/secrets.js';
import { generateToken } from '../utils/jwt.js';
import { canRevealCandidateDetails } from '../middleware/auth.js';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { AuditLog } from '../models/AuditLog.js';
import { Payment } from '../models/Payment.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { BillingService } from '../services/billingService.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { StorageServiceFactory, getStorageEnvironmentPrefix } from '../services/storageService.js';
import { getEnvironmentQueueName, getRedisKeyPrefix } from '../services/queueService.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { ROLES } from '../config/constants.js';

describe('Workezzy Production Blocker Remediation & Security Verification Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. PRODUCTION SECRETS & STARTUP VALIDATION
  // =========================================================================
  describe('1. Production Secrets & Startup Validation', () => {
    it('fails startup validation in production when mandatory secrets are missing or use dev defaults', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_SECRET;
      delete process.env.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;
      delete process.env.RAZORPAY_WEBHOOK_SECRET;
      delete process.env.MONGODB_URI;
      delete process.env.FRONTEND_URL;

      expect(() => validateProductionConfig()).toThrow(/Production configuration validation failed/i);
      expect(() => getJwtSecret()).toThrow(/JWT_SECRET/);
    });

    it('rejects hardcoded default JWT_SECRET in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'workessy_super_secure_jwt_secret_key_2026_production';
      expect(() => getJwtSecret()).toThrow(/JWT_SECRET/);
    });

    it('passes startup validation when all production secrets, DB, storage, delivery and origins are configured', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RAZORPAY_KEY_ID = 'rzp_live_workezzy_12345';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_live_secret_abcdef123456';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_live_abcdef123456';
      process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster.mongodb.net/workessy';
      process.env.MONGODB_DB_NAME = 'workessy';
      process.env.FRONTEND_URL = 'https://app.workezzy.com';
      process.env.STORAGE_TYPE = 's3';
      process.env.AWS_S3_BUCKET = 'workezzy-prod-resumes';
      process.env.AWS_ACCESS_KEY_ID = 'AKIA_TEST_KEY';
      process.env.AWS_SECRET_ACCESS_KEY = 'secret_access_key_value';
      process.env.RESEND_API_KEY = 're_prod_key';
      process.env.EMAIL_FROM = 'no-reply@workezzy.com';

      expect(() => validateProductionConfig()).not.toThrow();
    });

    it('rejects staging/test/dev database names and test Razorpay keys in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RAZORPAY_KEY_ID = 'rzp_test_workezzy_12345';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_live_secret_abcdef123456';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_live_abcdef123456';
      process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster.mongodb.net/workessy_staging';
      process.env.MONGODB_DB_NAME = 'workessy_staging';
      process.env.FRONTEND_URL = 'https://app.workezzy.com';

      expect(() => validateProductionConfig()).toThrow(/must be separated from staging\/test\/dev/i);
      expect(() => validateProductionConfig()).toThrow(/live RAZORPAY_KEY_ID/i);
    });

    it('enforces strict two-way isolation in staging (rejects prod DB, prod S3 bucket, live Razorpay key)', () => {
      process.env.NODE_ENV = 'staging';
      process.env.JWT_SECRET = 'staging_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RAZORPAY_KEY_ID = 'rzp_live_wrong_env';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_123456';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_123456';
      process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster.mongodb.net/workessy';
      process.env.MONGODB_DB_NAME = 'workessy';
      process.env.FRONTEND_URL = 'https://staging.workezzy.com';
      process.env.STORAGE_TYPE = 's3';
      process.env.AWS_S3_BUCKET = 'workezzy-prod-resumes';
      process.env.AWS_ACCESS_KEY_ID = 'AKIA_STAGING';
      process.env.AWS_SECRET_ACCESS_KEY = 'secret_staging';

      expect(() => validateProductionConfig()).toThrow(/cannot target production database/i);
      expect(() => validateProductionConfig()).toThrow(/cannot reference production/i);
      expect(() => validateProductionConfig()).toThrow(/live credentials are forbidden/i);
    });
  });

  // =========================================================================
  // 2. PAYMENT SECURITY & WEBHOOK VALIDATION
  // =========================================================================
  describe('2. Payment Security & Razorpay Webhook Hardening', () => {
    const agencyId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const webhookSecret = 'whsec_prod_test_secret_987654321';

    it('rejects webhook requests with missing signature in production (401)', async () => {
      process.env.NODE_ENV = 'production';
      process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

      const res = await request(app)
        .post('/api/payments/webhook')
        .send({ event: 'order.paid', orderId: 'order_forged_1' });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/Missing Razorpay webhook signature/i);
    });

    it('rejects webhook requests with invalid signature in production (400)', async () => {
      process.env.NODE_ENV = 'production';
      process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-razorpay-signature', '0'.repeat(64))
        .send({ event: 'order.paid', orderId: 'order_forged_2' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/Invalid webhook signature/i);
    });

    it('accepts valid raw-body HMAC signature in production and enforces duplicate-event idempotency', async () => {
      process.env.NODE_ENV = 'production';
      process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

      const paymentRecord: any = {
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_prod_valid_1',
        agencyId: new mongoose.Types.ObjectId(agencyId),
        userId: new mongoose.Types.ObjectId(userId),
        itemType: 'wallet_topup',
        amountRupees: 1000,
        totalAmountRupees: 1180,
        status: 'created',
        processedWebhookEvents: [],
        save: vi.fn().mockImplementation(async function (this: any) { return this; }),
      };

      vi.spyOn(Payment, 'findOne').mockResolvedValue(paymentRecord);
      const creditSpy = vi.spyOn(BillingService, 'creditWallet').mockResolvedValue({ newBalance: 1000 } as any);

      const rawPayload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_prod_1',
              order_id: 'order_prod_valid_1',
              amount: 118000,
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      });
      const validSig = crypto.createHmac('sha256', webhookSecret).update(rawPayload).digest('hex');

      const firstRes = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .set('x-razorpay-event-id', 'evt_unique_001')
        .send(rawPayload);

      expect(firstRes.status).toBe(200);
      expect(creditSpy).toHaveBeenCalledTimes(1);
      expect(paymentRecord.status).toBe('paid');

      // Duplicate delivery of the same event must NOT credit again
      const secondRes = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .set('x-razorpay-event-id', 'evt_unique_001')
        .send(rawPayload);

      expect(secondRes.status).toBe(200);
      expect(secondRes.body.message).toMatch(/idempotent/i);
      expect(creditSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects webhook when gateway amount mismatches server-side order amount', async () => {
      process.env.NODE_ENV = 'production';
      process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

      vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId: 'order_tamper_1',
        itemType: 'wallet_topup',
        amountRupees: 5000,
        totalAmountRupees: 5900,
        status: 'created',
        processedWebhookEvents: [],
      } as any);
      const creditSpy = vi.spyOn(BillingService, 'creditWallet');

      const rawPayload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_tamper_1',
              order_id: 'order_tamper_1',
              amount: 100, // 1 INR instead of 5900 INR
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      });
      const validSig = crypto.createHmac('sha256', webhookSecret).update(rawPayload).digest('hex');

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .send(rawPayload);

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/amount mismatch/i);
      expect(creditSpy).not.toHaveBeenCalled();
    });

    it('rejects /api/payments/verify when client-submitted amount mismatches server record', async () => {
      process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'rzp_test_secret_123456';
      const token = generateToken({ userId, email: 'a@agency.com', role: ROLES.AGENCY_ADMIN, agencyId });
      vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId: 'order_verify_tamper',
        userId: new mongoose.Types.ObjectId(userId),
        agencyId: new mongoose.Types.ObjectId(agencyId),
        itemType: 'wallet_topup',
        amountRupees: 5000,
        totalAmountRupees: 5900,
        status: 'created',
      } as any);

      const validVerifySig = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
        .update('order_verify_tamper|pay_123')
        .digest('hex');

      const res = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${token}`)
        .send({
          orderId: 'order_verify_tamper',
          paymentId: 'pay_123',
          signature: validVerifySig,
          amountRupees: 999999,
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/amount mismatch/i);
    });
  });

  // =========================================================================
  // 3. OTP & PASSWORD RESET DELIVERY SECURITY
  // =========================================================================
  describe('3. OTP & Password Reset Security', () => {
    it('delivers OTP via provider in production without returning or logging OTP, and stores hashed OTP', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RESEND_API_KEY = 're_test_mock_key';

      let capturedEmailText = '';
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        capturedEmailText = body.text;
        return { ok: true, status: 200, json: async () => ({ id: 'msg_1' }) };
      }));

      const userDoc: any = {
        _id: new mongoose.Types.ObjectId(),
        email: 'candidate@workezzy.com',
        role: ROLES.CANDIDATE,
        status: 'active',
        save: vi.fn().mockResolvedValue(true),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const res = await request(app)
        .post('/api/auth/send-otp')
        .send({ email: 'candidate@workezzy.com' });

      expect(res.status).toBe(200);
      expect(res.body.otpCode).toBeUndefined(); // Never exposed in production!
      const otpMatch = capturedEmailText.match(/\b(\d{6})\b/);
      expect(otpMatch).not.toBeNull();
      const sentOtp = otpMatch![1];

      // Stored OTP must be hashed, not plaintext
      expect(userDoc.otpCode).toBeDefined();
      expect(userDoc.otpCode).not.toBe(sentOtp);
      expect(userDoc.otpCode).toHaveLength(64);

      // Must never print OTP in production logs
      const allLogs = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(allLogs).not.toContain(sentOtp);
    });

    it('enforces anti-enumeration on /send-otp and /forgot-password', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      vi.spyOn(User, 'findOne').mockResolvedValue(null);

      const otpRes = await request(app).post('/api/auth/send-otp').send({ email: 'nobody@workezzy.com' });
      const resetRes = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@workezzy.com' });

      expect(otpRes.status).toBe(200);
      expect(resetRes.status).toBe(200);
      expect(otpRes.body.otpCode).toBeUndefined();
      expect(resetRes.body.otpCode).toBeUndefined();
    });

    it('fails safely (503) in production when delivery provider is unavailable', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      delete process.env.RESEND_API_KEY;
      delete process.env.SENDGRID_API_KEY;
      delete process.env.EMAIL_WEBHOOK_URL;

      vi.spyOn(User, 'findOne').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        email: 'user@workezzy.com',
        save: vi.fn(),
      } as any);

      const res = await request(app).post('/api/auth/send-otp').send({ email: 'user@workezzy.com' });
      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
    });

    it('enforces resend throttling, OTP attempt limits, expiry and single-use reset authorization', async ({onTestFinished}) => {
      await mongoose.connect(isolatedDatabase('resetWorkflow'));
      onTestFinished(async () => { vi.unstubAllGlobals(); await mongoose.disconnect(); });
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RESEND_API_KEY = 're_test_mock_key';
      process.env.OTP_RESEND_COOLDOWN_MS = '60000';

      let sentResetOtp = '';
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        sentResetOtp = body.text.match(/\b(\d{6})\b/)?.[1] ?? sentResetOtp;
        return { ok: true, status: 200, json: async () => ({ id: 'msg_2' }) };
      }));

      const userDoc = await User.create({
        fullName: 'Reset Test',
        email: 'reset@workezzy.com',
        role: ROLES.CANDIDATE,
        status: 'active',
        resetTokenAttempts: 0,
      });

      // 1. First forgot-password succeeds
      const first = await request(app).post('/api/auth/forgot-password').send({ email: 'reset@workezzy.com' });
      expect(first.status).toBe(200);

      // 2. Immediate resend is throttled (429)
      const throttled = await request(app).post('/api/auth/forgot-password').send({ email: 'reset@workezzy.com' });
      expect(throttled.status).toBe(429);

      // 3. Invalid code increments attempts until locked (429)
      for (let i = 0; i < 5; i++) {
        const bad = await request(app).post('/api/auth/verify-reset-otp').send({
          email: 'reset@workezzy.com',
          otpCode: sentResetOtp === '000000' ? '000001' : '000000',
        });
        expect(bad.status).toBe(400);
      }
      const locked = await request(app).post('/api/auth/verify-reset-otp').send({
        email: 'reset@workezzy.com',
        otpCode: sentResetOtp,
        newPassword: 'NewPassword123',
      });
      expect(locked.status).toBe(400); // resetTokenHash was cleared after 5 attempts

      // 4. Re-issue fresh reset token (bypass cooldown for test) and reset password successfully
      const issue = async () => {
        await User.updateOne({_id:userDoc._id}, {$set:{resetLastSentAt:new Date(Date.now()-120000)}});
        await request(app).post('/api/auth/forgot-password').send({email:userDoc.email}).expect(200);
      };
      await issue();
      await User.updateOne({_id:userDoc._id}, {$set:{resetTokenExpiresAt:new Date(Date.now()-1000)}});
      const verify = () => request(app).post('/api/auth/verify-reset-otp').send({email:userDoc.email,otpCode:sentResetOtp});
      await verify().expect(400);
      await issue();
      const {body:{resetAuthToken}} = await verify().expect(200);

      const okReset = await request(app).post('/api/auth/reset-password').send({
        email: 'reset@workezzy.com',
        resetAuthToken,
        confirmPassword: 'NewStrongPassword123',
        newPassword: 'NewStrongPassword123',
      });
      expect(okReset.status).toBe(200);
      expect((await User.findById(userDoc._id))?.resetTokenHash).toBeUndefined();

      // 5. Reusing the same reset token fails
      const reuse = await request(app).post('/api/auth/reset-password').send({
        email: 'reset@workezzy.com',
        resetAuthToken,
        confirmPassword: 'AnotherPassword123',
        newPassword: 'AnotherPassword123',
      });
      expect(reuse.status).toBe(401);
    });

    it('requires password + MFA step-up for Super Admin login in production', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RESEND_API_KEY = 're_test_mock_key';

      let sentMfa = '';
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        sentMfa = body.text.match(/\b(\d{6})\b/)[1];
        return { ok: true, status: 200, json: async () => ({ id: 'mfa_1' }) };
      }));

      const bcrypt = await import('bcryptjs');
      const adminHash = await bcrypt.default.hash('AdminStrongPass123!', 10);
      const adminDoc: any = {
        _id: new mongoose.Types.ObjectId(),
        email: 'super@workezzy.com',
        fullName: 'Super Admin',
        role: ROLES.SUPER_ADMIN,
        passwordHash: adminHash,
        status: 'active',
        otpAttempts: 0,
        save: vi.fn().mockResolvedValue(true),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(adminDoc);

      // Step 1: Password only -> triggers MFA challenge, no JWT issued
      const step1 = await request(app).post('/api/auth/login').send({
        email: 'super@workezzy.com',
        password: 'AdminStrongPass123!',
      });
      expect(step1.status).toBe(200);
      expect(step1.body.mfaRequired).toBe(true);
      expect(step1.body.token).toBeUndefined();

      // Step 2: Password + wrong MFA -> rejected (401)
      const badMfa = await request(app).post('/api/auth/login').send({
        email: 'super@workezzy.com',
        password: 'AdminStrongPass123!',
        mfaCode: '000000',
      });
      expect(badMfa.status).toBe(401);

      // Step 3: Password + valid MFA -> issues Super Admin JWT
      const step2 = await request(app).post('/api/auth/login').send({
        email: 'super@workezzy.com',
        password: 'AdminStrongPass123!',
        mfaCode: sentMfa,
      });
      expect(step2.status).toBe(200);
      expect(step2.body.success).toBe(true);
      expect(step2.body.token).toBeDefined();

      // Step 4: Replaying the same MFA code fails
      const replay = await request(app).post('/api/auth/login').send({
        email: 'super@workezzy.com',
        password: 'AdminStrongPass123!',
        mfaCode: sentMfa,
      });
      expect(replay.status).toBe(401);
      expect(replay.body.token).toBeUndefined();
    });

    it('enforces MFA resend cooldown, 5-attempt lockout, and single-winner concurrent MFA verification', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'prod_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
      process.env.RESEND_API_KEY = 're_test_mock_key';
      process.env.OTP_RESEND_COOLDOWN_MS = '60000';

      let sentMfa = '';
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        sentMfa = body.text.match(/\b(\d{6})\b/)[1];
        return { ok: true, status: 200, json: async () => ({ id: 'mfa_conc' }) };
      }));

      const bcrypt = await import('bcryptjs');
      const adminHash = await bcrypt.default.hash('AdminStrongPass123!', 10);
      const adminDoc: any = {
        _id: new mongoose.Types.ObjectId(),
        email: 'superconc@workezzy.com',
        fullName: 'Super Admin',
        role: ROLES.SUPER_ADMIN,
        passwordHash: adminHash,
        status: 'active',
        otpAttempts: 0,
        save: vi.fn().mockImplementation(async function (this: any) {
          await new Promise((r) => setTimeout(r, 15));
          return this;
        }),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(adminDoc);

      // 1. First MFA challenge succeeds
      const chal1 = await request(app).post('/api/auth/login').send({
        email: 'superconc@workezzy.com',
        password: 'AdminStrongPass123!',
      });
      expect(chal1.status).toBe(200);
      expect(chal1.body.mfaRequired).toBe(true);

      // 2. Immediate password-only resend is throttled (429)
      const throttled = await request(app).post('/api/auth/login').send({
        email: 'superconc@workezzy.com',
        password: 'AdminStrongPass123!',
      });
      expect(throttled.status).toBe(429);

      // 3. Two simultaneous MFA verifications -> exactly one 200, one 401
      const [r1, r2] = await Promise.all([
        request(app).post('/api/auth/login').send({
          email: 'superconc@workezzy.com',
          password: 'AdminStrongPass123!',
          mfaCode: sentMfa,
        }),
        request(app).post('/api/auth/login').send({
          email: 'superconc@workezzy.com',
          password: 'AdminStrongPass123!',
          mfaCode: sentMfa,
        }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([200, 401]);

      // 4. OTP-only login cannot bypass MFA for Super Admin
      const otpOnly = await request(app).post('/api/auth/login').send({
        email: 'superconc@workezzy.com',
        otpCode: '123456',
      });
      expect(otpOnly.status).toBe(400);
    });
  });

  // =========================================================================
  // 4. ROLE & TENANT ISOLATION
  // =========================================================================
  describe('4. Backend Role & Multi-Tenant Isolation', () => {
    const candidateToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'cand@workezzy.com',
      role: ROLES.CANDIDATE,
      candidateId: new mongoose.Types.ObjectId().toString(),
    });
    const agencyAId = new mongoose.Types.ObjectId().toString();
    const agencyBId = new mongoose.Types.ObjectId().toString();
    const recruiterAToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'rec@agencya.com',
      role: ROLES.RECRUITER,
      agencyId: agencyAId,
    });
    const superAdminToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'super@workezzy.com',
      role: ROLES.SUPER_ADMIN,
    });

    it('blocks candidate from agency and super-admin endpoints (403)', async () => {
      const agencyRes = await request(app)
        .get('/api/agency/dashboard-stats')
        .set('Authorization', `Bearer ${candidateToken}`);
      expect(agencyRes.status).toBe(403);

      const adminRes = await request(app)
        .get('/api/admin/overview-metrics')
        .set('Authorization', `Bearer ${candidateToken}`);
      expect(adminRes.status).toBe(403);
    });

    it('blocks agency recruiter from candidate-only endpoints and super-admin endpoints (403)', async () => {
      const candProfileRes = await request(app)
        .get('/api/candidates/profile')
        .set('Authorization', `Bearer ${recruiterAToken}`);
      expect(candProfileRes.status).toBe(403);

      const applyRes = await request(app)
        .post(`/api/requirements/${new mongoose.Types.ObjectId()}/apply`)
        .set('Authorization', `Bearer ${recruiterAToken}`);
      expect(applyRes.status).toBe(403);

      const adminRes = await request(app)
        .get('/api/admin/overview-metrics')
        .set('Authorization', `Bearer ${recruiterAToken}`);
      expect(adminRes.status).toBe(403);
    });

    it('rejects undefined or arbitrary roles even if agencyId is present (403)', async () => {
      const undefinedRoleToken = generateToken({
        userId: new mongoose.Types.ObjectId().toString(),
        email: 'bad@agencya.com',
        role: undefined as any,
        agencyId: agencyAId,
      });
      const resUndefined = await request(app)
        .get('/api/agency/dashboard-stats')
        .set('Authorization', `Bearer ${undefinedRoleToken}`);
      expect(resUndefined.status).toBe(403);

      const arbitraryRoleToken = generateToken({
        userId: new mongoose.Types.ObjectId().toString(),
        email: 'bad2@agencya.com',
        role: 'guest_hacker',
        agencyId: agencyAId,
      });
      const resArbitrary = await request(app)
        .get('/api/agency/dashboard-stats')
        .set('Authorization', `Bearer ${arbitraryRoleToken}`);
      expect(resArbitrary.status).toBe(403);
    });

    it('blocks cross-tenant access when Agency A tries to access Agency B requirement or reveal check', async () => {
      const agencyBReqId = new mongoose.Types.ObjectId().toString();
      const populateChain: any = { populate: vi.fn() };
      populateChain.populate.mockReturnValueOnce(populateChain).mockResolvedValueOnce(null);
      vi.spyOn(JobRequirement, 'findOne').mockReturnValue(populateChain);

      const res = await request(app)
        .get(`/api/requirements/${agencyBReqId}`)
        .set('Authorization', `Bearer ${recruiterAToken}`);
      expect(res.status).toBe(404);

      vi.spyOn(JobRequirement, 'exists').mockResolvedValue(null);
      const canReveal = await canRevealCandidateDetails(agencyAId, new mongoose.Types.ObjectId().toString(), agencyBReqId);
      expect(canReveal).toBe(false);
    });

    it('allows super_admin to access admin oversight endpoints', async () => {
      vi.spyOn(SystemSettings, 'findOne').mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as any);
      vi.spyOn(AIFactory, 'checkAllProvidersHealth').mockResolvedValue({} as any);
      const res = await request(app)
        .get('/api/admin/ai-status')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  // =========================================================================
  // 5. CORS, INFRASTRUCTURE & HEALTH CHECKS
  // =========================================================================
  describe('5. CORS Allowlist, Infrastructure Guards & Health Endpoint', () => {
    it('allows approved production origin and rejects unapproved origins', async () => {
      process.env.NODE_ENV = 'production';
      process.env.FRONTEND_URL = 'https://app.workezzy.com';
      process.env.ALLOWED_ORIGINS = 'https://workezzy.com';

      expect(isOriginAllowed('https://app.workezzy.com')).toBe(true);
      expect(isOriginAllowed('https://workezzy.com')).toBe(true);
      expect(isOriginAllowed('https://evil-attacker.com')).toBe(false);

      const okRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://app.workezzy.com');
      expect(okRes.status).toBe(200);
      expect(okRes.headers['access-control-allow-origin']).toBe('https://app.workezzy.com');

      const blockedRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://evil-attacker.com');
      expect(blockedRes.status).toBe(500);
      expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('blocks silent fallback to local Ollama in production', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.OLLAMA_BASE_URL;
      expect(AIFactory.createProvider('ollama')).toBeNull();
    });

    it('blocks ephemeral local file storage in production without S3', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.STORAGE_TYPE;
      delete process.env.AWS_ACCESS_KEY_ID;
      delete process.env.AWS_SECRET_ACCESS_KEY;
      delete process.env.AWS_S3_BUCKET;
      delete process.env.PERSISTENT_STORAGE_ALLOWED;
      StorageServiceFactory.reset();

      expect(() => StorageServiceFactory.getStorageService()).toThrow(/requires durable object storage/i);
    });

    it('isolates queue namespaces, S3 prefixes, and staging email delivery per environment', async () => {
      process.env.NODE_ENV = 'production';
      expect(getEnvironmentQueueName()).toBe('production-workessy-scheduled-tasks');
      expect(getRedisKeyPrefix()).toBe('production:bull');
      expect(getStorageEnvironmentPrefix()).toBe('prod');

      process.env.NODE_ENV = 'staging';
      expect(getEnvironmentQueueName()).toBe('staging-workessy-scheduled-tasks');
      expect(getRedisKeyPrefix()).toBe('staging:bull');
      expect(getStorageEnvironmentPrefix()).toBe('staging');

      process.env.STAGING_EMAIL_ALLOWLIST = '@workezzy-qa.com';
      process.env.RESEND_API_KEY = 're_staging_key';
      await expect(
        NotificationDeliveryService.sendOtp({
          email: 'real.customer@gmail.com',
          code: '123456',
          purpose: 'login',
        })
      ).rejects.toThrow(/STAGING_EMAIL_ALLOWLIST/);
    });
  });

  // =========================================================================
  // 6. PHASE 1 & 2: WALLET SECURITY & CLIENT MASS-ASSIGNMENT PROTECTION
  // =========================================================================
  describe('6. Wallet Credit Lockdown & Client Mass-Assignment Protection', () => {
    const agencyAId = new mongoose.Types.ObjectId().toString();
    const agencyBId = new mongoose.Types.ObjectId().toString();
    const recruiterToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'rec@agencya.com',
      role: ROLES.RECRUITER,
      agencyId: agencyAId,
    });
    const agencyAdminToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'admin@agencya.com',
      role: ROLES.AGENCY_ADMIN,
      agencyId: agencyAId,
    });
    const candidateToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'cand@workezzy.com',
      role: ROLES.CANDIDATE,
      candidateId: new mongoose.Types.ObjectId().toString(),
    });
    const superAdminToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'super@workezzy.com',
      role: ROLES.SUPER_ADMIN,
    });

    it('blocks recruiter, agency_admin, candidate, and unauthenticated users from POST /api/agency/wallet/add-funds', async () => {
      const creditSpy = vi.spyOn(BillingService, 'creditWallet');

      const unauth = await request(app).post('/api/agency/wallet/add-funds').send({ amountRupees: 5000 });
      expect(unauth.status).toBe(401);

      const recRes = await request(app)
        .post('/api/agency/wallet/add-funds')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({ amountRupees: 5000 });
      expect(recRes.status).toBe(403);

      const admRes = await request(app)
        .post('/api/agency/wallet/add-funds')
        .set('Authorization', `Bearer ${agencyAdminToken}`)
        .send({ amountRupees: 5000 });
      expect(admRes.status).toBe(403);

      const candRes = await request(app)
        .post('/api/agency/wallet/add-funds')
        .set('Authorization', `Bearer ${candidateToken}`)
        .send({ amountRupees: 5000 });
      expect(candRes.status).toBe(403);

      expect(creditSpy).not.toHaveBeenCalled();
    });

    it('allows super_admin wallet adjustment with mandatory reason and creates an AuditLog', async () => {
      vi.spyOn(Agency, 'findById').mockResolvedValue({ _id: agencyAId, name: 'Agency A' } as any);
      vi.spyOn(BillingService, 'creditWallet').mockResolvedValue({ newBalance: 5000 } as any);
      const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const res = await request(app)
        .post('/api/agency/wallet/add-funds')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ agencyId: agencyAId, amountRupees: 5000, reason: 'Contractual goodwill credit' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(auditSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'ADMIN_WALLET_CREDIT_ADJUSTMENT',
          entityId: agencyAId,
        })
      );
    });

    it('prevents concurrent duplicate Razorpay webhooks from crediting wallet twice', async () => {
      process.env.NODE_ENV = 'production';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_conc_test_123456';

      const paymentRecord: any = {
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_conc_webhook_1',
        agencyId: new mongoose.Types.ObjectId(agencyAId),
        userId: new mongoose.Types.ObjectId(),
        itemType: 'wallet_topup',
        amountRupees: 2000,
        totalAmountRupees: 2360,
        status: 'created',
        processedWebhookEvents: [],
        save: vi.fn().mockImplementation(async function (this: any) {
          await new Promise((r) => setTimeout(r, 15));
          return this;
        }),
      };
      vi.spyOn(Payment, 'findOne').mockResolvedValue(paymentRecord);
      const creditSpy = vi.spyOn(BillingService, 'creditWallet').mockResolvedValue({ newBalance: 2000 } as any);

      const rawPayload = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_conc_1',
              order_id: 'order_conc_webhook_1',
              amount: 236000,
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      });
      const sig = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(rawPayload).digest('hex');

      await Promise.all([
        request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('x-razorpay-signature', sig)
          .set('x-razorpay-event-id', 'evt_conc_1')
          .send(rawPayload),
        request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('x-razorpay-signature', sig)
          .set('x-razorpay-event-id', 'evt_conc_2')
          .send(rawPayload),
      ]);

      expect(creditSpy).toHaveBeenCalledTimes(1);
    });

    it('enforces client update allowlist and blocks agencyId/system field mass assignment on PUT /api/agency/clients/:id', async () => {
      const clientId = new mongoose.Types.ObjectId().toString();
      const updateSpy = vi.spyOn(Client, 'findOneAndUpdate').mockResolvedValue({
        _id: clientId,
        agencyId: agencyAId,
        clientName: 'Acme Updated',
      } as any);

      // 1. Permitted field succeeds
      const okRes = await request(app)
        .put(`/api/agency/clients/${clientId}`)
        .set('Authorization', `Bearer ${agencyAdminToken}`)
        .send({ clientName: 'Acme Updated', city: 'Bengaluru' });
      expect(okRes.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith(
        { _id: clientId, agencyId: agencyAId },
        { $set: { clientName: 'Acme Updated', city: 'Bengaluru' } },
        { returnDocument: 'after' }
      );

      // 2. Attempt to overwrite agencyId or inject arbitrary field is rejected (400)
      const hijackRes = await request(app)
        .put(`/api/agency/clients/${clientId}`)
        .set('Authorization', `Bearer ${agencyAdminToken}`)
        .send({ clientName: 'Acme', agencyId: agencyBId, isAdmin: true });
      expect(hijackRes.status).toBe(400);

      // 3. Cross-tenant update returns 404
      updateSpy.mockResolvedValueOnce(null);
      const crossTenantRes = await request(app)
        .put(`/api/agency/clients/${clientId}`)
        .set('Authorization', `Bearer ${agencyAdminToken}`)
        .send({ clientName: 'Other Agency Client' });
      expect(crossTenantRes.status).toBe(404);

      // 4. Candidate and unauthenticated rejected
      const candRes = await request(app)
        .put(`/api/agency/clients/${clientId}`)
        .set('Authorization', `Bearer ${candidateToken}`)
        .send({ clientName: 'Hack' });
      expect(candRes.status).toBe(403);

      const unauthRes = await request(app)
        .put(`/api/agency/clients/${clientId}`)
        .send({ clientName: 'Hack' });
      expect(unauthRes.status).toBe(401);
    });
  });
});
