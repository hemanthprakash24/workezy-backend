import { Router } from 'express';
import mongoose from 'mongoose';
import { financialTransaction, financialSession } from '../services/financialTransaction.js';
import { CareerAgentService } from '../services/careerAgentService.js';
import { ApplicationNotificationService } from '../services/applicationNotificationService.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { Subscription } from '../models/Subscription.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { OptimizedResumeVersion } from '../models/OptimizedResumeVersion.js';
import { EntitlementLedgerService } from '../services/entitlementLedgerService.js';
import { CandidateMonetizationService } from '../services/candidateMonetizationService.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import {
  CanonicalResumeInput,
  computeOptimizationRequestHash,
  evaluateResumeReadiness,
  buildEvidenceGroundedOptimizedResume,
  validateResumeFactualAccuracy,
  renderWatermarkedPreviewHtml,
  generateSelectableAtsPdf,
  canRenderSelectableAtsPdf,
} from '../services/resumeOptimizationService.js';

const router = Router();
router.use(requireAuth);
router.use((req: AuthenticatedRequest, res, next) => {
  if (req.user?.role !== "candidate") return res.status(403).json({ success: false, message: "Candidate access required." });
  next();
});

async function loadCanonicalResumeForUser(userId: string): Promise<{ candidate: any; canonical: CanonicalResumeInput } | null> {
  const candidate = await Candidate.findOne({ userId }).select('+resumeIntelligence').lean<any>();
  if (!candidate) return null;

  const skills = await CandidateSkill.find({ candidateId: candidate._id }).lean<any[]>();
  const projects = await CandidateProject.find({ candidateId: candidate._id }).lean<any[]>();

  const canonical: CanonicalResumeInput = {
    fullName: candidate.fullName || 'Candidate',
    email: candidate.email,
    phone: candidate.phone,
    location: candidate.currentCity,
    summary: candidate.summary || candidate.bio || '',
    skills: Array.from(new Set((skills || []).map((s) => s.skillName).filter(Boolean))),
    experience: (candidate.resumeIntelligence?.entries || [])
      .filter((e: any) => e.employment === true && (e.role || e.company))
      .map((e: any) => ({
        title: e.role || '',
        company: e.company || '',
        duration: [e.start, e.current === true ? 'Present' : e.end].filter(Boolean).join(' - '),
        highlights: Array.isArray(e.source) ? e.source
          .filter((v: any) => typeof v.text === 'string' && /^(?:[-*•]|built |developed |managed |led |created |designed |implemented |responsible |used |delivered |collaborated )/i.test(v.text.trim()))
          .map((v: any) => v.text.trim()).slice(0, 12) : [],
      })),
    projects: (projects || []).map((p) => ({
      name: p.projectName || '',
      technologies: Array.isArray(p.technologiesUsed) ? p.technologiesUsed : [],
      description: p.description || '',
    })),
    education: Array.isArray(candidate.education)
      ? candidate.education.map((ed: any) => ({
          degree: ed.degree || '',
          institution: ed.institution || '',
          year: String(ed.graduationYear || ''),
        }))
      : [],
    totalExperienceYears: candidate.totalExperienceYears,
  };

  return { candidate, canonical };
}

router.post('/analyze-and-preview', async (req: AuthenticatedRequest, res, next) => {
  try {
    const userId = req.user!.userId;
    const loaded = await loadCanonicalResumeForUser(userId);
    if (!loaded) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }
    const { candidate, canonical } = loaded;
    if (!candidate.isProfileConfirmed) return res.status(409).json({ success: false, code: "PROFILE_CONFIRMATION_REQUIRED", message: "Review and confirm your resume profile from the candidate dashboard before generating the preview." });
    const targetDesignation = String(req.body?.targetDesignation || candidate.currentTitle || 'Desired role').trim();
    const targetKeywords = Array.isArray(req.body?.targetKeywords) ? req.body.targetKeywords.slice(0, 100).map((v: unknown) => String(v).slice(0, 120)) : [];

    const settings = await SystemSettings.findOne().select('growthConfig.candidateCampaign').lean<any>();
    const watermarkText =
      settings?.growthConfig?.candidateCampaign?.watermarkText ||
      'WORKEZZY PREVIEW — UNLOCK CLEAN PDF FOR ₹199';

    const requestHash = computeOptimizationRequestHash({
      candidateId: candidate._id.toString(),
      canonicalProfileVersion: Number(candidate.__v || 1),
      targetDesignation,
    });

    const originalEval = evaluateResumeReadiness(canonical, targetDesignation, targetKeywords);
    const { optimized, changeSummary, missingInfoPrompts } = buildEvidenceGroundedOptimizedResume(
      canonical,
      targetDesignation,
      targetKeywords
    );
    const validation = validateResumeFactualAccuracy(canonical, optimized);
    const safeOptimized = validation.valid ? optimized : canonical;
    const optimizedEval = evaluateResumeReadiness(safeOptimized, targetDesignation, targetKeywords);
    const previewHtml = renderWatermarkedPreviewHtml(safeOptimized, watermarkText);

    const versionDoc = await OptimizedResumeVersion.create({
      candidateId: candidate._id,
      userId,
      canonicalProfileVersion: Number(candidate.__v || 1),
      requestHash,
      mode: 'general',
      targetDesignation,
      originalScore: originalEval.score,
      optimizedScore: optimizedEval.score,
      scoreDelta: optimizedEval.score - originalEval.score,
      originalBreakdown: originalEval.breakdown,
      optimizedBreakdown: optimizedEval.breakdown,
      structuredContent: safeOptimized,
      changeSummary,
      missingInfoPrompts,
      validationStatus: validation.valid ? 'passed' : 'fallback_deterministic',
      validationIssues: validation.issues,
      watermarkedPreviewHtml: previewHtml,
      isCleanDownloadUnlocked: false,
    });

    res.json({
      success: true,
      versionId: versionDoc._id,
      rubricVersion: originalEval.rubricVersion,
      disclaimer: originalEval.disclaimer,
      originalScore: versionDoc.originalScore,
      optimizedScore: versionDoc.optimizedScore,
      scoreDelta: versionDoc.scoreDelta,
      originalBreakdown: versionDoc.originalBreakdown,
      optimizedBreakdown: versionDoc.optimizedBreakdown,
      changeSummary: versionDoc.changeSummary,
      missingInfoPrompts: versionDoc.missingInfoPrompts,
      validationStatus: versionDoc.validationStatus,
      watermarkedPreviewHtml: versionDoc.watermarkedPreviewHtml,
      cleanPdfLocked: true,
      cleanPdfSupported: canRenderSelectableAtsPdf(safeOptimized),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/versions', async (req: AuthenticatedRequest, res, next) => {
  try {
    const versions = await OptimizedResumeVersion.find({ userId: req.user!.userId })
      .select('-pdfStorageKey')
      .sort({ createdAt: -1 })
      .limit(25)
      .lean();
    res.json({ success: true, versions });
  } catch (err) {
    next(err);
  }
});

router.get('/versions/:versionId/download-pdf', async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.versionId)) {
      return res.status(400).json({ success: false, message: 'Invalid versionId.' });
    }
    const version = await OptimizedResumeVersion.findById(req.params.versionId).lean<any>();
    if (!version) {
      return res.status(404).json({ success: false, message: 'Resume version not found.' });
    }
    if (String(version.userId) !== String(req.user!.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this resume version.' });
    }

    const summary = await EntitlementLedgerService.getActiveSummary('candidate', String(version.candidateId));
    const hasUnlock =
      Boolean(version.isCleanDownloadUnlocked) ||
      (summary.totalsByCategory.candidate_resume_pro?.clean_general_pdf_unlock || 0) > 0 ||
      (summary.totalsByCategory.candidate_career_apply?.clean_general_pdf_unlock || 0) > 0;

    if (!hasUnlock) {
      return res.status(402).json({
        success: false,
        code: 'PAYMENT_REQUIRED',
        message: 'Clean ATS PDF download requires Resume Pro (₹199) or Career Intelligence Apply (₹699).',
      });
    }

    if (!canRenderSelectableAtsPdf(version.structuredContent)) return res.status(422).json({ success: false, code: 'PDF_SCRIPT_NOT_SUPPORTED', message: 'The current PDF exporter cannot reproduce all characters in your resume. Use the preview and contact support; we will not provide a corrupt PDF.' });
    const pdfBuffer = generateSelectableAtsPdf(version.structuredContent);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="workezzy-ats-resume-${version._id}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

router.get('/entitlements', async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user!.userId }).select('_id hasActiveJobAssist jobAssistExpiresAt consent').lean<any>();
    if (!candidate) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }
    const [entitlements, subscriptions, upgradeQuote] = await Promise.all([
      EntitlementLedgerService.getActiveSummary('candidate', candidate._id.toString()),
      Subscription.find({ candidateId: candidate._id, isActive: true }).sort({ createdAt: -1 }).lean(),
      CandidateMonetizationService.evaluateUpgradeEligibility(req.user!.userId),
    ]);
    res.json({ success: true, candidate, entitlements, subscriptions, upgradeQuote });
  } catch (err) {
    next(err);
  }
});

router.get('/upgrade-quote', async (req: AuthenticatedRequest, res, next) => {
  try {
    const quote = await CandidateMonetizationService.evaluateUpgradeEligibility(req.user!.userId);
    res.json({ success: true, quote });
  } catch (err) {
    next(err);
  }
});

class CandidateApplyError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public matchScore?: number) {
    super(message);
  }
}

router.post('/customize-and-apply', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { requirementId } = req.body || {};
    if (req.user?.role !== 'candidate') {
      return res.status(403).json({ success: false, message: 'Candidate access required.' });
    }
    if (!requirementId || !mongoose.isValidObjectId(requirementId)) {
      return res.status(400).json({ success: false, message: 'Valid requirementId required.' });
    }

    const result = await financialTransaction(async () => {
      const session = financialSession();
      const loaded = await loadCanonicalResumeForUser(req.user!.userId);
      if (!loaded) throw new CandidateApplyError(404, 'CANDIDATE_NOT_FOUND', 'Candidate profile not found.');
      const { candidate, canonical } = loaded;
      if (!candidate.isProfileConfirmed) {
        throw new CandidateApplyError(409, 'PROFILE_CONFIRMATION_REQUIRED', 'Confirm your profile before applying.');
      }

      const requirement = await JobRequirement.findOne({ _id: requirementId, ...CareerAgentService.openJobs() }).session(session).lean<any>();
      if (!requirement) throw new CandidateApplyError(404, 'JOB_NOT_AVAILABLE', 'This public job is no longer accepting applications.');

      const existing = await JobApplication.findOne({ candidateId: candidate._id, requirementId }).session(session).lean();
      if (existing) throw new CandidateApplyError(409, 'DUPLICATE_APPLICATION', 'Already applied to this job.');

      const reqSkills = await JobRequirementSkill.find({ requirementId }).session(session).lean<any[]>();
      const candSkills = await CandidateSkill.find({ candidateId: candidate._id }).session(session).lean<any[]>();
      const candProjects = await CandidateProject.find({ candidateId: candidate._id }).session(session).lean<any[]>();
      const matchEval = MatchingEngine.evaluateCandidateInMemory(requirement, candidate, reqSkills, candSkills, candProjects);
      if (!matchEval.mandatoryPassed) {
        throw new CandidateApplyError(422, 'MANDATORY_COMPETENCIES_NOT_MET',
          'Canonical profile does not meet mandatory job competencies; application not submitted and no entitlement consumed.', matchEval.overallScore);
      }

      // Derive idempotency server-side for the exact candidate and job. A caller cannot replay a key from another job.
      const effectiveKey = 'apply:' + candidate._id + ':' + requirementId;
      for (const [entitlementType, suffix, action] of [
        ['jd_resume_customization', 'cust', 'jd_specific_resume_customization'],
        ['intelligent_application', 'app', 'intelligent_job_application'],
      ]) {
        const consumed = await EntitlementLedgerService.consumeEntitlement({
          ownerType: 'candidate', ownerId: candidate._id.toString(), entitlementType,
          quantity: 1, idempotencyKey: effectiveKey + ':' + suffix,
          action, resourceId: String(requirementId), actorUserId: req.user!.userId,
        }, session);
        if (!consumed.consumed) {
          // Throw, never return a business-error response inside the transaction. The previous debit rolls back.
          throw new CandidateApplyError(402, 'ENTITLEMENT_REQUIRED', 'No active ' + entitlementType.replaceAll('_', ' ') + ' entitlements remaining.');
        }
      }

      const targetKeywords = reqSkills.map((s) => s.skillName).filter(Boolean);
      const { optimized, changeSummary, missingInfoPrompts } = buildEvidenceGroundedOptimizedResume(canonical, requirement.title, targetKeywords);
      const validation = validateResumeFactualAccuracy(canonical, optimized);
      const safeOptimized = validation.valid ? optimized : canonical;
      const origEval = evaluateResumeReadiness(canonical, requirement.title, targetKeywords);
      const optEval = evaluateResumeReadiness(safeOptimized, requirement.title, targetKeywords);

      const [application] = await JobApplication.create([{
        candidateId: candidate._id, requirementId: requirement._id,
        status: 'submitted', source: 'candidate_manual',
        applicationConsentScope: 'requirement_only', screeningStatus: 'pending_screening',
        referralSource: 'career_intelligence_apply',
        matchScore: matchEval.overallScore,
        matchExplanation: matchEval.matchingExplanation || 'Mandatory job competencies matched; awaiting recruiter screening.',
        isEligible: false,
      }], { session });
      const [versionDoc] = await OptimizedResumeVersion.create([{
        candidateId: candidate._id, userId: req.user!.userId,
        canonicalProfileVersion: Number(candidate.__v || 1),
        requestHash: computeOptimizationRequestHash({
          candidateId: candidate._id.toString(), canonicalProfileVersion: Number(candidate.__v || 1),
          targetDesignation: requirement.title, targetJdHash: String(requirementId),
        }),
        mode: 'jd_specific', targetDesignation: requirement.title, targetRequirementId: requirement._id, targetJdTitle: requirement.title,
        originalScore: origEval.score, optimizedScore: optEval.score, scoreDelta: optEval.score - origEval.score,
        originalBreakdown: origEval.breakdown, optimizedBreakdown: optEval.breakdown,
        structuredContent: safeOptimized, changeSummary, missingInfoPrompts,
        validationStatus: validation.valid ? 'passed' : 'fallback_deterministic', validationIssues: validation.issues,
        watermarkedPreviewHtml: renderWatermarkedPreviewHtml(safeOptimized), isCleanDownloadUnlocked: true,
        associatedApplicationId: application._id,
      }], { session });
      return { application, resumeVersionId: versionDoc._id, matchScore: matchEval.overallScore };
    });
    if (process.env.NODE_ENV !== 'test') ApplicationNotificationService.enqueueApplicationNotification(result.application._id.toString());
    return res.status(201).json({ success: true, ...result });
  } catch (err: any) {
    if (err instanceof CandidateApplyError) {
      return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message, ...(err.matchScore === undefined ? {} : { matchScore: err.matchScore }) });
    }
    if (err?.code === 11000) return res.status(409).json({ success: false, code: 'DUPLICATE_APPLICATION', message: 'Already applied to this job.' });
    next(err);
  }
});

export default router;
