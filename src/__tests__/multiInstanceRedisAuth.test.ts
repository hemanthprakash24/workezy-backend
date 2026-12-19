import { isolatedDatabase } from './isolatedDatabase.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import app from '../index.js';
import { User } from '../models/User.js';
import { UpstashRedisService } from '../services/upstashRedisService.js';
import { ROLES } from '../config/constants.js';

describe('Phase F — Multi-Instance Redis & Auth Consistency Suite', () => {
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(isolatedDatabase('workessy_multi_inst_test'));
    }
  });

  afterAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase().catch(() => {});
      await mongoose.disconnect();
    }
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('enforces cross-instance JWT revocation via shared Redis when Instance B has no local memory entry', async () => {
    const sharedRedisStore = new Map<string, unknown>();

    vi.spyOn(UpstashRedisService, 'set').mockImplementation(async (key, value) => {
      sharedRedisStore.set(key, value);
      return true;
    });
    vi.spyOn(UpstashRedisService, 'checkRevokedKeyStrict').mockImplementation(async (key) => {
      return sharedRedisStore.get(key) === 1 ? 'revoked' : 'active';
    });

    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'production';
    process.env.JWT_SECRET = 'multi-instance-prod-secret-at-least-32-chars';

    const passwordHash = await bcrypt.hash('MultiInstPass1!', 10);
    const user = await User.create({
      email: `multi-inst-${Date.now()}@test.workezzy.com`,
      fullName: 'Multi Instance User',
      passwordHash,
      role: ROLES.CANDIDATE,
      isVerified: true,
    });

    // Instance A logs in
    const loginRes = await request(app).post('/api/auth/login').send({
      email: user.email,
      password: 'MultiInstPass1!',
    });
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.token;

    // Instance A logs out (stores jti in shared Redis; in prod, local memory is bypassed)
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${token}`);
    expect(logoutRes.status).toBe(200);
    expect(sharedRedisStore.size).toBe(1);

    // Instance B validates the same token against shared Redis -> 401 Unauthorized
    const instanceBCheck = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(instanceBCheck.status).toBe(401);
  });

  it('enforces cross-instance account login throttling via shared MongoDB + Redis counters', async () => {
    const sharedCounters = new Map<string, number>();

    vi.spyOn(UpstashRedisService, 'incr').mockImplementation(async (key) => {
      const next = (sharedCounters.get(key) || 0) + 1;
      sharedCounters.set(key, next);
      return next;
    });
    vi.spyOn(UpstashRedisService, 'set').mockImplementation(async (key, val) => {
      sharedCounters.set(key, Number(val));
      return true;
    });
    vi.spyOn(UpstashRedisService, 'get').mockImplementation(async (key) => {
      return (sharedCounters.get(key) ?? null) as any;
    });

    const passwordHash = await bcrypt.hash('ValidSecret123!', 10);
    const user = await User.create({
      email: `multi-throttle-${Date.now()}@test.workezzy.com`,
      fullName: 'Throttle Multi User',
      passwordHash,
      role: ROLES.CANDIDATE,
      isVerified: true,
    });

    // 4 failed attempts across instances
    for (let i = 0; i < 4; i++) {
      const res = await request(app).post('/api/auth/login').send({
        email: user.email,
        password: 'WrongPassword!',
      });
      expect(res.status).toBe(401);
    }

    // 5th attempt triggers shared 429 cooldown
    const fifth = await request(app).post('/api/auth/login').send({
      email: user.email,
      password: 'WrongPassword!',
    });
    expect(fifth.status).toBe(429);
  });
});
