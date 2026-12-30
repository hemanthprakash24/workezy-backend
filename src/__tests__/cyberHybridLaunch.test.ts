import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import jwt from 'jsonwebtoken';
import cyberShieldRoutes from '../routes/cyberShield.routes.js';
import { CyberCustomerAccount } from '../services/cyberCustomer.js';
import { CyberSecurityEvent } from '../services/cyberTelemetryAndCso.js';
import { User } from '../models/User.js';
import { getJwtSecret } from '../config/secrets.js';
import {
  CyberCustomerNotification,
  CyberHybridProtectionState,
  CyberReleaseConfig,
  computeNextScheduledAt,
  executeDailyAssessmentForCustomer,
  generateCustomerDailyReport,
  getCustomerRepairCentre,
  getLocalDateTimeParts,
  recordCustomerDefenderConfirmation,
  resolveCustomerRepairIssue,
  runHybridCronTick,
  syncCustomerHybridProtection,
} from '../services/cyberHybridLaunch.js';

let mongod: MongoMemoryServer;
let app: express.Express;

function signSuperAdminJwt(userId: string) {
  return jwt.sign(
    { userId, role: 'super_admin', email: 'superadmin@workezy.test', tokenVersion: 0 },
    getJwtSecret(),
    { expiresIn: '1h' },
  );
}

describe('Cyber THaD Workstream 1: Hybrid Protection, Smart Daily 8 PM Scheduler & Update Centre', () => {
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = express();
    app.use(express.json());
    app.use('/api/cybershield', cyberShieldRoutes);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      CyberCustomerAccount.deleteMany({}),
      CyberHybridProtectionState.deleteMany({}),
      CyberCustomerNotification.deleteMany({}),
      CyberReleaseConfig.deleteMany({}),
      CyberSecurityEvent.deleteMany({}),
      User.deleteMany({}),
    ]);
  });

  it('computes timezone-aware 8:00 PM schedules accurately with Intl.DateTimeFormat', () => {
    // 2026-12-30T10:00:00Z is 15:30 IST in Asia/Kolkata -> next 20:00 IST is 2026-12-30T14:30:00Z
    const before8pmIst = new Date('2026-12-30T10:00:00.000Z');
    const nextIst = computeNextScheduledAt('Asia/Kolkata', '20:00', before8pmIst);
    expect(nextIst.toISOString()).toBe('2026-12-30T14:30:00.000Z');
    const localIst = getLocalDateTimeParts(nextIst, 'Asia/Kolkata');
    expect(localIst.localDate).toBe('2026-12-30');
    expect(localIst.localTime).toBe('20:00');

    // 2026-12-30T15:00:00Z is 20:30 IST -> rolls over to 2026-12-31T14:30:00Z
    const after8pmIst = new Date('2026-12-30T15:00:00.000Z');
    const nextDayIst = computeNextScheduledAt('Asia/Kolkata', '20:00', after8pmIst);
    expect(nextDayIst.toISOString()).toBe('2026-12-31T14:30:00.000Z');

    // America/New_York in winter (EST = UTC-5): 20:00 EST on 2026-12-30 is 2026-12-31T01:00:00Z
    const before8pmNy = new Date('2026-12-30T20:00:00.000Z'); // 15:00 EST
    const nextNy = computeNextScheduledAt('America/New_York', '20:00', before8pmNy);
    expect(nextNy.toISOString()).toBe('2026-12-31T01:00:00.000Z');
  });

  it('prevents duplicate runs via idempotencyKey and caps runHistory at 14 entries', async () => {
    const reg = await request(app).post('/api/cybershield/customer/register').send({
      email: 'hybrid.idemp@example.com',
      fullName: 'Idempotency User',
      accountType: 'individual',
      password: 'StrongPassword#2026',
    });
    expect(reg.status).toBe(201);
    const customerId = reg.body.customerId as string;

    await CyberCustomerAccount.updateOne(
      { _id: customerId },
      {
        $set: {
          subscriptionStatus: 'active',
          planCode: 'personal_annual',
          deviceLimit: 2,
          annualExpiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
    );

    const now = new Date('2026-12-30T15:00:00.000Z'); // 20:30 IST
    const first = await executeDailyAssessmentForCustomer(customerId, 'scheduled', now);
    expect(first.executed).toBe(true);
    expect(first.deduplicated).toBe(false);
    expect(first.idempotencyKey).toBe(`${customerId}:2026-12-30`);

    const second = await executeDailyAssessmentForCustomer(customerId, 'manual_sync', now);
    expect(second.executed).toBe(false);
    expect(second.deduplicated).toBe(true);

    // Run 16 distinct days and verify runHistory stays capped at 14
    for (let day = 1; day <= 16; day += 1) {
      const d = new Date(Date.UTC(2027, 0, day, 15, 0, 0));
      await executeDailyAssessmentForCustomer(customerId, 'scheduled', d);
    }
    const state = await CyberHybridProtectionState.findOne({ customerId }).lean();
    expect(state?.runHistory.length).toBe(14);
  });

  it('executes missed-scan recovery on sync when past 8:00 PM and marks pending when disabled', async () => {
    const reg = await request(app).post('/api/cybershield/customer/register').send({
      email: 'hybrid.recovery@example.com',
      fullName: 'Recovery User',
      accountType: 'individual',
      password: 'StrongPassword#2026',
    });
    const customerId = reg.body.customerId as string;
    const token = reg.body.token as string;

    await CyberCustomerAccount.updateOne(
      { _id: customerId },
      {
        $set: {
          subscriptionStatus: 'active',
          planCode: 'personal_annual',
          deviceLimit: 2,
          annualExpiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
    );

    // 21:00 IST on 2026-12-30 (past 20:00 default) with missedScanRecovery = true
    const past8pm = new Date('2026-12-30T15:30:00.000Z');
    const syncRes = await syncCustomerHybridProtection(customerId, past8pm);
    expect(syncRes.recoveryExecuted).toBe(true);
    expect(syncRes.pendingMissedRun).toBe(false);
    expect(syncRes.state.lastRunDateLocal).toBe('2026-12-30');

    const notifications = await CyberCustomerNotification.find({ customerId }).lean();
    expect(notifications.length).toBe(1);
    expect(notifications[0].type).toBe('missed_scan_recovery');

    // Now test missedScanRecovery = false on next day
    const putCfg = await request(app)
      .put('/api/cybershield/customer/hybrid/config')
      .set('Authorization', `Bearer ${token}`)
      .send({ missedScanRecovery: false });
    expect(putCfg.status).toBe(200);

    const nextDayPast8pm = new Date('2026-12-31T15:30:00.000Z');
    const syncDisabled = await syncCustomerHybridProtection(customerId, nextDayPast8pm);
    expect(syncDisabled.recoveryExecuted).toBe(false);
    expect(syncDisabled.pendingMissedRun).toBe(true);
  });

  it('records Windows Defender confirmation with independentlyVerified=false and never returns "No threats found"', async () => {
    const reg = await request(app).post('/api/cybershield/customer/register').send({
      email: 'hybrid.defender@example.com',
      fullName: 'Defender User',
      accountType: 'individual',
      password: 'StrongPassword#2026',
    });
    const customerId = reg.body.customerId as string;

    await CyberCustomerAccount.updateOne(
      { _id: customerId },
      {
        $set: {
          subscriptionStatus: 'active',
          planCode: 'personal_annual',
          deviceLimit: 2,
          annualExpiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
    );

    const confirmation = await recordCustomerDefenderConfirmation(customerId, {
      status: 'completed',
      notes: 'Quick scan completed at 8:05 PM',
    });
    expect(confirmation.customerScanStatus).toBe('completed');
    expect(confirmation.independentlyVerified).toBe(false);
    expect(confirmation.customerConfirmedAt).toBeTruthy();

    const report = await generateCustomerDailyReport(customerId);
    expect(report.independentlyVerified).toBe(false);
    expect(report.defenderStatus).toBe('Scan result not verified');
    expect(report.statusLabel).toBe('Scan result not verified');
    expect(JSON.stringify(report).toLowerCase()).not.toContain('no threats found');
  });

  it('classifies Smart Security Repair Centre items and enforces resolution rules', async () => {
    const reg = await request(app).post('/api/cybershield/customer/register').send({
      email: 'hybrid.repair@example.com',
      fullName: 'Repair User',
      accountType: 'individual',
      password: 'StrongPassword#2026',
    });
    const customerId = reg.body.customerId as string;

    await CyberCustomerAccount.updateOne(
      { _id: customerId },
      {
        $set: {
          subscriptionStatus: 'active',
          planCode: 'personal_annual',
          deviceLimit: 2,
          annualExpiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
    );

    const blockedEv = await CyberSecurityEvent.create({
      customerId,
      deviceId: 'dev-1',
      eventType: 'phishing_domain_blocked',
      severity: 'high',
      detectionSource: 'CYBER_THAD_HEURISTIC',
      title: 'Blocked phishing domain fake-bank.test',
      summaryHash: 'hash-1',
      resolved: false,
    });
    const defenderEv = await CyberSecurityEvent.create({
      customerId,
      deviceId: 'dev-1',
      eventType: 'malware_defender_assisted',
      severity: 'high',
      detectionSource: 'WINDOWS_DEFENDER_ASSISTED',
      title: 'Defender quarantined suspicious binary',
      summaryHash: 'hash-2',
      resolved: false,
    });
    const actionEv = await CyberSecurityEvent.create({
      customerId,
      deviceId: 'dev-1',
      eventType: 'remote_access_detected',
      severity: 'critical',
      detectionSource: 'OS_TELEMETRY',
      title: 'Remote access tool active',
      summaryHash: 'hash-3',
      resolved: false,
    });

    const centre = await getCustomerRepairCentre(customerId);
    const byId = new Map(centre.issues.map((i) => [i.id, i]));

    expect(byId.get(String(blockedEv._id))?.classification).toBe('automatically_blocked_by_browser_guard');
    expect(byId.get(String(defenderEv._id))?.classification).toBe('remediated_by_defender');
    expect(byId.get(String(actionEv._id))?.classification).toBe('customer_action_required');
    expect(byId.get('platform:native_agent')?.classification).toBe('native_agent_required');
    expect(byId.get('platform:external_upi_trace')?.classification).toBe('external_integration_required');

    // Resolvable items succeed
    const res1 = await resolveCustomerRepairIssue(customerId, String(actionEv._id));
    expect(res1.resolved).toBe(true);
    const res2 = await resolveCustomerRepairIssue(customerId, String(defenderEv._id));
    expect(res2.resolved).toBe(true);
    const res3 = await resolveCustomerRepairIssue(customerId, String(blockedEv._id));
    expect(res3.resolved).toBe(true);

    // Non-resolvable platform items are rejected
    await expect(resolveCustomerRepairIssue(customerId, 'platform:native_agent')).rejects.toThrow();
    await expect(resolveCustomerRepairIssue(customerId, 'platform:external_upi_trace')).rejects.toThrow();
  });

  it('supports Super Admin Update Centre, deduplicated free upgrade notifications, push subscriptions, and cron-tick auth', async () => {
    const adminUser = await User.create({
      email: 'superadmin@workezy.test',
      password: 'HashedPassword#2026',
      fullName: 'Super Admin',
      role: 'super_admin',
      status: 'active',
      tokenVersion: 0,
    });
    const adminToken = signSuperAdminJwt(String(adminUser._id));

    const reg = await request(app).post('/api/cybershield/customer/register').send({
      email: 'hybrid.subscriber@example.com',
      fullName: 'Active Subscriber',
      accountType: 'individual',
      password: 'StrongPassword#2026',
    });
    const customerId = reg.body.customerId as string;
    const customerToken = reg.body.token as string;

    await CyberCustomerAccount.updateOne(
      { _id: customerId },
      {
        $set: {
          subscriptionStatus: 'active',
          planCode: 'personal_annual',
          deviceLimit: 2,
          annualExpiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
    );

    // Super Admin updates release config
    const updateRelease = await request(app)
      .put('/api/cybershield/admin/release-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        nativeWindowsApproved: true,
        browserChromeApproved: true,
        windowsDownloadUrl: 'https://downloads.workezy.test/cybershield-win.exe',
        chromeStoreUrl: 'https://chromewebstore.google.com/detail/cybershield',
        releaseNotes: 'Windows Native v1.0 and Chrome Guard approved.',
      });
    expect(updateRelease.status).toBe(200);
    expect(updateRelease.body.release.nativeWindowsApproved).toBe(true);

    // Public release status reflects update
    const pubRelease = await request(app).get('/api/cybershield/public/release-status');
    expect(pubRelease.status).toBe(200);
    expect(pubRelease.body.release.browserChromeApproved).toBe(true);

    // Notify active subscribers of native upgrade (deduplicated, no charge)
    const notify1 = await request(app)
      .post('/api/cybershield/admin/release-config/notify-upgrade')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(notify1.status).toBe(200);
    expect(notify1.body.notifiedCount).toBe(1);
    expect(notify1.body.noAdditionalCharge).toBe(true);

    const notify2 = await request(app)
      .post('/api/cybershield/admin/release-config/notify-upgrade')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(notify2.status).toBe(200);
    expect(notify2.body.notifiedCount).toBe(0);

    // Customer push subscription & notifications feed
    const pushRes = await request(app)
      .post('/api/cybershield/customer/hybrid/push-subscriptions')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        endpoint: 'https://push.example.com/sub/abc123',
        keys: { p256dh: 'key1', auth: 'auth1' },
        deviceLabel: 'Work Laptop Chrome',
      });
    expect(pushRes.status).toBe(201);
    expect(pushRes.body.pushSubscriptions.length).toBe(1);

    const notifRes = await request(app)
      .get('/api/cybershield/customer/hybrid/notifications')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.notifications.length).toBe(1);
    expect(notifRes.body.notifications[0].type).toBe('native_upgrade');

    // Cron tick auth check
    process.env.HYBRID_CRON_SECRET = 'test-cron-secret-2026';
    const unauthCron = await request(app).post('/api/cybershield/hybrid/cron-tick');
    expect(unauthCron.status).toBe(401);

    const secretCron = await request(app)
      .post('/api/cybershield/hybrid/cron-tick')
      .set('X-Cron-Secret', 'test-cron-secret-2026');
    expect(secretCron.status).toBe(200);
    expect(secretCron.body.success).toBe(true);

    const adminCron = await request(app)
      .post('/api/cybershield/hybrid/cron-tick')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminCron.status).toBe(200);
    expect(adminCron.body.success).toBe(true);

    // Direct runHybridCronTick sanity check
    const tickSummary = await runHybridCronTick(new Date());
    expect(tickSummary.errorsCount).toBe(0);
  });
});
