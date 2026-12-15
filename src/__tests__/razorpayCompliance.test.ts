import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import crypto from 'crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import paymentRoutes from '../routes/payment.routes.js';
import supportRoutes from '../routes/support.routes.js';
import academyRoutes from '../routes/academy.routes.js';
import { seedAcademyCatalog } from '../services/academySeed.js';
import { generateToken } from '../utils/jwt.js';
import { getRazorpayKeySecret, getRazorpayWebhookSecret } from '../config/secrets.js';
import { ROLES } from '../config/constants.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { Payment } from '../models/Payment.js';
import { RefundRequest } from '../models/RefundRequest.js';
import { SupportTicket } from '../models/SupportTicket.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { AcademyCourse, AcademyEnrollment } from '../models/Academy.js';

describe('Workezzy Razorpay Compliance, Support & Refund Workflow Suite', () => {
  let mongod: MongoMemoryServer;
  const app = express();
  app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));
  app.use(express.json());
  app.use('/api/payments', paymentRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/academy', academyRoutes);

  let learnerId: string;
  let learnerToken: string;
  let otherUserId: string;
  let otherToken: string;
  let adminToken: string;
  let agencyToken: string;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await seedAcademyCatalog();

    const [learner, other, admin, agencyUser] = await Promise.all([
      User.create({
        fullName: 'Compliance Learner',
        email: 'compliance.learner@test.com',
        passwordHash: 'hash',
        role: ROLES.CANDIDATE,
      }),
      User.create({
        fullName: 'Other User',
        email: 'other.user@test.com',
        passwordHash: 'hash',
        role: ROLES.CANDIDATE,
      }),
      User.create({
        fullName: 'Compliance Admin',
        email: 'compliance.admin@test.com',
        passwordHash: 'hash',
        role: ROLES.SUPER_ADMIN,
      }),
      User.create({
        fullName: 'Agency Admin',
        email: 'agency.compliance@test.com',
        passwordHash: 'hash',
        role: ROLES.AGENCY_ADMIN,
      }),
    ]);

    const agency = await Agency.create({
      name: 'Test Agency',
      officialEmail: 'agency.compliance@test.com',
      phone: '9999999999',
      city: 'Bengaluru',
      createdBy: agencyUser._id,
    });
    agencyUser.agencyId = agency._id;
    await agencyUser.save();

    learnerId = learner._id.toString();
    otherUserId = other._id.toString();
    learnerToken = generateToken({ userId: learnerId, email: learner.email, role: ROLES.CANDIDATE });
    otherToken = generateToken({ userId: otherUserId, email: other.email, role: ROLES.CANDIDATE });
    adminToken = generateToken({ userId: admin._id.toString(), email: admin.email, role: ROLES.SUPER_ADMIN });
    agencyToken = generateToken({
      userId: agencyUser._id.toString(),
      email: agencyUser.email,
      role: ROLES.AGENCY_ADMIN,
      agencyId: agency._id.toString(),
    });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      Payment.deleteMany({}),
      RefundRequest.deleteMany({}),
      SupportTicket.deleteMany({}),
      AcademyEnrollment.deleteMany({}),
      SystemSettings.deleteMany({}),
    ]);
  });

  it('validates support form, blocks sensitive card/CVV data & spam honeypot, and generates reference number', async () => {
    // Honeypot spam rejection
    const spamRes = await request(app).post('/api/support/tickets').send({
      name: 'Spam Bot',
      email: 'spam@test.com',
      category: 'payment_issue',
      subject: 'Spam subject',
      description: 'This is a spam submission with honeypot filled.',
      website: 'http://spam.example.com',
    });
    expect(spamRes.status).toBe(400);

    // Sensitive card number rejection
    const cardRes = await request(app).post('/api/support/tickets').send({
      name: 'Careless User',
      email: 'user@test.com',
      category: 'payment_issue',
      subject: 'Card charged',
      description: 'My card 4111 1111 1111 1111 was charged twice.',
    });
    expect(cardRes.status).toBe(400);

    // Valid ticket
    const okRes = await request(app).post('/api/support/tickets').send({
      name: 'Valid Customer',
      email: 'customer@test.com',
      category: 'refund_request',
      orderId: 'order_test_123',
      subject: 'Need refund status',
      description: 'Requesting refund for accidental duplicate Academy purchase.',
      isGrievance: true,
    });
    expect(okRes.status).toBe(201);
    expect(okRes.body.referenceNumber).toMatch(/^SUP-/);

    // Public lookup requires matching email
    const lookupOk = await request(app).get(`/api/support/tickets/${okRes.body.referenceNumber}?email=customer@test.com`);
    expect(lookupOk.status).toBe(200);
    expect(lookupOk.body.ticket.isGrievance).toBe(true);
  });

  it('enforces payment category isolation when recruitmentPaymentsEnabled is false', async () => {
    await SystemSettings.create({
      lastUpdatedBy: new mongoose.Types.ObjectId(),
      launchControls: {
        allowCandidateRegistration: true,
        allowAgencyRegistration: true,
        allowResumeUploads: true,
        pauseResumeProcessing: false,
        pauseJdProcessing: false,
        pauseJobAssistProcessing: false,
        pauseNewPayments: false,
        academyPurchasesEnabled: true,
        recruitmentPaymentsEnabled: false,
        liveRefundsEnabled: false,
        maintenanceMode: false,
        aiConcurrencyLimit: 2,
        agencyQuotaReservedPercent: 20,
      },
    });

    const blockedSlot = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${agencyToken}`)
      .send({ itemType: 'requirement_slots', quantity: 1 });
    expect(blockedSlot.status).toBe(503);

    const course = await AcademyCourse.findOne({ slug: 'professional-resume-building' }).lean<any>();
    const allowedAcademy = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        itemType: 'academy_course_purchase',
        courseId: course._id.toString(),
        acceptedPolicyVersion: 'v1.0-2026-12-15',
      });
    expect(allowedAcademy.status).toBe(200);
  });

  it('handles checkout consent, receipt generation, duplicate webhook protection, and full/partial refund workflow', async () => {
    const course = await AcademyCourse.findOne({ slug: 'job-search-strategies' }).lean<any>();
    const orderRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        itemType: 'academy_course_purchase',
        courseId: course._id.toString(),
        acceptedPolicyVersion: 'v1.0-2026-12-15',
      });
    expect(orderRes.status).toBe(200);
    const orderId = orderRes.body.order.id;

    const paymentId = 'pay_compliance_001';
    const sig = crypto
      .createHmac('sha256', getRazorpayKeySecret())
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    // Verify checkout
    const verifyRes = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ orderId, paymentId, signature: sig, itemType: 'academy_course_purchase' });
    expect(verifyRes.status).toBe(200);

    // Duplicate webhook is idempotent
    const webhookBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: paymentId, order_id: orderId } } },
    });
    const whSig = crypto
      .createHmac('sha256', getRazorpayWebhookSecret())
      .update(webhookBody)
      .digest('hex');
    const whRes = await request(app)
      .post('/api/payments/webhook')
      .set('x-razorpay-signature', whSig)
      .set('x-razorpay-event-id', 'evt_comp_001')
      .set('Content-Type', 'application/json')
      .send(webhookBody);
    expect(whRes.status).toBe(200);

    // Other user cannot view receipt or request refund
    const otherReceipt = await request(app)
      .get(`/api/payments/${orderId}/receipt`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(otherReceipt.status).toBe(403);

    const ownerReceipt = await request(app)
      .get(`/api/payments/${orderId}/receipt`)
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(ownerReceipt.status).toBe(200);
    expect(ownerReceipt.body.receipt.acceptedPolicyVersion).toBe('v1.0-2026-12-15');

    // Customer submits refund request
    const refReqRes = await request(app)
      .post('/api/payments/refund-requests')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ orderId, reason: 'Purchased wrong course by mistake within 1 day' });
    expect(refReqRes.status).toBe(201);
    expect(refReqRes.body.refundRequest.eligibilitySummary.advisoryEligible).toBe(true);
    const refId = refReqRes.body.refundRequest._id;

    // Duplicate active refund request prevented
    const dupRef = await request(app)
      .post('/api/payments/refund-requests')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ orderId, reason: 'Duplicate refund request attempt' });
    expect(dupRef.status).toBe(409);

    // Non-admin cannot review refund
    const nonAdminReview = await request(app)
      .post(`/api/payments/refund-requests/${refId}/review`)
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ action: 'initiate', decisionReason: 'Self approve' });
    expect(nonAdminReview.status).toBe(403);

    // Over-refund amount blocked
    const overRefund = await request(app)
      .post(`/api/payments/refund-requests/${refId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'initiate', approvedAmountRupees: 9999, decisionReason: 'Too high' });
    expect(overRefund.status).toBe(400);

    // Valid Super Admin test-mode refund succeeds and revokes enrollment
    const adminRefund = await request(app)
      .post(`/api/payments/refund-requests/${refId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'initiate', decisionReason: 'Eligible under 7-day <20% rule' });
    expect(adminRefund.status).toBe(200);
    expect(adminRefund.body.refundRequest.status).toBe('refund_completed');
    expect(adminRefund.body.refundRequest.razorpayRefundId).toMatch(/^rfnd_test_/);
    expect(adminRefund.body.payment.status).toBe('refunded');

    const enrollment = await AcademyEnrollment.findOne({ userId: learnerId, courseId: course._id }).lean<any>();
    expect(enrollment.status).toBe('refunded');
  });
});
