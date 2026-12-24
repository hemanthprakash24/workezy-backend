import { Router } from 'express';
import mongoose from 'mongoose';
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
} from '../services/resumeOptimizationService.js';

const router = Router();
router.use(requireAuth);

async function loadCanonicalResumeForUser(userId: string): Promise<{ candidate: any; canonical: CanonicalResumeInput } | null> {
  const candidate = await Candidate.findOne({ userId }).lean<any>();
  if (!candidate) return null;

  const [skills, projects] = await Promise.all([
    CandidateSkill.find({ candidateId: candidate._id }).lean<any[]>(),
    CandidateProject.find({ candidateId: candidate._id }).lean<any[]>(),
  ]);

  const canonical: CanonicalResumeInput = {
    fullName: candidate.fullName || 'Candidate',
    email: candidate.email,
    phone: candidate.phone,
    location: candidate.currentLocation || candidate.location,
    summary: candidate.summary || candidate.bio || '',
    skills: Array.from(new Set((skills || []).map((s) => s.skillName).filter(Boolean))),
    experience: Array.isArray(candidate.experienceHistory)
      ? candidate.experienceHistory.map((e: any) => ({
          title: e.designation || e.title || 'Role',
          company: e.company || e.employer || 'Organization',
          duration: e.duration || `${e.startYear || ''} - ${e.endYear || 'Present'}`,
          highlights: Array.isArray(e.highlights) ? e.highlights : e.description ? [e.description] : [],
        }))
      : [],
    projects: (projects || []).map((p) => ({
      name: p.projectName || p.title || 'Project',
      technologies: Array.isArray(p.skillsUsed) ? p.skillsUsed : [],
      description: p.description || '',
    })),
    education: Array.isArray(candidate.education)
      ? candidate.education.map((ed: any) => ({
          degree: ed.degree || ed.qualification || 'Degree',
          institution: ed.institution || ed.university || 'Institution',
          year: String(ed.year || ed.graduationYear || ''),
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
    const targetDesignation = String(req.body?.targetDesignation || candidate.currentDesignation || 'Software Engineer').trim();
    const targetKeywords = Array.isArray(req.body?.targetKeywords) ? req.body.targetKeywords.map(String) : [];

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

router.post('/customize-and-apply', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { requirementId, idempotencyKey } = req.body || {};
    if (!requirementId || !mongoose.isValidObjectId(requirementId)) {
      return res.status(400).json({ success: false, message: 'Valid requirementId required.' });
    }

    const loaded = await loadCanonicalResumeForUser(req.user!.userId);
    if (!loaded) return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    const { candidate, canonical } = loaded;

    const requirement = await JobRequirement.findOne({ _id: requirementId, status: 'active' }).lean<any>();
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Active job requirement not found.' });
    }

    const alreadyApplied = await JobApplication.exists({ candidateId: candidate._id, requirementId });
    if (alreadyApplied) {
      return res.status(409).json({ success: false, code: 'DUPLICATE_APPLICATION', message: 'Already applied to this job.' });
    }

    // Check mandatory compliance using authoritative canonical profile (never tailored resume)
    const [reqSkills, candSkills, candProjects] = await Promise.all([
      JobRequirementSkill.find({ requirementId }).lean<any[]>(),
      CandidateSkill.find({ candidateId: candidate._id }).lean<any[]>(),
      CandidateProject.find({ candidateId: candidate._id }).lean<any[]>(),
    ]);

    const matchEval = MatchingEngine.evaluateCandidateInMemory(
      requirement,
      candidate,
      reqSkills as any,
      candSkills as any,
      candProjects as any
    );
    if (!matchEval.mandatoryPassed) {
      return res.status(422).json({
        success: false,
        code: 'MANDATORY_COMPETENCIES_NOT_MET',
        message: 'Canonical profile does not meet mandatory job competencies; application not submitted and no entitlement consumed.',
        matchScore: matchEval.overallScore,
      });
    }

    const effectiveKey =
      typeof idempotencyKey === 'string' && idempotencyKey.trim().length >= 8
        ? idempotencyKey.trim()
        : `apply:${candidate._id}:${requirementId}`;

    const custConsume = await EntitlementLedgerService.consumeEntitlement({
      ownerType: 'candidate',
      ownerId: candidate._id.toString(),
      entitlementType: 'jd_resume_customization',
      quantity: 1,
      idempotencyKey: `${effectiveKey}:cust`,
      action: 'jd_specific_resume_customization',
      resourceId: requirementId,
      actorUserId: req.user!.userId,
    });
    if (!custConsume.consumed) {
      return res.status(402).json({
        success: false,
        code: 'ENTITLEMENT_REQUIRED',
        message: 'No active JD customization entitlements remaining.',
      });
    }

    const appConsume = await EntitlementLedgerService.consumeEntitlement({
      ownerType: 'candidate',
      ownerId: candidate._id.toString(),
      entitlementType: 'intelligent_application',
      quantity: 1,
      idempotencyKey: `${effectiveKey}:app`,
      action: 'intelligent_job_application',
      resourceId: requirementId,
      actorUserId: req.user!.userId,
    });
    if (!appConsume.consumed) {
      return res.status(402).json({
        success: false,
        code: 'ENTITLEMENT_REQUIRED',
        message: 'No active intelligent application entitlements remaining.',
      });
    }

    const targetKeywords = reqSkills.map((s) => s.skillName).filter(Boolean);
    const { optimized, changeSummary, missingInfoPrompts } = buildEvidenceGroundedOptimizedResume(
      canonical,
      requirement.title,
      targetKeywords
    );
    const validation = validateResumeFactualAccuracy(canonical, optimized);
    const safeOptimized = validation.valid ? optimized : canonical;
    const origEval = evaluateResumeReadiness(canonical, requirement.title, targetKeywords);
    const optEval = evaluateResumeReadiness(safeOptimized, requirement.title, targetKeywords);

    const versionDoc = await OptimizedResumeVersion.create({
      candidateId: candidate._id,
      userId: req.user!.userId,
      canonicalProfileVersion: Number(candidate.__v || 1),
      requestHash: computeOptimizationRequestHash({
        candidateId: candidate._id.toString(),
        canonicalProfileVersion: Number(candidate.__v || 1),
        targetDesignation: requirement.title,
        targetJdHash: requirementId,
      }),
      mode: 'jd_specific',
      targetDesignation: requirement.title,
      targetRequirementId: requirement._id,
      targetJdTitle: requirement.title,
      originalScore: origEval.score,
      optimizedScore: optEval.score,
      scoreDelta: optEval.score - origEval.score,
      originalBreakdown: origEval.breakdown,
      optimizedBreakdown: optEval.breakdown,
      structuredContent: safeOptimized,
      changeSummary,
      missingInfoPrompts,
      validationStatus: validation.valid ? 'passed' : 'fallback_deterministic',
      validationIssues: validation.issues,
      watermarkedPreviewHtml: renderWatermarkedPreviewHtml(safeOptimized),
      isCleanDownloadUnlocked: true,
    });

    const application = await JobApplication.create({
      candidateId: candidate._id,
      requirementId: requirement._id,
      agencyId: requirement.agencyId,
      status: 'applied',
      source: 'career_intelligence_apply',
      matchScore: matchEval.overallScore,
    });

    versionDoc.associatedApplicationId = application._id;
    await versionDoc.save();

    res.status(201).json({
      success: true,
      application,
      resumeVersionId: versionDoc._id,
      matchScore: matchEval.overallScore,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
