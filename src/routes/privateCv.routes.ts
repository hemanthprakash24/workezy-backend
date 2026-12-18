import { Router } from 'express';
import { requireAuth, enforceAgencyIsolation, AuthenticatedRequest } from '../middleware/auth.js';
import { upload } from '../middleware/upload.js';
import { validateFileContent } from '../utils/fileValidation.js';
import { computeSha256 } from '../services/extractionCacheService.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { AuditLog } from '../models/AuditLog.js';
import { BillingService } from '../services/billingService.js';

const router = Router();

// All Private CV routes strictly enforce authenticated agency isolation
router.use(requireAuth, enforceAgencyIsolation);

// 1. Get Agency Screening Credit Summary
router.get('/credits', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user!.agencyId!;
    const [summary, pricing] = await Promise.all([
      ScreeningCreditService.getCreditSummary(agencyId),
      BillingService.getPricingSettings(),
    ]);
    res.json({
      success: true,
      ...summary,
      paidScreeningEnabled: Boolean(pricing.launchControls?.paidScreeningEnabled),
    });
  } catch (err) {
    next(err);
  }
});

// 2. Claim One-Time Free Trial (10 CVs)
router.post('/credits/claim-trial', async (req: AuthenticatedRequest, res, next) => {
  try {
    const lot = await ScreeningCreditService.claimFreeTrial(req.user!.agencyId!, req.user!.userId);
    res.status(201).json({
      success: true,
      message: `${lot.totalCredits} free trial screening credits added.`,
      lot,
    });
  } catch (err: any) {
    if (err?.message?.includes('already been claimed')) {
      return res.status(409).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 3. Upload Individual or Multiple Private CVs (PDF/DOCX only; ZIP excluded from MVP)
router.post('/upload', upload.array('files', 20), async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user!.agencyId!;
    const userId = req.user!.userId;
    const files = (req.files as Express.Multer.File[]) || [];

    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'Please attach at least one PDF or DOCX resume.' });
    }

    const storage = StorageServiceFactory.getStorageService();
    const results: Array<{
      fileName: string;
      status: 'extracted' | 'duplicate' | 'failed' | 'insufficient_credits';
      candidateId?: string;
      creditConsumed: boolean;
      message: string;
    }> = [];

    for (const file of files) {
      const validation = await validateFileContent(file.buffer, file.originalname, file.mimetype);
      if (!validation.isValid) {
        results.push({
          fileName: file.originalname,
          status: 'failed',
          creditConsumed: false,
          message: validation.error || 'Unsupported or invalid file.',
        });
        continue;
      }

      const fileHash = computeSha256(file.buffer);
      // Tenant-isolated duplicate detection (never queries public Candidate or other agencies)
      const existing = await PrivateAgencyCandidate.findOne({ agencyId, sourceFileHash: fileHash });
      if (existing && existing.extractionStatus !== 'failed') {
        results.push({
          fileName: file.originalname,
          status: 'duplicate',
          candidateId: existing._id.toString(),
          creditConsumed: false,
          message: 'Already present in your private agency CV pool (0 credits charged).',
        });
        continue;
      }

      const idempotencyKey = `privcv:${agencyId}:${fileHash}`;
      let reservation: any = null;
      try {
        reservation = await ScreeningCreditService.reserveCredit(agencyId, idempotencyKey, 'private_cv', fileHash);
      } catch (creditErr: any) {
        results.push({
          fileName: file.originalname,
          status: 'insufficient_credits',
          creditConsumed: false,
          message: creditErr?.message || 'Insufficient screening credits.',
        });
        continue;
      }

      try {
        const storageRes = await storage.uploadFile(
          file.buffer,
          file.originalname,
          file.mimetype,
          `private-cvs/${agencyId}`
        );

        const rawText = await ResumeParserService.extractRawText(file.buffer, file.mimetype, file.originalname);
        const tenantCacheScope = `agency:${agencyId}`;
        const parsed = await ResumeParserService.parseResumeIntelligence(rawText, {
          tenantScope: tenantCacheScope,
          fileHash,
        });

        if (!parsed || (!parsed.fullName && (!parsed.skills || parsed.skills.length === 0))) {
          throw new Error('Resume extraction did not produce usable structured data.');
        }

        const fullName = parsed.fullName || file.originalname.replace(/\.[^.]+$/, '');
        const skills = Array.isArray(parsed.skills)
          ? parsed.skills.map((s: any) => ({
              skillName: String(s.skillName || '').trim(),
              category: s.category || 'general',
              evidenceStrength: s.evidenceStrength || 'partial',
              yearsExperience: typeof s.yearsExperience === 'number' ? s.yearsExperience : undefined,
            })).filter((s: any) => s.skillName)
          : [];
        const projects = Array.isArray(parsed.projects)
          ? parsed.projects.map((p: any) => ({
              projectName: String(p.projectName || 'Project').trim(),
              companyName: p.companyName,
              isCurrentProject: Boolean(p.isCurrentProject),
              role: p.role,
              skillsUsed: Array.isArray(p.skillsUsed) ? p.skillsUsed : [],
            }))
          : [];

        const doc = existing
          ? await PrivateAgencyCandidate.findOneAndUpdate(
              { _id: existing._id, agencyId },
              {
                $set: {
                  fullName,
                  email: parsed.email,
                  phone: parsed.phone,
                  currentTitle: parsed.currentTitle,
                  totalExperienceYears: Number(parsed.totalExperienceYears ?? 0),
                  currentCity: parsed.currentCity,
                  summary: parsed.summary,
                  skills,
                  projects,
                  resumeIntelligence: parsed.intelligence || undefined,
                  internalStoragePath: storageRes.storagePath,
                  storageType: storageRes.storageType === 'local' ? 'local' : 's3',
                  fileSizeBytes: file.size,
                  extractionStatus: (parsed as any)?.extractionStatus || 'verified',
                  extractionError: undefined,
                },
              },
              { new: true }
            )
          : await PrivateAgencyCandidate.create({
              agencyId,
              uploadedByUserId: userId,
              fullName,
              email: parsed.email,
              phone: parsed.phone,
              currentTitle: parsed.currentTitle,
              totalExperienceYears: Number(parsed.totalExperienceYears ?? 0),
              currentCity: parsed.currentCity,
              summary: parsed.summary,
              skills,
              projects,
              resumeIntelligence: parsed.intelligence || undefined,
              sourceFileHash: fileHash,
              originalFileName: file.originalname,
              mimeType: file.mimetype,
              internalStoragePath: storageRes.storagePath,
              storageType: storageRes.storageType === 'local' ? 'local' : 's3',
              fileSizeBytes: file.size,
              extractionStatus: (parsed as any)?.extractionStatus || 'verified',
            });

        await ScreeningCreditService.consumeReservation(idempotencyKey, doc!._id.toString());
        results.push({
          fileName: file.originalname,
          status: 'extracted',
          candidateId: doc!._id.toString(),
          creditConsumed: true,
          message: 'Resume extracted into private agency pool.',
        });
      } catch (procErr: any) {
        await ScreeningCreditService.releaseReservation(idempotencyKey);
        results.push({
          fileName: file.originalname,
          status: 'failed',
          creditConsumed: false,
          message: procErr?.message || 'Extraction failed; reserved credit released.',
        });
      }
    }

    res.status(200).json({ success: true, results });
  } catch (err) {
    next(err);
  }
});

// 4. List Private Agency CVs (Strictly tenant-isolated)
router.get('/', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user!.agencyId!;
    const { status, search } = req.query;
    const query: any = { agencyId };
    if (status && typeof status === 'string') query.extractionStatus = status;
    if (search && typeof search === 'string' && search.trim()) {
      const rx = new RegExp(search.trim(), 'i');
      query.$or = [{ fullName: rx }, { currentTitle: rx }, { originalFileName: rx }];
    }
    const candidates = await PrivateAgencyCandidate.find(query).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ success: true, candidates });
  } catch (err) {
    next(err);
  }
});

// 5. Match Private Agency CVs Only Against a Requirement (Zero LLM, Zero Reveal Fees)
router.post('/match/:requirementId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user!.agencyId!;
    const requirement = await JobRequirement.findOne({ _id: req.params.requirementId, agencyId }).lean();
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }

    const reqSkills = await JobRequirementSkill.find({ requirementId: requirement._id }).lean();
    const privatePool = await PrivateAgencyCandidate.find({
      agencyId,
      extractionStatus: { $in: ['verified', 'needs_review', 'degraded'] },
    }).lean();

    const evaluated = privatePool.map((cand: any) => {
      const evalRes = MatchingEngine.evaluateCandidateInMemory(
        requirement as any,
        cand,
        reqSkills as any,
        cand.skills || []
      );
      return {
        candidateId: cand._id,
        fullName: cand.fullName,
        email: cand.email,
        phone: cand.phone,
        currentTitle: cand.currentTitle,
        totalExperienceYears: cand.totalExperienceYears,
        currentCity: cand.currentCity,
        originalFileName: cand.originalFileName,
        recruiterStatus: cand.recruiterStatus,
        overallScore: evalRes.overallScore,
        scoreCategory: evalRes.scoreCategory,
        mandatoryPassed: evalRes.mandatoryPassed,
        skillMatches: evalRes.skillMatches,
        matchingExplanation: evalRes.matchingExplanation,
      };
    });

    evaluated.sort((a, b) => b.overallScore - a.overallScore);
    res.json({
      success: true,
      totalEvaluated: evaluated.length,
      distribution: {
        tier80Plus: evaluated.filter((e) => e.scoreCategory === '80_plus').length,
        tier70To79: evaluated.filter((e) => e.scoreCategory === '70_to_79').length,
        tier50To69: evaluated.filter((e) => e.scoreCategory === '50_to_69').length,
        tierBelow50: evaluated.filter((e) => e.scoreCategory === 'below_50').length,
      },
      matches: evaluated,
    });
  } catch (err) {
    next(err);
  }
});

// 6. Shortlist / Reject Private CV
router.patch('/:id/status', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { recruiterStatus, notes } = req.body;
    if (!['none', 'shortlisted', 'rejected'].includes(recruiterStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid status.' });
    }
    const updated = await PrivateAgencyCandidate.findOneAndUpdate(
      { _id: req.params.id, agencyId: req.user!.agencyId! },
      { $set: { recruiterStatus, ...(notes !== undefined ? { notes } : {}) } },
      { new: true }
    );
    if (!updated) return res.status(404).json({ success: false, message: 'Private CV not found.' });
    res.json({ success: true, candidate: updated });
  } catch (err) {
    next(err);
  }
});

// 7. Download Authorized Private CV (0 reveal fees, 180s presigned URL)
router.get('/:id/download', async (req: AuthenticatedRequest, res, next) => {
  try {
    const cand = await PrivateAgencyCandidate.findOne({ _id: req.params.id, agencyId: req.user!.agencyId! }).lean();
    if (!cand || !cand.internalStoragePath) {
      return res.status(404).json({ success: false, message: 'Private CV file not found.' });
    }
    const storage = StorageServiceFactory.getStorageService();
    const ttlSec = Math.min(300, Math.max(120, Number(process.env.RESUME_PRESIGNED_TTL_SEC) || 180));
    const downloadUrl = await storage.getDownloadUrl(cand.internalStoragePath, cand.originalFileName, ttlSec);
    res.json({ success: true, downloadUrl, fileName: cand.originalFileName });
  } catch (err) {
    next(err);
  }
});

// 8. Delete Private CV + Storage Cleanup
router.delete('/:id', async (req: AuthenticatedRequest, res, next) => {
  try {
    const cand = await PrivateAgencyCandidate.findOneAndDelete({
      _id: req.params.id,
      agencyId: req.user!.agencyId!,
    }).lean();
    if (!cand) return res.status(404).json({ success: false, message: 'Private CV not found.' });

    if (cand.internalStoragePath) {
      const storage = StorageServiceFactory.getStorageService();
      await storage.deleteFile(cand.internalStoragePath).catch(() => {});
    }

    await AuditLog.create({
      userId: req.user!.userId,
      userRole: req.user!.role,
      action: 'DELETE_PRIVATE_AGENCY_CV',
      entityType: 'PrivateAgencyCandidate',
      entityId: String(cand._id),
      details: { agencyId: req.user!.agencyId },
    });

    res.json({ success: true, message: 'Private CV permanently deleted.' });
  } catch (err) {
    next(err);
  }
});

// 9. Retry Failed Private CV Extraction (0 extra charges if already reserved/failed)
router.post('/:id/retry', async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user!.agencyId!;
    const cand = await PrivateAgencyCandidate.findOne({ _id: req.params.id, agencyId });
    if (!cand) return res.status(404).json({ success: false, message: 'Private CV not found.' });
    if (cand.extractionStatus !== 'failed') {
      return res.json({ success: true, message: 'CV is already extracted.', candidate: cand });
    }
    if (!cand.internalStoragePath) {
      return res.status(400).json({ success: false, message: 'Original file missing; please re-upload.' });
    }

    const idempotencyKey = `privcv:${agencyId}:${cand.sourceFileHash}:retry`;
    await ScreeningCreditService.reserveCredit(agencyId, idempotencyKey, 'private_cv', cand.sourceFileHash);
    try {
      const storage = StorageServiceFactory.getStorageService();
      const buffer = await (storage as any).getFileBuffer(cand.internalStoragePath);
      const rawText = await ResumeParserService.extractRawText(buffer, cand.mimeType, cand.originalFileName);
      const parsed = await ResumeParserService.parseResumeIntelligence(rawText, {
        tenantScope: `agency:${agencyId}`,
        fileHash: cand.sourceFileHash,
      });
      if (!parsed || (!parsed.fullName && (!parsed.skills || parsed.skills.length === 0))) {
        throw new Error('Retry extraction did not produce usable structured data.');
      }
      cand.fullName = parsed.fullName || cand.fullName;
      cand.email = parsed.email || cand.email;
      cand.phone = parsed.phone || cand.phone;
      cand.currentTitle = parsed.currentTitle || cand.currentTitle;
      cand.totalExperienceYears = Number(parsed.totalExperienceYears ?? cand.totalExperienceYears ?? 0);
      cand.currentCity = parsed.currentCity || cand.currentCity;
      cand.summary = parsed.summary || cand.summary;
      cand.skills = Array.isArray(parsed.skills)
        ? parsed.skills.map((s: any) => ({
            skillName: String(s.skillName || '').trim(),
            category: s.category || 'general',
            evidenceStrength: s.evidenceStrength || 'partial',
            yearsExperience: typeof s.yearsExperience === 'number' ? s.yearsExperience : undefined,
          })).filter((s: any) => s.skillName)
        : [];
      cand.extractionStatus = (parsed as any).extractionStatus || 'verified';
      cand.extractionError = undefined;
      await cand.save();
      await ScreeningCreditService.consumeReservation(idempotencyKey, cand._id.toString());
      res.json({ success: true, message: 'Private CV extraction retried successfully.', candidate: cand });
    } catch (retryErr: any) {
      await ScreeningCreditService.releaseReservation(idempotencyKey);
      cand.extractionError = retryErr?.message || 'Retry failed';
      await cand.save();
      return res.status(422).json({ success: false, message: cand.extractionError });
    }
  } catch (err) {
    next(err);
  }
});

export default router;
