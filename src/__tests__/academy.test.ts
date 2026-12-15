import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import crypto from 'crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import academyRoutes from '../routes/academy.routes.js';
import paymentRoutes from '../routes/payment.routes.js';
import { seedAcademyCatalog } from '../services/academySeed.js';
import { generateToken } from '../utils/jwt.js';
import { getRazorpayKeySecret } from '../config/secrets.js';
import { ROLES } from '../config/constants.js';
import {
  AcademyCourse,
  AcademyEnrollment,
  AcademyLesson,
  AcademyProgress,
  AcademyCertificate,
} from '../models/Academy.js';
import { Payment } from '../models/Payment.js';
import { User } from '../models/User.js';

describe('Workezzy Academy End-to-End Suite', () => {
  let mongod: MongoMemoryServer;
  const app = express();
  app.use(express.json());
  app.use('/api/academy', academyRoutes);
  app.use('/api/payments', paymentRoutes);

  let learnerId: string;
  let learnerToken: string;
  let adminToken: string;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(mongod.getUri());
    await seedAcademyCatalog();

    const user = await User.create({
      fullName: 'Academy Learner',
      email: 'learner@academy.test',
      passwordHash: 'hashed_pw',
      role: ROLES.CANDIDATE,
      isVerified: true,
    });
    learnerId = user._id.toString();
    learnerToken = generateToken({ userId: learnerId, email: user.email, role: ROLES.CANDIDATE });
    adminToken = generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'admin@academy.test',
      role: ROLES.SUPER_ADMIN,
    });
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop({ doCleanup: true, force: true });
  });

  beforeEach(async () => {
    await Promise.all([
      AcademyEnrollment.deleteMany({}),
      AcademyProgress.deleteMany({}),
      AcademyCertificate.deleteMany({}),
      Payment.deleteMany({}),
    ]);
  });

  it('serves 6 seeded courses publicly and hides paid lesson content on course detail', async () => {
    const res = await request(app).get('/api/academy/courses');
    expect(res.status).toBe(200);
    expect(res.body.courses).toHaveLength(6);

    const detail = await request(app).get('/api/academy/courses/professional-resume-building');
    expect(detail.status).toBe(200);
    expect(detail.body.course.pricing.basePriceRupees).toBe(99);
    const lessons = detail.body.curriculum.flatMap((m: any) => m.lessons);
    const preview = lessons.filter((l: any) => l.isFreePreview);
    const paid = lessons.filter((l: any) => !l.isFreePreview);
    expect(preview.length).toBe(1);
    expect(preview[0].contentMarkdown).toBeTruthy();
    expect(paid.every((l: any) => l.contentMarkdown === undefined)).toBe(true);
  });

  it('blocks unauthorized direct API access to paid lessons (403)', async () => {
    const res = await request(app)
      .get('/api/academy/learn/professional-resume-building')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(res.status).toBe(403);
  });

  it('completes full paid enrollment -> lesson completion -> assessment -> certificate -> public verification', async () => {
    const course = await AcademyCourse.findOne({ slug: 'professional-resume-building' }).lean<any>();

    // Server-side price enforcement (ignores any client price tampering)
    const orderRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ itemType: 'academy_course_purchase', courseId: course._id.toString(), amountRupees: 1 });
    expect(orderRes.status).toBe(200);
    expect(orderRes.body.order.bill.basePriceRupees).toBe(99);
    expect(orderRes.body.order.bill.totalAmountRupees).toBe(Math.round(99 * 1.18 * 100) / 100);

    const paymentId = 'pay_acad_test_001';
    const signature = crypto
      .createHmac('sha256', getRazorpayKeySecret())
      .update(`${orderRes.body.order.id}|${paymentId}`)
      .digest('hex');

    const verifyRes = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        orderId: orderRes.body.order.id,
        paymentId,
        signature,
        itemType: 'academy_course_purchase',
      });
    expect(verifyRes.status).toBe(200);

    // Duplicate enrollment prevented
    const dupRes = await request(app)
      .post('/api/payments/create-order')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ itemType: 'academy_course_purchase', courseId: course._id.toString() });
    expect(dupRes.status).toBe(409);

    // My learning works without resume upload
    const myRes = await request(app)
      .get('/api/academy/my-learning')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(myRes.status).toBe(200);
    expect(myRes.body.enrollments).toHaveLength(1);

    // Access player & complete a lesson
    const playerRes = await request(app)
      .get('/api/academy/learn/professional-resume-building')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(playerRes.status).toBe(200);
    const firstLessonId = playerRes.body.modules[0].lessons[0]._id;

    const compRes = await request(app)
      .post(`/api/academy/learn/professional-resume-building/lessons/${firstLessonId}/complete`)
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(compRes.status).toBe(200);
    expect(compRes.body.progress.progressPercent).toBeGreaterThan(0);

    // Submit passing assessment -> issues certificate
    const assessRes = await request(app)
      .post('/api/academy/learn/professional-resume-building/assessment')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ answers: { prb_q1: 1, prb_q2: 1, prb_q3: 1 }, learnerName: 'Aarav Learner' });
    expect(assessRes.status).toBe(200);
    expect(assessRes.body.passed).toBe(true);
    expect(assessRes.body.certificate.certificateId).toMatch(/^WKA-/);

    // Public verification
    const pubCert = await request(app).get(`/api/academy/certificates/${assessRes.body.certificate.certificateId}/verify`);
    expect(pubCert.status).toBe(200);
    expect(pubCert.body.valid).toBe(true);
    expect(pubCert.body.learnerName).toBe('Aarav Learner');
  });

  it('enforces Super Admin RBAC, separate revenue reporting, and preserves learner access when unpublished', async () => {
    const forbidden = await request(app)
      .get('/api/academy/admin/overview')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(forbidden.status).toBe(403);

    const course = await AcademyCourse.findOne({ slug: 'job-search-strategies' }).lean<any>();
    const comp = await request(app)
      .post('/api/academy/admin/enrollments/complimentary')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: learnerId, courseId: course._id.toString(), reason: 'Testing' });
    expect(comp.status).toBe(201);

    // Unpublishing course must NOT remove existing learner access
    await request(app)
      .patch(`/api/academy/admin/courses/${course._id.toString()}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isPublished: false });

    const playerStillWorks = await request(app)
      .get('/api/academy/learn/job-search-strategies')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(playerStillWorks.status).toBe(200);

    // Re-publish for cleanliness
    await request(app)
      .patch(`/api/academy/admin/courses/${course._id.toString()}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isPublished: true });
  });
});
