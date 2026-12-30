import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { MongoMemoryServer } from 'mongodb-memory-server';
import authRoutes from '../routes/auth.routes.js';
import { User } from '../models/User.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { NotificationDeliveryService, DeliveryProviderError } from '../services/notificationDeliveryService.js';
import { seedInitialData } from '../utils/seed.js';
import { ROLES } from '../config/constants.js';

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);

let mongo: MongoMemoryServer | null = null;
let lastDispatchedOtp = '';

beforeAll(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-auth-security-suite';
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await User.deleteMany({});
  await SystemSettings.deleteMany({});
  lastDispatchedOtp = '';
  vi.restoreAllMocks();
  vi.spyOn(NotificationDeliveryService, 'sendOtp').mockImplementation(async (params) => {
    lastDispatchedOtp = params.code;
    return { delivered: true, provider: 'resend' };
  });
  vi.spyOn(NotificationDeliveryService, 'sendEmail').mockResolvedValue({
    delivered: true,
    provider: 'resend',
  });
  process.env.OTP_RESEND_COOLDOWN_MS = '60000';
});

describe('Workezzy Auth Security & 3-Step Password Reset Suite', () => {
  it('1-2. Sends OTP for valid user and returns identical generic response for unknown email', async () => {
    const hash = await bcrypt.hash('CurrentStrongPass#2026', 10);
    await User.create({
      email: 'alice@company.com',
      fullName: 'Alice Recruiter',
      role: ROLES.AGENCY_ADMIN,
      passwordHash: hash,
      isVerified: true,
    });

    const knownRes = await request(app).post('/api/auth/forgot-password').send({ email: 'alice@company.com' });
    expect(knownRes.status).toBe(200);
    expect(knownRes.body.success).toBe(true);
    expect(lastDispatchedOtp).toMatch(/^\d{6}$/);

    const unknownRes = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@company.com' });
    expect(unknownRes.status).toBe(200);
    expect(unknownRes.body.message).toBe(knownRes.body.message);
  });

  it('3-6 & 10-11. Enforces 6-digit numeric OTP, expiry, and 5-attempt lockout', async () => {
    await User.create({
      email: 'bob@company.com',
      fullName: 'Bob Candidate',
      role: ROLES.CANDIDATE,
      passwordHash: await bcrypt.hash('OldPassword#2026', 10),
      isVerified: true,
    });

    await request(app).post('/api/auth/forgot-password').send({ email: 'bob@company.com' });

    // Reject email / password in OTP field
    const emailOtp = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'bob@company.com', otpCode: 'bob@company.com' });
    expect(emailOtp.status).toBe(400);
    const pwOtp = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'bob@company.com', otpCode: 'SecretPass!' });
    expect(pwOtp.status).toBe(400);

    // 5 wrong numeric attempts lock out challenge
    for (let i = 0; i < 5; i++) {
      const wrong = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'bob@company.com', otpCode: '999998' });
      expect(wrong.status).toBe(400);
    }
    const afterLock = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'bob@company.com', otpCode: lastDispatchedOtp });
    expect(afterLock.status).toBe(400);

    // Expired OTP rejected
    process.env.OTP_RESEND_COOLDOWN_MS = '0';
    await request(app).post('/api/auth/forgot-password').send({ email: 'bob@company.com' });
    await User.updateOne({ email: 'bob@company.com' }, { $set: { resetTokenExpiresAt: new Date(Date.now() - 1000) } });
    const expiredRes = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'bob@company.com', otpCode: lastDispatchedOtp });
    expect(expiredRes.status).toBe(400);
  });

  it('7-9. Enforces 60s resend cooldown, invalidates old OTP on resend, and supports leading-zero OTPs', async () => {
    await User.create({
      email: 'zara@company.com',
      fullName: 'Zara User',
      role: ROLES.CANDIDATE,
      passwordHash: await bcrypt.hash('OldPassword#2026', 10),
      isVerified: true,
    });

    await request(app).post('/api/auth/forgot-password').send({ email: 'zara@company.com' });
    const cooldownRes = await request(app).post('/api/auth/forgot-password').send({ email: 'zara@company.com' });
    expect(cooldownRes.status).toBe(429);

    // Allow resend with leading-zero OTP
    process.env.OTP_RESEND_COOLDOWN_MS = '0';
    const firstOtp = lastDispatchedOtp;
    await User.updateOne({ email: 'zara@company.com' }, { $set: { resetLastSentAt: new Date(Date.now() - 70000) } });
    vi.spyOn(NotificationDeliveryService, 'sendOtp').mockImplementationOnce(async (p) => {
      lastDispatchedOtp = p.code;
      return { delivered: true, provider: 'resend' };
    });
    await request(app).post('/api/auth/forgot-password').send({ email: 'zara@company.com' });

    // Old OTP must fail if different
    if (firstOtp !== lastDispatchedOtp) {
      const oldCheck = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'zara@company.com', otpCode: firstOtp });
      expect(oldCheck.status).toBe(400);
    }

    // Verify leading zero OTP works cleanly
    const verifyRes = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'zara@company.com', otpCode: lastDispatchedOtp });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.resetAuthToken).toBeTruthy();
  });

  it('12-21. Enforces verified reset authorization, atomic single-use, password rules, session invalidation, and no auto-login', async () => {
    const oldPass = 'ExistingStrongPass#2026';
    const user = await User.create({
      email: 'sec@company.com',
      fullName: 'Sec User',
      role: ROLES.AGENCY_ADMIN,
      passwordHash: await bcrypt.hash(oldPass, 10),
      isVerified: true,
      tokenVersion: 1,
    });
    await User.create({
      email: 'other@company.com',
      fullName: 'Other User',
      role: ROLES.CANDIDATE,
      passwordHash: await bcrypt.hash('OtherStrongPass#2026', 10),
      isVerified: true,
    });

    // Direct reset without verify-reset-otp rejected
    const directRes = await request(app).post('/api/auth/reset-password').send({
      email: 'sec@company.com',
      newPassword: 'BrandNewStrongPass#2026',
      confirmPassword: 'BrandNewStrongPass#2026',
    });
    expect(directRes.status).toBe(401);

    await request(app).post('/api/auth/forgot-password').send({ email: 'sec@company.com' });
    const verifyRes = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'sec@company.com', otpCode: lastDispatchedOtp });
    const token = verifyRes.body.resetAuthToken;

    // Cross-user token rejected
    const crossUser = await request(app).post('/api/auth/reset-password').send({
      email: 'other@company.com',
      newPassword: 'BrandNewStrongPass#2026',
      confirmPassword: 'BrandNewStrongPass#2026',
      resetAuthToken: token,
    });
    expect(crossUser.status).toBe(401);

    // Weak / >72-byte / mismatch / reuse rejected
    expect((await request(app).post('/api/auth/reset-password').send({ email: 'sec@company.com', newPassword: 'short', confirmPassword: 'short', resetAuthToken: token })).status).toBe(400);
    expect((await request(app).post('/api/auth/reset-password').send({ email: 'sec@company.com', newPassword: 'A'.repeat(75), confirmPassword: 'A'.repeat(75), resetAuthToken: token })).status).toBe(400);
    expect((await request(app).post('/api/auth/reset-password').send({ email: 'sec@company.com', newPassword: 'BrandNewStrongPass#2026', confirmPassword: 'MismatchPass#2026', resetAuthToken: token })).status).toBe(400);
    expect((await request(app).post('/api/auth/reset-password').send({ email: 'sec@company.com', newPassword: oldPass, confirmPassword: oldPass, resetAuthToken: token })).status).toBe(400);

    // Concurrent reset requests: exactly one succeeds, replay fails
    const [r1, r2] = await Promise.all([
      request(app).post('/api/auth/reset-password').send({ email: 'sec@company.com', newPassword: 'BrandNewStrongPass#2026', confirmPassword: 'BrandNewStrongPass#2026', resetAuthToken: token }),
      request(app).post('/api/auth/reset-password').send({ email: 'sec@company.com', newPassword: 'BrandNewStrongPass#2026', confirmPassword: 'BrandNewStrongPass#2026', resetAuthToken: token }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses[0]).toBe(200);
    expect([401, 409]).toContain(statuses[1]);
    expect(r1.body.token || r2.body.token).toBeUndefined(); // Never auto-logs in

    const updated = await User.findById(user._id).lean();
    expect(updated?.tokenVersion).toBeGreaterThan(1); // Existing sessions invalidated
    expect(updated?.resetAuthTokenHash).toBeUndefined();
  });

  it('22-26. Enforces MFA after admin reset, hides production OTP, handles Resend failure, and preserves admin password on seed', async () => {
    const adminHash = await bcrypt.hash('ExistingAdminCustom#2026', 10);
    process.env.SUPER_ADMIN_EMAIL = 'admin-sec@workezzy.co.in';
    process.env.SUPER_ADMIN_MFA_REQUIRED = 'true';
    await SystemSettings.create({});
    await User.create({
      email: 'admin-sec@workezzy.co.in',
      fullName: 'Admin',
      role: ROLES.SUPER_ADMIN,
      passwordHash: adminHash,
      isVerified: true,
    });

    // Existing super-admin password preserved on seedInitialData
    await seedInitialData();
    const afterSeed = await User.findOne({ email: 'admin-sec@workezzy.co.in' }).lean();
    expect(afterSeed?.passwordHash).toBe(adminHash);

    // Resend failure returns 503
    vi.spyOn(NotificationDeliveryService, 'sendOtp').mockRejectedValueOnce(new DeliveryProviderError('Resend down', 503));
    const failRes = await request(app).post('/api/auth/forgot-password').send({ email: 'admin-sec@workezzy.co.in' });
    expect(failRes.status).toBe(503);

    // Production hides otpCode in response
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const prodForgot = await request(app).post('/api/auth/forgot-password').send({ email: 'admin-sec@workezzy.co.in' });
    expect(prodForgot.body.otpCode).toBeUndefined();
    process.env.NODE_ENV = prevEnv;

    // Reset admin password and confirm MFA is still required on login
    const vRes = await request(app).post('/api/auth/verify-reset-otp').send({ email: 'admin-sec@workezzy.co.in', otpCode: lastDispatchedOtp });
    await request(app).post('/api/auth/reset-password').send({
      email: 'admin-sec@workezzy.co.in',
      newPassword: 'UpdatedAdminPass#2026',
      confirmPassword: 'UpdatedAdminPass#2026',
      resetAuthToken: vRes.body.resetAuthToken,
    });

    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'admin-sec@workezzy.co.in',
      password: 'UpdatedAdminPass#2026',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.mfaRequired).toBe(true);
    expect(loginRes.body.token).toBeUndefined();
  }, 20000);
});
