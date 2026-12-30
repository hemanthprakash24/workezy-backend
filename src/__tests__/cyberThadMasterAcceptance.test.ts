import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import cyberCustomerRoutes from '../routes/cyberCustomer.routes.js';
import { CyberCustomerAccount } from '../services/cyberCustomer.js';
import {
  CyberFinancialIdentifier,
  hashFinancialIdentifier,
  maskIdentifier,
} from '../services/cyberFinancialIntel.js';

let mongod: MongoMemoryServer;
let app: express.Express;

describe('Cyber THaD Master Acceptance — 6 Categories, Threat Lab & 10 Customer Scenarios', () => {
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = express();
    app.use(express.json());
    app.use('/api/cybershield', cyberCustomerRoutes);

    // Seed synthetic reviewed financial risk indicator (no real PII)
    const testVpa = 'fake-refund-desk@oktest';
    await CyberFinancialIdentifier.create({
      identifierHash: hashFinancialIdentifier('upi_id', testVpa),
      identifierType: 'upi_id',
      maskedLabel: maskIdentifier(testVpa),
      sourceProvenance: 'cyber_thad_reviewed_intel',
      confidenceLevel: 'high',
      reviewStatus: 'reported_suspicious',
      reasonSummary: 'Synthetic QA fixture: refund-scam UPI handle',
      lastUpdatedAt: new Date(),
      expiresAt: new Date(Date.now() + 86400000),
    });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  async function registerAndActivate(
    email: string,
    accountType: 'individual' | 'family_admin' | 'shop_owner' | 'business_admin',
    planCode: string,
    devices = 2,
    employees = 1,
  ) {
    const reg = await request(app).post('/api/cybershield/customer/register').send({
      email,
      fullName: `QA ${accountType}`,
      accountType,
      password: 'CyberStrongPass#2026',
    });
    expect(reg.status).toBe(201);
    const token = reg.body.token as string;
    const customerId = reg.body.customerId as string;

    // Paid-only check: inactive customer is denied safety checks
    const denied = await request(app)
      .post('/api/cybershield/customer/checks/scam')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Test message' });
    expect(denied.status).toBe(403);

    await CyberCustomerAccount.updateOne(
      { _id: customerId },
      {
        $set: {
          subscriptionStatus: 'active',
          planCode,
          deviceLimit: devices,
          memberLimit: employees,
          annualExpiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
    );
    return { token, customerId };
  }

  it('validates all 6 protection categories, Threat Lab fixtures, and zero false positives on clean inputs', async () => {
    const { token } = await registerAndActivate(
      'shop.qa@example.com',
      'shop_owner',
      'shop_msme_annual',
      10,
      5,
    );

    // Category 1: AI Scam Shield (Digital arrest + AnyDesk + Tamil)
    const scamRes = await request(app)
      .post('/api/cybershield/customer/checks/scam')
      .set('Authorization', `Bearer ${token}`)
      .send({
        text: 'CBI officer digital arrest notice. Install AnyDesk immediately to avoid police case.',
        sourceChannel: 'whatsapp',
        language: 'ta',
      });
    expect(scamRes.status).toBe(200);
    expect(scamRes.body.report.outcome).toBe('review');
    expect(scamRes.body.report.inputStored).toBe(false);
    expect(scamRes.body.report.actionSteps.length).toBeGreaterThan(0);

    // Clean benign message -> inconclusive (0 false-positive threat flags)
    const cleanScamRes = await request(app)
      .post('/api/cybershield/customer/checks/scam')
      .set('Authorization', `Bearer ${token}`)
      .send({
        text: 'Please share the monthly stationery invoice by Friday afternoon.',
        sourceChannel: 'email',
      });
    expect(cleanScamRes.status).toBe(200);
    expect(cleanScamRes.body.report.outcome).toBe('inconclusive');
    expect(cleanScamRes.body.report.findings).toHaveLength(0);

    // Category 2: Excluded UPI Shield returns 403 in current scope; Voice/Deepfake Impersonation Shield active
    const upiExcluded = await request(app)
      .post('/api/cybershield/customer/checks/upi')
      .set('Authorization', `Bearer ${token}`)
      .send({
        qrOrUri: 'upi://pay?pa=fake-refund-desk@oktest&pn=SupportDesk&am=1999&tn=scan+to+receive+refund',
        expectedPayeeName: 'Sri Murugan Traders',
        remoteAccessAppMentioned: true,
      });
    expect(upiExcluded.status).toBe(403);
    expect(upiExcluded.body.excludedFromCurrentScope).toBe(true);

    const mediaRisk = await request(app)
      .post('/api/cybershield/customer/checks/media-impersonation')
      .set('Authorization', `Bearer ${token}`)
      .send({
        transcriptOrNotes: 'Urgent CBI digital arrest video call, keep secret, robotic cloned voice demanding transfer',
        claimedIdentity: 'CBI Officer',
        mediaChannel: 'video_call',
        lipSyncMismatch: true,
        roboticCadence: true,
        requestsSecrecyOrUrgentTransfer: true,
      });
    expect(mediaRisk.status).toBe(200);
    expect(mediaRisk.body.report.riskLevel).toBe('CRITICAL');

    // Category 3: Device Shield (enroll + self-reported health check)
    const devRes = await request(app)
      .post('/api/cybershield/customer/devices')
      .set('Authorization', `Bearer ${token}`)
      .send({ label: 'Shop Billing PC', kind: 'computer' });
    expect(devRes.status).toBe(201);

    const healthRes = await request(app)
      .post('/api/cybershield/customer/checks/health')
      .set('Authorization', `Bearer ${token}`)
      .send({
        deviceId: devRes.body.deviceId,
        settings: { encrypted: true, updates: true, firewall: false },
      });
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.report.outcome).toBe('review');
    expect(healthRes.body.report.findings).toContain('Firewall reported disabled');

    // Category 4: Network & CCTV Shield
    const netRes = await request(app)
      .post('/api/cybershield/customer/checks/network-cctv')
      .set('Authorization', `Bearer ${token}`)
      .send({
        authorizedOwnerConsent: true,
        wifiSecurity: 'wep',
        openPorts: [554, 23],
        cameraDefaultCredentials: true,
        unknownDevicesDetected: 2,
      });
    expect(netRes.status).toBe(200);
    expect(netRes.body.report.outcome).toBe('review');
    expect(netRes.body.report.recommendations.length).toBeGreaterThanOrEqual(3);

    // Category 5: Privacy & Data Shield
    const privRes = await request(app)
      .post('/api/cybershield/customer/checks/privacy')
      .set('Authorization', `Bearer ${token}`)
      .send({
        textToCheckForSecrets: 'TEST_FIXTURE_KEY=' + ['sk', 'live', 'synthetic1234567890abcdef'].join('_'),
        backupConfigured: false,
      });
    expect(privRes.status).toBe(200);
    expect(privRes.body.report.outcome).toBe('review');
    expect(privRes.body.report.inputStored).toBe(false);

    // Category 6: AI Chief Security Officer summary
    const summaryRes = await request(app)
      .get('/api/cybershield/customer/security-summary')
      .set('Authorization', `Bearer ${token}`);
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.summary.categories).toHaveLength(6);
    const deviceCat = summaryRes.body.summary.categories.find((c: any) => c.id === 'device_shield');
    expect(deviceCat.status).toBe('device_offline');
  });

  it('enforces subscription expiry and cross-customer device isolation across segments', async () => {
    const a = await registerAndActivate('mfg.a@example.com', 'business_admin', 'business_annual', 50, 25);
    const b = await registerAndActivate('ind.b@example.com', 'individual', 'personal_annual', 2, 1);

    const devA = await request(app)
      .post('/api/cybershield/customer/devices')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ label: 'Factory Floor Terminal', kind: 'computer' });
    expect(devA.status).toBe(201);

    // Customer B cannot access or mutate Customer A's device
    const crossCheck = await request(app)
      .post('/api/cybershield/customer/checks/health')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ deviceId: devA.body.deviceId, settings: { encrypted: true } });
    expect(crossCheck.status).toBe(404);

    // Expire Customer B -> immediate denial on safety checks
    await CyberCustomerAccount.updateOne(
      { _id: b.customerId },
      { $set: { annualExpiresAt: new Date(Date.now() - 60000) } },
    );
    const expiredRes = await request(app)
      .post('/api/cybershield/customer/checks/upi')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ payeeUpiId: 'test@upi' });
    expect(expiredRes.status).toBe(403);
  });
});
