import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import cyberCustomerRoutes from '../routes/cyberCustomer.routes.js';
import { CyberCustomerAccount } from '../services/cyberCustomer.js';

let mongod: MongoMemoryServer;
let app: express.Express;

describe('Cyber THaD Automated Device Telemetry, Correlation & AI CSO', () => {
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = express();
    app.use(express.json());
    app.use('/api/cybershield', cyberCustomerRoutes);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  it('authenticates device credential, deduplicates events, correlates remote access + UPI risk into CRITICAL, and resolves incidents', async () => {
    const reg = await request(app).post('/api/cybershield/customer/register').send({
      email: 'cso.auto@example.com',
      fullName: 'Automated CSO QA',
      accountType: 'shop_owner',
      password: 'StrongPassword#2026',
    });
    expect(reg.status).toBe(201);
    const token = reg.body.token as string;
    const customerId = reg.body.customerId as string;

    await CyberCustomerAccount.updateOne(
      { _id: customerId },
      {
        $set: {
          subscriptionStatus: 'active',
          planCode: 'shop_msme_annual',
          deviceLimit: 5,
          memberLimit: 5,
          annualExpiresAt: new Date(Date.now() + 365 * 86400000),
        },
      },
    );

    const pairCreate = await request(app)
      .post('/api/cybershield/customer/devices')
      .set('Authorization', `Bearer ${token}`)
      .send({ label: 'Shop Counter Windows PC', kind: 'computer' });
    expect(pairCreate.status).toBe(201);

    const activate = await request(app)
      .post('/api/cybershield/customer/device-activation')
      .send({
        pairingCode: pairCreate.body.pairingCode,
        platform: 'windows',
        consent: true,
      });
    expect(activate.status).toBe(201);
    const { deviceId, deviceCredential } = activate.body;

    // 1. First remote access event
    const ev1 = await request(app)
      .post(`/api/cybershield/customer/devices/${deviceId}/events`)
      .set('Authorization', `Bearer ${deviceCredential}`)
      .send({
        eventType: 'remote_access_detected',
        severity: 'medium',
        detectionSource: 'OS_TELEMETRY',
        title: 'Remote access tool active: anydesk',
        processName: 'anydesk',
      });
    expect(ev1.status).toBe(201);
    expect(ev1.body.deduplicated).toBe(false);

    // 2. Duplicate identical event within 15 min -> deduplicated
    const evDup = await request(app)
      .post(`/api/cybershield/customer/devices/${deviceId}/events`)
      .set('Authorization', `Bearer ${deviceCredential}`)
      .send({
        eventType: 'remote_access_detected',
        severity: 'medium',
        detectionSource: 'OS_TELEMETRY',
        title: 'Remote access tool active: anydesk',
        processName: 'anydesk',
      });
    expect(evDup.status).toBe(200);
    expect(evDup.body.deduplicated).toBe(true);
    expect(evDup.body.event.occurrences).toBe(2);

    // 3. Co-occurring UPI risk event -> correlated into CRITICAL incident
    const evUpi = await request(app)
      .post(`/api/cybershield/customer/devices/${deviceId}/events`)
      .set('Authorization', `Bearer ${deviceCredential}`)
      .send({
        eventType: 'upi_risk_warned',
        severity: 'high',
        detectionSource: 'CYBER_THAD_HEURISTIC',
        title: 'Suspicious UPI refund intent scanned',
      });
    expect(evUpi.status).toBe(201);
    expect(evUpi.body.event.severity).toBe('critical');
    expect(evUpi.body.event.correlatedIncident).toBe('remote_access_financial_fraud_risk');

    // 4. AI CSO digest reports open incidents
    const cso1 = await request(app)
      .get('/api/cybershield/customer/cso-summary')
      .set('Authorization', `Bearer ${token}`);
    expect(cso1.status).toBe(200);
    expect(cso1.body.cso.openIncidentCount).toBe(2);
    expect(cso1.body.cso.criticalCount).toBe(1);

    // 5. Resolve critical incident
    const resEv = await request(app)
      .post(`/api/cybershield/customer/incidents/${evUpi.body.event._id}/resolve`)
      .set('Authorization', `Bearer ${token}`)
      .send({ falsePositive: false });
    expect(resEv.status).toBe(200);
    expect(resEv.body.incident.resolved).toBe(true);
  });
});
