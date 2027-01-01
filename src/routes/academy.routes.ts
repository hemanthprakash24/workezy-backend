import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import {
  AcademyAssessment,
  AcademyCertificate,
  AcademyCourse,
  AcademyEnrollment,
  AcademyLesson,
  AcademyModule,
  AcademyProgress,
} from '../models/Academy.js';
import { Payment } from '../models/Payment.js';
import { User } from '../models/User.js';
import { AuditLog } from '../models/AuditLog.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { BillingService } from '../services/billingService.js';

const router = Router();

// 1. Public Catalogue
router.get('/courses', async (_req, res, next) => {
  try {
    const courses = await AcademyCourse.find({ isPublished: true }).sort({ priceRupees: 1, title: 1 }).lean();
    const courseIds = courses.map((c: any) => c._id);
    const lessonCounts = await AcademyLesson.aggregate([
      { $match: { courseId: { $in: courseIds } } },
      { $group: { _id: '$courseId', count: { $sum: 1 } } },
    ]);
    const countMap = new Map(lessonCounts.map((r: any) => [r._id.toString(), r.count]));
    const settings = await SystemSettings.findOne().select('launchControls').lean<any>();

    res.json({
      success: true,
      academyPurchasesEnabled: settings?.launchControls?.academyPurchasesEnabled !== false,
      courses: courses.map((c: any) => ({
        ...c,
        lessonCount: countMap.get(c._id.toString()) || 0,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// 2. Public Course Details (SEO slug, free preview lesson only)
router.get('/courses/:slug', async (req, res, next) => {
  try {
    const course = await AcademyCourse.findOne({ slug: req.params.slug.toLowerCase(), isPublished: true }).lean<any>();
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const [modules, lessons, assessment] = await Promise.all([
      AcademyModule.find({ courseId: course._id }).sort({ order: 1 }).lean(),
      AcademyLesson.find({ courseId: course._id }).sort({ order: 1 }).lean(),
      AcademyAssessment.findOne({ courseId: course._id }).select('title passingScorePercent questions.questionId').lean<any>(),
    ]);

    const bill = BillingService.calculateGST(course.priceRupees, course.gstRatePercent ?? 18);

    res.json({
      success: true,
      course: {
        ...course,
        pricing: {
          basePriceRupees: bill.basePriceRupees,
          gstRatePercent: course.gstRatePercent ?? 18,
          gstAmountRupees: bill.gstAmountRupees,
          totalPayableRupees: bill.totalAmountRupees,
        },
      },
      curriculum: modules.map((m: any) => ({
        _id: m._id,
        title: m.title,
        order: m.order,
        lessons: lessons
          .filter((l: any) => l.moduleId.toString() === m._id.toString())
          .map((l: any) => ({
            _id: l._id,
            title: l.title,
            order: l.order,
            estimatedMinutes: l.estimatedMinutes,
            isFreePreview: l.isFreePreview,
            // Only expose lesson content if marked isFreePreview
            ...(l.isFreePreview
              ? { contentMarkdown: l.contentMarkdown, keyTakeaways: l.keyTakeaways, exercisePrompt: l.exercisePrompt }
              : {}),
          })),
      })),
      hasAssessment: Boolean(assessment),
      assessmentQuestionCount: assessment?.questions?.length || 0,
    });
  } catch (err) {
    next(err);
  }
});

// 3. Public Certificate Verification
router.get('/certificates/:certificateId/verify', async (req, res, next) => {
  try {
    const cert = await AcademyCertificate.findOne({ certificateId: req.params.certificateId }).lean<any>();
    if (!cert) return res.status(404).json({ success: false, valid: false, message: 'Certificate not found.' });
    res.json({
      success: true,
      valid: true,
      certificateId: cert.certificateId,
      learnerName: cert.learnerName,
      courseTitle: cert.courseTitle,
      issuedAt: cert.issuedAt,
      verificationUrl: cert.verificationUrl,
      note: 'Workezzy Academy Course Completion Certificate (non-accredited career development completion record).',
    });
  } catch (err) {
    next(err);
  }
});

// 4. Authenticated Learner: My Learning (no resume upload required)
router.get('/my-learning', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const userId = new mongoose.Types.ObjectId(req.user!.userId);
    const enrollments = await AcademyEnrollment.find({
      userId,
      status: 'active',
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }],
    })
      .sort({ enrolledAt: -1 })
      .lean();

    const courseIds = enrollments.map((e: any) => e.courseId);
    const [courses, progresses, certificates] = await Promise.all([
      AcademyCourse.find({ _id: { $in: courseIds } }).lean(),
      AcademyProgress.find({ userId, courseId: { $in: courseIds } }).lean(),
      AcademyCertificate.find({ userId, courseId: { $in: courseIds } }).lean(),
    ]);

    const courseMap = new Map(courses.map((c: any) => [c._id.toString(), c]));
    const progMap = new Map(progresses.map((p: any) => [p.courseId.toString(), p]));
    const certMap = new Map(certificates.map((c: any) => [c.courseId.toString(), c]));

    res.json({
      success: true,
      enrollments: enrollments.map((e: any) => {
        const cid = e.courseId.toString();
        return {
          enrollmentId: e._id,
          enrolledAt: e.enrolledAt,
          expiresAt: e.expiresAt,
          enrollmentType: e.enrollmentType,
          course: courseMap.get(cid) || null,
          progress: progMap.get(cid) || { progressPercent: 0, completedLessonIds: [], assessmentPassed: false },
          certificate: certMap.get(cid) || null,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

// 5. Authenticated Learner: Paid Course Player Data (strictly requires active enrollment)
router.get('/learn/:slug', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const course = await AcademyCourse.findOne({ slug: String(req.params.slug).toLowerCase() }).lean<any>();
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const userId = new mongoose.Types.ObjectId(req.user!.userId);
    const enrollment = await AcademyEnrollment.findOne({
      userId,
      courseId: course._id,
      status: 'active',
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }],
    }).lean();

    if (!enrollment && req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Active enrollment required to access course lessons.' });
    }

    const [modules, lessons, assessment, progress, certificate] = await Promise.all([
      AcademyModule.find({ courseId: course._id }).sort({ order: 1 }).lean(),
      AcademyLesson.find({ courseId: course._id }).sort({ order: 1 }).lean(),
      AcademyAssessment.findOne({ courseId: course._id }).lean<any>(),
      AcademyProgress.findOne({ userId, courseId: course._id }).lean(),
      AcademyCertificate.findOne({ userId, courseId: course._id }).lean(),
    ]);

    res.json({
      success: true,
      course,
      modules: modules.map((m: any) => ({
        ...m,
        lessons: lessons.filter((l: any) => l.moduleId.toString() === m._id.toString()),
      })),
      assessment: assessment
        ? {
            title: assessment.title,
            passingScorePercent: assessment.passingScorePercent,
            questions: assessment.questions.map((q: any) => ({
              questionId: q.questionId,
              prompt: q.prompt,
              options: q.options,
            })),
          }
        : null,
      progress: progress || { completedLessonIds: [], progressPercent: 0, assessmentPassed: false },
      certificate,
    });
  } catch (err) {
    next(err);
  }
});

// 6. Mark Lesson Complete & Resume Tracking
router.post('/learn/:slug/lessons/:lessonId/complete', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const course = await AcademyCourse.findOne({ slug: String(req.params.slug).toLowerCase() }).lean<any>();
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const userId = new mongoose.Types.ObjectId(req.user!.userId);
    const enrollment = await AcademyEnrollment.findOne({ userId, courseId: course._id, status: 'active' }).lean();
    if (!enrollment && req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Active enrollment required.' });
    }

    const lesson = await AcademyLesson.findOne({ _id: req.params.lessonId, courseId: course._id }).lean();
    if (!lesson) return res.status(404).json({ success: false, message: 'Lesson not found.' });

    const totalLessons = await AcademyLesson.countDocuments({ courseId: course._id });
    let progress = await AcademyProgress.findOne({ userId, courseId: course._id });
    if (!progress) {
      progress = new AcademyProgress({ userId, courseId: course._id, completedLessonIds: [] });
    }

    const lid = req.params.lessonId;
    if (!progress.completedLessonIds.includes(lid)) {
      progress.completedLessonIds.push(lid);
    }
    progress.lastLessonId = lid;
    progress.progressPercent = totalLessons > 0 ? Math.min(100, Math.round((progress.completedLessonIds.length / totalLessons) * 100)) : 100;
    await progress.save();

    res.json({ success: true, progress });
  } catch (err) {
    next(err);
  }
});

// 7. Submit Assessment & Issue Certificate if Eligible
router.post('/learn/:slug/assessment', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const course = await AcademyCourse.findOne({ slug: String(req.params.slug).toLowerCase() }).lean<any>();
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const userId = new mongoose.Types.ObjectId(req.user!.userId);
    const enrollment = await AcademyEnrollment.findOne({ userId, courseId: course._id, status: 'active' }).lean();
    if (!enrollment && req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(403).json({ success: false, message: 'Active enrollment required.' });
    }

    const assessment = await AcademyAssessment.findOne({ courseId: course._id }).lean<any>();
    if (!assessment) return res.status(404).json({ success: false, message: 'Assessment not configured.' });

    const answers: Record<string, number> = req.body?.answers || {};
    let correct = 0;
    const review = assessment.questions.map((q: any) => {
      const selected = answers[q.questionId];
      const isCorrect = selected === q.correctIndex;
      if (isCorrect) correct++;
      return { questionId: q.questionId, isCorrect, explanation: q.explanation };
    });

    const scorePercent = assessment.questions.length > 0 ? Math.round((correct / assessment.questions.length) * 100) : 100;
    const passed = scorePercent >= (assessment.passingScorePercent || course.passingScorePercent || 70);

    let progress = await AcademyProgress.findOne({ userId, courseId: course._id });
    if (!progress) progress = new AcademyProgress({ userId, courseId: course._id, completedLessonIds: [] });
    progress.assessmentScore = scorePercent;
    progress.assessmentAttempts += 1;
    if (passed) {
      progress.assessmentPassed = true;
      if (!progress.completedAt) progress.completedAt = new Date();
    }
    await progress.save();

    let certificate = await AcademyCertificate.findOne({ userId, courseId: course._id });
    if (passed && !certificate) {
      const userDoc = await User.findById(userId).select('email').lean<any>();
      const learnerName = req.body?.learnerName || userDoc?.email?.split('@')[0] || 'Workezzy Learner';
      const certId = `WKA-${randomUUID().slice(0, 8).toUpperCase()}`;
      certificate = await AcademyCertificate.create({
        certificateId: certId,
        userId,
        courseId: course._id,
        learnerName,
        courseTitle: course.title,
        issuedAt: new Date(),
        verificationUrl: `/academy/verify/${certId}`,
      });
    }

    res.json({
      success: true,
      scorePercent,
      passed,
      review,
      progress,
      certificate,
    });
  } catch (err) {
    next(err);
  }
});

// 8. Super Admin Academy Management & Separate Revenue Reporting
router.get('/admin/overview', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (_req, res, next) => {
  try {
    const [courses, enrollments, certificates, payments] = await Promise.all([
      AcademyCourse.find().sort({ createdAt: 1 }).lean(),
      AcademyEnrollment.find().sort({ enrolledAt: -1 }).limit(100).lean(),
      AcademyCertificate.countDocuments(),
      Payment.find({ itemType: 'academy_course_purchase' }).lean(),
    ]);

    let grossRevenueRupees = 0;
    let gstCollectedRupees = 0;
    let refundedRupees = 0;
    for (const p of payments as any[]) {
      if (p.status === 'paid') {
        grossRevenueRupees += p.totalAmountRupees || 0;
        gstCollectedRupees += p.gstAmountRupees || 0;
      } else if (p.status === 'refunded') {
        refundedRupees += p.totalAmountRupees || 0;
      }
    }

    res.json({
      success: true,
      revenue: {
        grossRevenueRupees,
        gstCollectedRupees,
        netBaseRevenueRupees: grossRevenueRupees - gstCollectedRupees,
        refundedRupees,
        paidOrdersCount: payments.filter((p: any) => p.status === 'paid').length,
      },
      totalEnrollments: enrollments.length,
      totalCertificates: certificates,
      courses,
      recentEnrollments: enrollments,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/courses', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = req.body || {};
    const course = await AcademyCourse.create({
      ...body,
      slug: String(body.slug || body.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      createdBy: req.user?.userId,
    });
    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ACADEMY_CREATE_COURSE',
      entityType: 'AcademyCourse',
      entityId: course._id.toString(),
      details: { title: course.title, priceRupees: course.priceRupees },
    });
    res.status(201).json({ success: true, course });
  } catch (err) {
    next(err);
  }
});

router.put('/admin/courses/:id', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const course = await AcademyCourse.findByIdAndUpdate(req.params.id, { $set: req.body }, { returnDocument: 'after' });
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });
    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ACADEMY_UPDATE_COURSE',
      entityType: 'AcademyCourse',
      entityId: course._id.toString(),
      details: { priceRupees: course.priceRupees, isPublished: course.isPublished },
    });
    res.json({ success: true, course });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/courses/:id/publish', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const isPublished = Boolean(req.body?.isPublished);
    const course = await AcademyCourse.findByIdAndUpdate(req.params.id, { $set: { isPublished } }, { returnDocument: 'after' });
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });
    // Note: Existing paying learners retain AcademyEnrollment access even when unpublished
    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: isPublished ? 'ACADEMY_PUBLISH_COURSE' : 'ACADEMY_UNPUBLISH_COURSE',
      entityType: 'AcademyCourse',
      entityId: course._id.toString(),
      details: { isPublished },
    });
    res.json({ success: true, course });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/enrollments/complimentary', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { userId, courseId, reason } = req.body || {};
    if (!userId || !courseId) return res.status(400).json({ success: false, message: 'userId and courseId are required.' });
    const course = await AcademyCourse.findById(courseId).lean<any>();
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const enrollment = await AcademyEnrollment.findOneAndUpdate(
      { userId, courseId },
      {
        $set: {
          enrollmentType: 'complimentary',
          status: 'active',
          enrolledAt: new Date(),
          expiresAt: new Date(Date.now() + (course.accessValidityDays || 365) * 86400000),
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ACADEMY_COMPLIMENTARY_ENROLLMENT',
      entityType: 'AcademyEnrollment',
      entityId: enrollment._id.toString(),
      details: { userId, courseId, reason: reason || 'Authorized complimentary enrollment' },
    });
    res.status(201).json({ success: true, enrollment });
  } catch (err) {
    next(err);
  }
});

export default router;
