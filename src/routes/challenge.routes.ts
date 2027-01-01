import { Router } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { ChallengePackage, ChallengeSession } from '../models/RecruiterChallenge.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { EntitlementLedgerService } from '../services/entitlementLedgerService.js';
import { evaluateOrganizationPromoEligibility } from '../services/orgVerificationService.js';
import { MatchingEngine } from '../services/matchingEngine.js';

const router = Router();

/**
 * Public campaign statistics (genuine server-calculated stats; excludes invalid/incomplete/draft sessions).
 */
router.get('/stats', async (_req, res, next) => {
  try {
    const completed = await ChallengeSession.find({
      isValidForPublicStats: true,
      outcome: { $in: ['recruiter_win', 'workezzy_win', 'draw'] },
    }).lean<any[]>();

    const total = completed.length;
    const workezzyWins = completed.filter((s) => s.outcome === 'workezzy_win').length;
    const recruiterWins = completed.filter((s) => s.outcome === 'recruiter_win').length;
    const draws = completed.filter((s) => s.outcome === 'draw').length;
    const avgRecruiterMs =
      total > 0 ? Math.round(completed.reduce((sum, s) => sum + (s.recruiterElapsedMs || 0), 0) / total) : 0;
    const avgWorkezzyAcc =
      total > 0 ? Math.round(completed.reduce((sum, s) => sum + (s.workezzyAccuracyPercent || 0), 0) / total) : 0;
    const avgRecruiterAcc =
      total > 0 ? Math.round(completed.reduce((sum, s) => sum + (s.recruiterAccuracyPercent || 0), 0) / total) : 0;

    res.json({
      success: true,
      methodology:
        'Evaluated against pre-approved versioned answer keys using mandatory competency compliance and suitability scoring. Document extraction is preprocessed; Workezzy timing measures deterministic matching only.',
      sampleSize: total,
      stats: {
        completedValidChallenges: total,
        workezzyWins,
        recruiterWins,
        draws,
        avgRecruiterCompletionMs: avgRecruiterMs,
        workezzyBenchmarkAccuracyPercent: avgWorkezzyAcc,
        recruiterBenchmarkAccuracyPercent: avgRecruiterAcc,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Public certificate verification endpoint.
 */
router.get('/certificate/:certificateId', async (req, res, next) => {
  try {
    const session = await ChallengeSession.findOne({ certificateId: req.params.certificateId }).lean<any>();
    if (!session) return res.status(404).json({ success: false, message: 'Certificate not found.' });
    res.json({
      success: true,
      certificate: {
        certificateId: session.certificateId,
        certificateTitle: session.certificateTitle,
        participantName: session.publicConsentName || 'Verified Participant',
        packageCode: session.packageCode,
        category: session.category,
        outcome: session.outcome,
        issuedAt: session.submittedAt,
        disclaimer: 'Issued by Workezzy Hiring Intelligence Challenge. Not a government or statutory accreditation.',
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * List selectable challenge packages WITHOUT exposing JD, skills, answer keys, or difficulty clues.
 */
router.get('/packages', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const category = req.query.category ? String(req.query.category) : undefined;
    const filter: Record<string, any> = { status: 'approved' };
    if (req.user?.role === 'super_admin' && req.query.includeDrafts === 'true') {
      delete filter.status;
    }
    if (category === 'it' || category === 'non_it') {
      filter.category = category;
    }
    const packages = await ChallengePackage.find(filter)
      .select('packageCode category displayTitle shortlistSize status datasetVersion')
      .sort({ packageCode: 1 })
      .lean();
    res.json({ success: true, packages });
  } catch (err) {
    next(err);
  }
});

/**
 * Start a challenge session (server-authoritative timer; Workezzy shortlist remains locked until submission).
 */
router.post('/start', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { packageCode } = req.body || {};
    const pkg = await ChallengePackage.findOne({
      packageCode: String(packageCode || ''),
      status: req.user?.role === 'super_admin' ? { $in: ['approved', 'draft'] } : 'approved',
    }).lean<any>();
    if (!pkg) {
      return res.status(404).json({ success: false, message: 'Approved challenge package not found.' });
    }

    const existing = await ChallengeSession.findOne({
      userId: req.user!.userId,
      packageId: pkg._id,
      outcome: { $ne: 'invalid' },
    }).lean<any>();
    if (existing && existing.outcome !== 'in_progress') {
      return res.status(409).json({
        success: false,
        code: 'DUPLICATE_CHALLENGE_PARTICIPATION',
        message: 'You have already completed this challenge package.',
      });
    }

    const sessionId = existing?.sessionId || `chg_${crypto.randomBytes(8).toString('hex')}`;
    const session =
      existing ||
      (await ChallengeSession.create({
        sessionId,
        packageId: pkg._id,
        packageCode: pkg.packageCode,
        category: pkg.category,
        userId: req.user!.userId,
        agencyId: req.user?.agencyId,
        startedAt: new Date(),
        workezzyCompletionMs: pkg.workezzyMatchTimeMs || 38,
        outcome: 'in_progress',
      }));

    res.json({
      success: true,
      sessionId: session.sessionId,
      startedAt: session.startedAt,
      shortlistSize: pkg.shortlistSize,
      jdTitle: pkg.jdTitle,
      jdText: pkg.jdText,
      resumes: pkg.resumes,
      workezzyStatus: {
        completed: true,
        completionTimeMs: pkg.workezzyMatchTimeMs || 38,
        message: 'Workezzy has completed the screening.',
        shortlistLocked: true,
        preprocessingDisclosed: pkg.preprocessingDisclosed,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Submit recruiter shortlist and evaluate against pre-approved versioned answer key.
 */
router.post('/submit', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { sessionId, selectedCandidateCodes, publicConsentName } = req.body || {};
    const session = await ChallengeSession.findOne({ sessionId, userId: req.user!.userId });
    if (!session) return res.status(404).json({ success: false, message: 'Challenge session not found.' });
    if (session.outcome !== 'in_progress') {
      return res.status(409).json({ success: false, message: 'Challenge session already submitted.' });
    }

    const pkg = await ChallengePackage.findById(session.packageId).lean<any>();
    if (!pkg) return res.status(404).json({ success: false, message: 'Challenge package missing.' });

    const submittedAt = new Date();
    const elapsedMs = Math.max(1000, submittedAt.getTime() - new Date(session.startedAt).getTime());
    const selected = Array.isArray(selectedCandidateCodes) ? selectedCandidateCodes.map(String) : [];

    // Evaluate against best matching acceptable shortlist in the pre-approved answer key
    const acceptableSets: string[][] =
      Array.isArray(pkg.acceptableShortlists) && pkg.acceptableShortlists.length > 0
        ? pkg.acceptableShortlists
        : [pkg.workezzyShortlist || []];

    let bestRecruiterAcc = 0;
    let referenceShortlist = acceptableSets[0] || [];
    for (const ref of acceptableSets) {
      const refSet = new Set(ref);
      const hits = selected.filter((c) => refSet.has(c)).length;
      const denom = Math.max(1, ref.length);
      const acc = Math.round((hits / denom) * 100);
      if (acc >= bestRecruiterAcc) {
        bestRecruiterAcc = acc;
        referenceShortlist = ref;
      }
    }

    const workezzyAcc = Number(pkg.workezzyAccuracyPercent ?? 100);
    // Accuracy determines the winner; speed is reported separately and never overrides accuracy.
    let outcome: 'recruiter_win' | 'workezzy_win' | 'draw' | 'invalid' = 'draw';
    if (selected.length === 0) {
      outcome = 'invalid';
    } else if (bestRecruiterAcc > workezzyAcc) {
      outcome = 'recruiter_win';
    } else if (bestRecruiterAcc < workezzyAcc) {
      outcome = 'workezzy_win';
    } else {
      outcome = 'draw';
    }

    const certificateId = outcome !== 'invalid' ? `WZK-${crypto.randomBytes(4).toString('hex').toUpperCase()}` : undefined;
    const certificateTitle =
      outcome === 'recruiter_win'
        ? 'I Beat Workezzy — Recruitment Intelligence Challenge'
        : outcome === 'draw'
        ? 'Recruitment Excellence Challenge Achievement'
        : outcome === 'workezzy_win'
        ? 'Recruitment Intelligence Challenge Participant'
        : undefined;

    session.submittedAt = submittedAt;
    session.recruiterElapsedMs = elapsedMs;
    session.recruiterShortlist = selected;
    session.recruiterAccuracyPercent = bestRecruiterAcc;
    session.workezzyAccuracyPercent = workezzyAcc;
    session.outcome = outcome;
    session.certificateId = certificateId;
    session.certificateTitle = certificateTitle;
    session.publicConsentName = publicConsentName ? String(publicConsentName).trim() : undefined;
    session.isValidForPublicStats = outcome !== 'invalid';
    await session.save();

    res.json({
      success: true,
      result: {
        outcome,
        recruiterShortlist: selected,
        workezzyShortlist: pkg.workezzyShortlist,
        referenceShortlist,
        recruiterAccuracyPercent: bestRecruiterAcc,
        workezzyAccuracyPercent: workezzyAcc,
        recruiterCompletionMs: elapsedMs,
        workezzyCompletionMs: session.workezzyCompletionMs,
        evidenceNotes: pkg.evidenceNotes,
        certificateId,
        certificateTitle,
        conversionCta: 'You have experienced Workezzy. Now use it for your real requirements.',
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Super Admin: seed initial representative IT & non-IT challenge packages (kept in 'draft' until reviewed).
 */
router.post('/admin/seed-drafts', requireAuth, requireRole('super_admin'), async (_req, res, next) => {
  try {
    const drafts = [
      {
        packageCode: 'IT-01',
        category: 'it',
        displayTitle: 'IT Challenge 01',
        status: 'draft',
        jdTitle: 'Senior Backend Engineer (Java & Microservices)',
        jdText: 'Required: 4+ years in Java, Spring Boot, REST APIs, and Microservices architecture.',
        mandatorySkills: ['Java', 'Spring Boot', 'Microservices'],
        shortlistSize: 2,
        resumes: [
          { candidateCode: 'CAND-A', displayLabel: 'Candidate A', yearsExperience: 6, summary: 'Java Spring Boot Microservices Lead', skills: ['Java', 'Spring Boot', 'Microservices', 'Kafka'], highlights: ['Built distributed microservices in Java/Spring Boot'] },
          { candidateCode: 'CAND-B', displayLabel: 'Candidate B', yearsExperience: 5, summary: 'Java & Cloud Engineer', skills: ['Java', 'Spring Boot', 'Microservices', 'Docker'], highlights: ['5 years Java + Spring Boot REST services'] },
          { candidateCode: 'CAND-C', displayLabel: 'Candidate C', yearsExperience: 7, summary: 'Frontend React Specialist', skills: ['React', 'TypeScript', 'CSS'], highlights: ['7 years UI engineering'] },
          { candidateCode: 'CAND-D', displayLabel: 'Candidate D', yearsExperience: 2, summary: 'Junior Python Developer', skills: ['Python', 'Django'], highlights: ['2 years web scripting'] },
        ],
        acceptableShortlists: [['CAND-A', 'CAND-B']],
        workezzyShortlist: ['CAND-A', 'CAND-B'],
        evidenceNotes: {
          'CAND-A': 'Meets 4+ yrs and all mandatory skills (Java, Spring Boot, Microservices).',
          'CAND-B': 'Meets 4+ yrs and all mandatory skills (Java, Spring Boot, Microservices).',
        },
      },
      {
        packageCode: 'NON-IT-01',
        category: 'non_it',
        displayTitle: 'Non-IT Challenge 01',
        status: 'draft',
        jdTitle: 'Chartered Accountant — Tax & Audit',
        jdText: 'Required: Qualified CA with 3+ years in Statutory Audit, GST Return Filing, and TDS Compliance.',
        mandatorySkills: ['Statutory Audit', 'GST Return Filing', 'TDS Compliance'],
        shortlistSize: 2,
        resumes: [
          { candidateCode: 'CAND-A', displayLabel: 'Candidate A', yearsExperience: 5, summary: 'Chartered Accountant (Audit & Direct/Indirect Tax)', skills: ['Statutory Audit', 'GST Return Filing', 'TDS Compliance', 'Tally Prime'], highlights: ['Led statutory audits and monthly GST/TDS filings'] },
          { candidateCode: 'CAND-B', displayLabel: 'Candidate B', yearsExperience: 4, summary: 'CA — Corporate Compliance & Taxation', skills: ['Statutory Audit', 'GST Return Filing', 'TDS Compliance', 'SAP FICO'], highlights: ['4 years statutory audit and GST/TDS compliance'] },
          { candidateCode: 'CAND-C', displayLabel: 'Candidate C', yearsExperience: 6, summary: 'HR Generalist', skills: ['Payroll', 'Onboarding', 'Recruitment'], highlights: ['6 years HR operations'] },
          { candidateCode: 'CAND-D', displayLabel: 'Candidate D', yearsExperience: 1, summary: 'Accounts Intern', skills: ['Bookkeeping'], highlights: ['1 year basic data entry'] },
        ],
        acceptableShortlists: [['CAND-A', 'CAND-B']],
        workezzyShortlist: ['CAND-A', 'CAND-B'],
        evidenceNotes: {
          'CAND-A': 'Qualified CA meeting Statutory Audit, GST, and TDS requirements.',
          'CAND-B': 'Qualified CA meeting Statutory Audit, GST, and TDS requirements.',
        },
      },
    ];

    const results = [];
    for (const d of drafts) {
      const doc = await ChallengePackage.findOneAndUpdate(
        { packageCode: d.packageCode },
        { $setOnInsert: d },
        { upsert: true, returnDocument: 'after' }
      );
      results.push(doc);
    }
    res.json({ success: true, seededDrafts: results.length, packages: results });
  } catch (err) {
    next(err);
  }
});

router.patch('/admin/packages/:packageCode/approve', requireAuth, requireRole('super_admin'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const pkg = await ChallengePackage.findOneAndUpdate(
      { packageCode: req.params.packageCode },
      { $set: { status: 'approved', approvedBy: req.user!.userId, approvedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!pkg) return res.status(404).json({ success: false, message: 'Package not found.' });
    res.json({ success: true, package: pkg });
  } catch (err) {
    next(err);
  }
});

/**
 * Five-CV Introductory Screening (Controlled Promotional Exception).
 * Evaluates up to 5 resumes against 1 JD, reveals only top N (default 2) eligible candidates,
 * and hides locked candidate identities/scores/filenames.
 */
router.post('/five-cv-trial/evaluate', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId) return res.status(403).json({ success: false, message: 'Organization scope required.' });

    const settings = await SystemSettings.findOne().select('growthConfig.recruiterCampaigns').lean<any>();
    const rc = settings?.growthConfig?.recruiterCampaigns || {};
    if (!rc.fiveCvTrialEnabled && req.user?.role !== 'super_admin') {
      return res.status(503).json({ success: false, message: 'Five-CV introductory trial is currently disabled.' });
    }

    const promoCheck = await evaluateOrganizationPromoEligibility(agencyId);
    if (!promoCheck.eligible) {
      return res.status(403).json({
        success: false,
        code: promoCheck.reason,
        message: 'Organization is not eligible for promotional free trial (official company domain or admin exception required).',
      });
    }

    const { jdTitle, mandatorySkills = [], candidates = [] } = req.body || {};
    const maxCvs = Number(rc.fiveCvMaxResumes ?? 5);
    const maxReveals = Number(rc.fiveCvMaxReveals ?? 2);
    if (!Array.isArray(candidates) || candidates.length === 0 || candidates.length > maxCvs) {
      return res.status(400).json({
        success: false,
        message: `Provide between 1 and ${maxCvs} candidate profiles for the introductory trial.`,
      });
    }

    // Grant (once per org) and atomically consume the 1-time trial entitlement
    await EntitlementLedgerService.grantEntitlement({
      productCode: 'five_cv_intro_trial',
      category: 'promotional_trial',
      ownerType: 'organization',
      ownerId: agencyId,
      organizationId: agencyId,
      grantIdempotencyKey: `five_cv_trial:grant:${agencyId}`,
      entitlementType: 'five_cv_intro_trial',
      quantity: 1,
      expiresAt: new Date(Date.now() + Number(rc.fiveCvTrialValidityDays ?? 14) * 86400000),
    });

    const consumed = await EntitlementLedgerService.consumeEntitlement({
      ownerType: 'organization',
      ownerId: agencyId,
      category: 'promotional_trial',
      entitlementType: 'five_cv_intro_trial',
      quantity: 1,
      idempotencyKey: `five_cv_trial:use:${agencyId}`,
      action: 'five_cv_intro_screening',
      actorUserId: req.user!.userId,
    });
    if (!consumed.consumed) {
      return res.status(402).json({
        success: false,
        code: 'TRIAL_ALREADY_CONSUMED',
        message: 'Your organization has already used its one-time 5-CV introductory screening trial.',
      });
    }

    const reqObj: any = { title: String(jdTitle || 'Requirement'), minExperienceYears: 0, maxExperienceYears: 30 };
    const reqSkillObjs: any[] = (Array.isArray(mandatorySkills) ? mandatorySkills : []).map((s: string) => ({
      skillName: s,
      normalizedSkillName: s.toLowerCase().trim(),
      matchRule: 'mandatory_current_or_previous',
      weight: 10,
      synonyms: [],
    }));

    const evaluated = candidates.map((c: any, idx: number) => {
      const candSkills = (Array.isArray(c.skills) ? c.skills : []).map((s: string) => ({
        skillName: s,
        normalizedSkillName: s.toLowerCase().trim(),
        category: 'current_project',
        evidenceStrength: 'high',
        yearsExperience: Number(c.yearsExperience || 0),
      }));
      const match = MatchingEngine.evaluateCandidateInMemory(
        reqObj,
        { totalExperienceYears: Number(c.yearsExperience || 0) },
        reqSkillObjs,
        candSkills,
        []
      );
      return {
        index: idx,
        fullName: c.fullName || `Candidate ${idx + 1}`,
        overallScore: match.overallScore,
        mandatoryPassed: match.mandatoryPassed,
        scoreCategory: match.scoreCategory,
        matchingExplanation: match.matchingExplanation,
      };
    });

    const suitable = evaluated
      .filter((e) => e.mandatoryPassed && e.overallScore >= 50)
      .sort((a, b) => b.overallScore - a.overallScore);

    const revealed = suitable.slice(0, maxReveals);
    const lockedCount = Math.max(0, evaluated.length - revealed.length);

    res.json({
      success: true,
      processedCount: evaluated.length,
      suitableCount: suitable.length,
      distribution: {
        '80_plus': evaluated.filter((e) => e.scoreCategory === '80_plus').length,
        '70_to_79': evaluated.filter((e) => e.scoreCategory === '70_to_79').length,
        '50_to_69': evaluated.filter((e) => e.scoreCategory === '50_to_69').length,
        below_50: evaluated.filter((e) => e.scoreCategory === 'below_50').length,
      },
      revealedCandidates: revealed,
      lockedResultsCount: lockedCount,
      upgradePrompt:
        lockedCount > 0
          ? `Unlock all ${evaluated.length} evaluated screening results without re-uploading your JD or CVs.`
          : undefined,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
