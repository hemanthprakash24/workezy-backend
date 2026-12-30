import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import authRoutes from '../routes/auth.routes.js';
import agencyRoutes from '../routes/agency.routes.js';
import aiCeoRoutes from '../routes/aiCeo.routes.js';
import cyberCustomerRoutes from '../routes/cyberCustomer.routes.js';
import workezzyPackagesRoutes from '../routes/workezzyPackages.routes.js';
import { RazorpayService } from '../services/razorpayService.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { SystemSettings } from '../models/SystemSettings.js';

let mongod: MongoMemoryServer;
let app: express.Express;
let lastOtp = '';

describe('Final Commercial Launch Readiness — Auth, AI Chiefs Team, Razorpay Diagnostics & 100-VU Load', () => {
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await SystemSettings.create({});

    vi.spyOn(NotificationDeliveryService, 'sendOtp').mockImplementation(async (opts: any) => {
      lastOtp = String(opts.code || '');
      return { delivered: true, provider: 'test' } as any;
    });
    vi.spyOn(NotificationDeliveryService, 'sendEmail').mockResolvedValue({
      delivered: true,
      provider: 'test',
    } as any);

    app = express();
    app.use(express.json());
    app.get('/api/health', (_req, res) => res.json({ status: 'healthy' }));
    app.use('/api/auth', authRoutes);
    app.use('/api/agency', agencyRoutes);
    app.use('/api/ai-ceo', aiCeoRoutes);
    app.use('/api/cybershield', cyberCustomerRoutes);
    app.use('/api/packages', workezzyPackagesRoutes);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await mongoose.disconnect();
    await mongod.stop();
  });

  it('supports standalone AI Chiefs owner registration, duplicate conflict, team invite, employee login, and strict HireSmart/owner isolation', async () => {
    const regRes = await request(app).post('/api/agency/register-ai-chiefs').send({
      name: 'Apex Advisory Pvt Ltd',
      officialEmail: 'owner@apexadvisory.in',
      phone: '9876543210',
      city: 'Chennai',
      adminFullName: 'Karthik Owner',
      password: 'StrongPassword#2026',
      policyAccepted: true,
    });
    expect(regRes.status).toBe(201);
    expect(regRes.body.agency.productAccountType).toBe('ai_chiefs_only');
    const ownerToken = regRes.body.token;

    // Duplicate registration returns 409
    const dupRes = await request(app).post('/api/agency/register-ai-chiefs').send({
      name: 'Apex Advisory Pvt Ltd',
      officialEmail: 'owner@apexadvisory.in',
      phone: '9876543210',
      city: 'Chennai',
      adminFullName: 'Karthik Owner',
      password: 'StrongPassword#2026',
      policyAccepted: true,
    });
    expect(dupRes.status).toBe(409);

    // Owner invites standalone employee without HireSmart seats
    const inviteRes = await request(app)
      .post('/api/ai-ceo/team/invite')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        email: 'sales.rep@apexadvisory.in',
        fullName: 'Meera Sales',
        roleTitle: 'Account Executive',
        department: 'Sales',
        teamRole: 'employee',
      });
    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.inviteToken).toMatch(/^[a-f0-9]{64}$/);

    // Employee accepts invite
    const acceptRes = await request(app).post('/api/ai-ceo/team/accept').send({
      token: inviteRes.body.inviteToken,
      password: 'EmployeePass#2026',
      fullName: 'Meera Sales',
    });
    expect(acceptRes.status).toBe(201);
    expect(acceptRes.body.productAccountType).toBe('ai_chiefs_only');

    // Employee logs in
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'sales.rep@apexadvisory.in',
      password: 'EmployeePass#2026',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user.productAccountType).toBe('ai_chiefs_only');
    const empToken = loginRes.body.token;

    // Employee cannot invite other members (owner/admin only)
    const empInviteRes = await request(app)
      .post('/api/ai-ceo/team/invite')
      .set('Authorization', `Bearer ${empToken}`)
      .send({ email: 'other@apexadvisory.in', fullName: 'Other' });
    expect(empInviteRes.status).toBe(403);

    // Employee cannot access HireSmart agency endpoints
    const hsRes = await request(app)
      .get('/api/agency/dashboard-stats')
      .set('Authorization', `Bearer ${empToken}`);
    expect(hsRes.status).toBe(403);
    expect(hsRes.body.code).toBe('PRODUCT_ACCESS_RESTRICTED');

    // Password reset via OTP works for standalone employee
    const forgotRes = await request(app).post('/api/auth/forgot-password').send({
      email: 'sales.rep@apexadvisory.in',
    });
    expect(forgotRes.status).toBe(200);
    expect(lastOtp).toMatch(/^\d{6}$/);

    const verifyRes = await request(app).post('/api/auth/verify-reset-otp').send({
      email: 'sales.rep@apexadvisory.in',
      otpCode: lastOtp,
    });
    expect(verifyRes.status).toBe(200);

    const resetRes = await request(app).post('/api/auth/reset-password').send({
      email: 'sales.rep@apexadvisory.in',
      newPassword: 'UpdatedEmpPass#2026',
      confirmPassword: 'UpdatedEmpPass#2026',
      resetAuthToken: verifyRes.body.resetAuthToken,
    });
    expect(resetRes.status).toBe(200);
  }, 20000);

  it('omits empty notes in Razorpay createRefund and surfaces detailed provider error metadata on 400', async () => {
    const prevId = process.env.RAZORPAY_KEY_ID;
    const prevSecret = process.env.RAZORPAY_KEY_SECRET;
    process.env.RAZORPAY_KEY_ID = 'rzp_test_sandbox123';
    process.env.RAZORPAY_KEY_SECRET = 'sandbox_secret_123';

    let capturedBody: any = null;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({
        error: {
          code: 'BAD_REQUEST_ERROR',
          description: 'invalid request sent',
          reason: 'payment_not_captured',
          field: 'payment_id',
        },
      }),
    } as any);

    await expect(
      RazorpayService.createRefund({
        paymentId: 'pay_test123',
        amountPaise: 23482,
        notes: {},
      }),
    ).rejects.toThrow('[BAD_REQUEST_ERROR] invalid request sent (field: payment_id) (reason: payment_not_captured)');

    capturedBody = JSON.parse(String((fetchSpy.mock.calls[0]?.[1] as any)?.body || '{}'));
    expect(capturedBody.amount).toBe(23482);
    expect(capturedBody.speed).toBe('normal');
    expect(capturedBody.notes).toBeUndefined();

    process.env.RAZORPAY_KEY_ID = prevId;
    process.env.RAZORPAY_KEY_SECRET = prevSecret;
  });

  it('handles 100 concurrent virtual-user public catalog and health requests with zero errors', async () => {
    const paths = [
      '/api/health',
      '/api/cybershield/public/catalog',
      '/api/ai-ceo/public-catalog',
      '/api/packages/public',
    ];
    const start = Date.now();
    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, i) => request(app).get(paths[i % paths.length])),
    );
    const elapsedMs = Date.now() - start;
    const failures = responses.filter((r) => r.status >= 400);
    expect(failures).toHaveLength(0);
    expect(elapsedMs).toBeLessThan(15_000);
  });
});
