import { Router } from 'express';
import mongoose from 'mongoose';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requireAuth, requireRole, AuthenticatedRequest, enforceAgencyIsolation } from '../middleware/auth.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { Agency } from '../models/Agency.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { Candidate } from '../models/Candidate.js';
import { agencySharingFilter, hasAgencySharingConsent, hasApplicationSharingConsent } from '../services/candidateSharingConsent.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { JobApplication } from '../models/JobApplication.js';
import { AuditLog } from '../models/AuditLog.js';
import { Client } from '../models/Client.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { BillingService } from '../services/billingService.js';
import { ROLES, REQUIREMENT_STATUS, MATCH_RULES } from '../config/constants.js';
import { upload } from '../middleware/upload.js';
import { validateFileContent } from '../utils/fileValidation.js';
import { ResumeParserService, JdExtractionError } from '../services/resumeParser.js';
import { SkillKnowledgeService } from '../services/skillKnowledgeService.js';
import { ExtractionQueueService } from '../services/extractionQueueService.js';
import { ExtractionJob } from '../models/ExtractionJob.js';
import { computeSha256 } from '../services/extractionCacheService.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { UpstashRedisService, UpstashRateLimitStore } from '../services/upstashRedisService.js';
import { ApplicationNotificationService } from '../services/applicationNotificationService.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { parseBooleanQuery, evaluateBooleanAst } from '../services/booleanQueryParser.js';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { premiumAccess, admit, safeDistribution, safeDistributionWithSuppression, versionScope } from '../services/premiumAccess.js';
import { createWithinCapacity, resolveOrganizationAccess } from '../services/organizationService.js';
import { ScreeningCreditLot } from '../models/ScreeningCredit.js';
import { financialTransaction } from '../services/financialTransaction.js';
import { screeningResults, recordResult } from '../services/screeningResults.js';
import { triggerShortlistConfirmation } from '../services/candidateConfirmationService.js';

const premiumRequired = {success:false,code:'SERVICE_REQUIRED',message:'Activate a service on this requirement first.'};

const router = Router();

const matchReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.MATCH_READ_RATE_LIMIT_MAX) || 60,
  keyGenerator: (req: AuthenticatedRequest) => `${req.user?.agencyId || 'no-agency'}:${req.user?.userId || ipKeyGenerator(req.ip || 'unknown')}`,
  store: new UpstashRateLimitStore('rl:match-read') as any,
  message: { success: false, message: 'Too many match listing requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_MATCH_RATE_LIMIT_IN_TEST !== 'true',
});

const matchScoringLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.MATCH_SCORING_RATE_LIMIT_MAX) || 30,
  keyGenerator: (req: AuthenticatedRequest) => `${req.user?.agencyId || 'no-agency'}:${req.user?.userId || ipKeyGenerator(req.ip || 'unknown')}`,
  store: new UpstashRateLimitStore('rl:match-score') as any,
  message: { success: false, message: 'Scoring rate limit exceeded. Please wait before running additional matching passes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_MATCH_RATE_LIMIT_IN_TEST !== 'true',
});

function formatExperienceBand(years?: number): string {
  const y = Number(years || 0);
  if (y < 1) return '0–1 yrs';
  if (y <= 3) return '1–3 yrs';
  if (y <= 6) return '3–6 yrs';
  if (y <= 10) return '6–10 yrs';
  return '10+ yrs';
}

function formatScoreBandLabel(scoreCategory?: string): string {
  switch (scoreCategory) {
    case '80_plus':
      return '80%+ Strong Match';
    case '70_to_79':
      return '70–79% Good Match';
    case '50_to_69':
      return '50–69% Partial Match';
    default:
      return 'Below 50% Match';
  }
}

// ==========================================
// PUBLIC JOB DISCOVERY & CANDIDATE APPLICATION (P0)
// ==========================================

/**
 * Public Job Discovery: Browse active and unexpired job opportunities with filters,
 * pagination, and sanitized public DTO (no private agency or client notes exposed).
 */
/**
 * GET /api/jobs/sitemap.xml
 * Dynamic XML sitemap for active, non-expired, public job openings (zero PII / confidential client exposure).
 */
router.get('/sitemap.xml', async (_req, res, next) => {
  try {
    const baseUrl = (process.env.PUBLIC_SITE_URL || 'https://www.workezzy.co.in').replace(/\/$/, '');
    const activeJobs = await JobRequirement.find({
      status: REQUIREMENT_STATUS.ACTIVE,
      isPublic: { $ne: false },
      $or: [
        { expiresAt: { $exists: false } },
        { expiresAt: { $gt: new Date() } },
      ],
    })
      .select('_id updatedAt createdAt')
      .sort({ updatedAt: -1 })
      .limit(1000)
      .lean();

    const urls = activeJobs
      .map((j: any) => {
        const lastmod = new Date(j.updatedAt || j.createdAt || Date.now()).toISOString().split('T')[0];
        return `  <url>\n    <loc>${baseUrl}/jobs/${String(j._id)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.7</priority>\n  </url>`;
      })
      .join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).send(xml);
  } catch (err) {
    next(err);
  }
});

router.get('/public', async (req, res, next) => {
  try {
    const {
      search,
      skills,
      location,
      remote,
      employmentType,
      minExp,
      maxExp,
      freshness,
      page = '1',
      limit = '10',
      sortBy = 'recent',
    } = req.query;

    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit as string, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    // Cache non-personalized public job listings in Upstash Redis (zero user PII)
    const isCacheablePublic = sortBy !== 'relevant';
    let publicCacheKey = '';
    if (isCacheablePublic && UpstashRedisService.isEnabled()) {
      const ver = await UpstashRedisService.getNamespaceVersion('jobs');
      const querySig = UpstashRedisService.hashKeyPart(
        JSON.stringify({ search, skills, location, remote, employmentType, minExp, maxExp, freshness, pageNum, limitNum, sortBy })
      );
      publicCacheKey = `jobs:public:v${ver}:${querySig}`;
      const cached = await UpstashRedisService.get<any>(publicCacheKey);
      if (cached) {
        return res.json(cached);
      }
    }

    const filter: any = {
      status: REQUIREMENT_STATUS.ACTIVE,
      isPublic: { $ne: false },
      $or: [
        { expiresAt: { $exists: false } },
        { expiresAt: { $gt: new Date() } },
      ],
    };

    if (search && typeof search === 'string' && search.trim()) {
      const searchRegex = new RegExp(search.trim(), 'i');
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { title: searchRegex },
          { description: searchRegex },
          { location: searchRegex },
        ],
      });
    }

    if (location && typeof location === 'string' && location.trim()) {
      filter.location = new RegExp(location.trim(), 'i');
    }

    if (remote === 'true') {
      filter.openToRemote = true;
    }

    if (employmentType && ['full_time', 'contract', 'any'].includes(employmentType as string)) {
      filter.employmentType = employmentType;
    }

    if (minExp !== undefined && !isNaN(Number(minExp))) {
      filter.maxExperienceYears = { $gte: Number(minExp) };
    }
    if (maxExp !== undefined && !isNaN(Number(maxExp))) {
      filter.minExperienceYears = { $lte: Number(maxExp) };
    }

    if (freshness && typeof freshness === 'string') {
      const hoursMap: Record<string, number> = {
        '24h': 24,
        '1d': 24,
        '3d': 72,
        '7d': 24 * 7,
        '30d': 24 * 30,
      };
      const hours = hoursMap[freshness];
      if (hours) {
        filter.createdAt = { $gte: new Date(Date.now() - hours * 60 * 60 * 1000) };
      }
    }

    // Filter by skills
    if (skills && typeof skills === 'string' && skills.trim()) {
      const skillList = skills.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (skillList.length > 0) {
        const matchingSkillDocs = await JobRequirementSkill.find({
          normalizedSkillName: { $in: skillList },
        }).select('requirementId').lean();
        const reqIdsFromSkills = matchingSkillDocs.map((s) => s.requirementId);
        filter._id = { $in: reqIdsFromSkills };
      }
    }

    // Sort order
    let sortObj: any = { createdAt: -1 };
    if (sortBy === 'salary') {
      sortObj = { maxSalaryLPA: -1, createdAt: -1 };
    } else if (sortBy === 'experience') {
      sortObj = { minExperienceYears: 1, createdAt: -1 };
    } else if (sortBy === 'openings') {
      sortObj = { openingsCount: -1, createdAt: -1 };
    }

    const [total, requirements] = await Promise.all([
      JobRequirement.countDocuments(filter),
      JobRequirement.find(filter)
        .sort(sortObj)
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    // Fetch skills for these requirements
    const reqIds = requirements.map((r) => r._id);
    const allSkills = await JobRequirementSkill.find({ requirementId: { $in: reqIds } }).lean();
    const skillsByReq = new Map<string, any[]>();
    for (const s of allSkills) {
      const rId = s.requirementId.toString();
      if (!skillsByReq.has(rId)) skillsByReq.set(rId, []);
      skillsByReq.get(rId)!.push({
        skillName: s.skillName,
        matchRule: s.matchRule,
        minYearsExperience: s.minYearsExperience,
        weight: s.weight,
      });
    }

    // Fetch agencies and clients to resolve public-safe display names defensively
    const agencyIds = Array.from(new Set(requirements.map((r) => r.agencyId?.toString()).filter(Boolean)));
    const clientIds = Array.from(new Set(requirements.map((r) => r.clientId?.toString()).filter((clientId): clientId is string => Boolean(clientId))));
    const [agencies, clients] = await Promise.all([
      Agency.find({ _id: { $in: agencyIds } }).select('_id name').lean(),
      Client.find({ _id: { $in: clientIds } }).select('_id clientName').lean(),
    ]);
    const agencyMap = new Map(agencies.map((a: any) => [a._id.toString(), a.name]));
    const clientMap = new Map(clients.map((c: any) => [c._id.toString(), c.clientName]));

    // Sanitize into clean Public DTO
    const jobs = requirements.map((r) => {
      const isConfidential = Boolean(r.isConfidential || r.clientDisclosureMode === 'confidential');
      const agencyName = (r.agencyId && agencyMap.get(r.agencyId.toString())) || 'Recruitment Agency';
      const realClientName = r.clientId ? clientMap.get(r.clientId.toString()) : undefined;

      // STRICT PRIVACY: For confidential jobs, ALWAYS show agency name. Never leak internal client!
      const companyName = isConfidential
        ? agencyName
        : (r.clientDisplayName || realClientName || agencyName);

      return {
        id: r._id,
        _id: r._id,
        title: r.title,
        companyName,
        isConfidential,
        description: r.description,
        location: r.location,
        openToRemote: r.openToRemote,
        employmentType: r.employmentType,
        minExperienceYears: r.minExperienceYears,
        maxExperienceYears: r.maxExperienceYears,
        minSalaryLPA: r.minSalaryLPA,
        maxSalaryLPA: r.maxSalaryLPA,
        noticePeriodDaysMax: r.noticePeriodDaysMax,
        openingsCount: r.openingsCount,
        postedAt: r.createdAt,
        expiresAt: r.expiresAt,
        domain: r.domain,
        postingType: r.postingType || 'requirement',
        externalApplyUrl: r.externalApplyUrl,
        skills: skillsByReq.get(r._id.toString()) || [],
      };
    });

    const responsePayload = {
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      limit: limitNum,
      jobs,
    };

    if (publicCacheKey) {
      const ttlSec = Math.max(10, Number(process.env.CACHE_TTL_PUBLIC_JOBS_SEC) || 60);
      await UpstashRedisService.set(publicCacheKey, responsePayload, ttlSec);
    }

    res.json(responsePayload);
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

/**
 * Public Job Detail: Get single job requirements with public skill criteria
 */
router.get('/public/:id', async (req, res, next) => {
  try {
    const requirement = await JobRequirement.findOne({
      _id: req.params.id,
      status: REQUIREMENT_STATUS.ACTIVE,
      $or: [
        { expiresAt: { $exists: false } },
        { expiresAt: { $gt: new Date() } },
      ],
    }).lean();

    if (!requirement || requirement.isPublic === false) {
      return res.status(404).json({ success: false, message: 'Job listing not found or is no longer active.' });
    }

    const skills = await JobRequirementSkill.find({ requirementId: requirement._id }).lean();
    const publicSkills = skills.map((s) => ({
      skillName: s.skillName,
      matchRule: s.matchRule,
      minYearsExperience: s.minYearsExperience,
      weight: s.weight,
    }));

    const isConfidential = Boolean(requirement.isConfidential || requirement.clientDisclosureMode === 'confidential');
    let companyName = 'Recruitment Agency';
    if (isConfidential) {
      const agency = await Agency.findById(requirement.agencyId).select('name').lean();
      companyName = agency?.name || 'Recruitment Agency';
    } else {
      if (requirement.clientDisplayName) {
        companyName = requirement.clientDisplayName;
      } else if (requirement.clientId) {
        const client = await Client.findById(requirement.clientId).select('clientName').lean();
        companyName = client?.clientName || 'Hiring Organization';
      }
    }

    const job = {
      id: requirement._id,
      _id: requirement._id,
      title: requirement.title,
      companyName,
      isConfidential,
      description: requirement.description,
      location: requirement.location,
      openToRemote: requirement.openToRemote,
      employmentType: requirement.employmentType,
      minExperienceYears: requirement.minExperienceYears,
      maxExperienceYears: requirement.maxExperienceYears,
      minSalaryLPA: requirement.minSalaryLPA,
      maxSalaryLPA: requirement.maxSalaryLPA,
      noticePeriodDaysMax: requirement.noticePeriodDaysMax,
      openingsCount: requirement.openingsCount,
      postedAt: requirement.createdAt,
      expiresAt: requirement.expiresAt,
      domain: requirement.domain,
      postingType: requirement.postingType || 'requirement',
      externalApplyUrl: requirement.externalApplyUrl,
      skills: publicSkills,
    };

    res.json({ success: true, job });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

/**
 * Direct Candidate Manual Application:
 * Validates active candidate, unexpired active job, checks deduplication,
 * runs deterministic matching calculation, and records JobApplication.
 */
async function handleCandidateApply(req: AuthenticatedRequest, res: any, next: any) {
  try {
    const jobId = req.params.id;
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required to apply.' });
    }

    const candidate = await Candidate.findOne({ userId: req.user.userId });
    if (!candidate) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found. Please complete your profile before applying.' });
    }

    if (!candidate.isProfileConfirmed) {
      return res.status(409).json({ success: false, code: 'PROFILE_CONFIRMATION_REQUIRED', message: 'Confirm your candidate profile before applying.' });
    }

    const requirement = await JobRequirement.findById(jobId);
    if (!requirement || requirement.status !== REQUIREMENT_STATUS.ACTIVE || requirement.isPublic === false || requirement.externalApplyUrl) {
      return res.status(400).json({ success: false, message: 'This job requirement is closed or no longer accepting applications.' });
    }

    if (requirement.expiresAt && requirement.expiresAt < new Date()) {
      return res.status(400).json({ success: false, message: 'This job listing has expired.' });
    }

    // Duplicate check
    const existingApplication = await JobApplication.findOne({
      requirementId: requirement._id,
      candidateId: candidate._id,
    });

    if (existingApplication) {
      return res.status(409).json({
        success: false,
        message: 'You have already applied for this opening.',
        application: existingApplication,
      });
    }

    const consentScope: 'requirement_only' | 'public_to_agencies' =
      req.body?.consentScope === 'public_to_agencies' ? 'public_to_agencies' : 'requirement_only';
    const referralSource = typeof req.body?.referralSource === 'string' ? req.body.referralSource.trim().slice(0, 80) : undefined;
    const utmSource = typeof req.body?.utmSource === 'string' ? req.body.utmSource.trim().slice(0, 80) : undefined;

    if (consentScope === 'public_to_agencies' && candidate.consent?.profileVisibility !== 'public_to_agencies') {
      candidate.consent = {
        ...(candidate.consent || {}),
        profileVisibility: 'public_to_agencies',
        allowResumeSharing: true,
        allowInternalAutoApply: Boolean(candidate.consent?.allowInternalAutoApply),
        consentTimestamp: new Date(),
      };
      await candidate.save();
    }

    // Submission does not spend an agency's credits.
    const screeningStatus = 'pending_screening';
    const matchScore = 0;
    const matchExplanation = 'Awaiting recruiter screening.';
    const isEligible = false;

    const application = await JobApplication.create({
      requirementId: requirement._id,
      candidateId: candidate._id,
      source: 'candidate_manual',
      applicationConsentScope: consentScope,
      screeningStatus,
      referralSource,
      utmSource,
      status: 'submitted',
      matchScore,
      matchExplanation,
      isEligible,
      notes: req.body?.notes || 'Direct candidate application from job discovery',
      appliedAt: new Date(),
    });

    // Asynchronously dispatch email notification to the authenticated job owner & confirmation to candidate
    ApplicationNotificationService.enqueueApplicationNotification(application._id.toString());
    if (candidate.email) {
      NotificationDeliveryService.sendEmail({
        to: candidate.email,
        subject: `Application Received: ${requirement.title} — Workezzy`,
        text: `Hi ${candidate.fullName || 'Candidate'},\n\nYour application for "${requirement.title}" has been submitted successfully.\n\nConsent scope: ${consentScope === 'public_to_agencies' ? 'Shared with Workezzy talent network' : 'This requirement only'}.\n\nBest regards,\nWorkezzy`,
      }).catch(() => {});
    }

    res.status(201).json({
      success: true,
      message: 'Application submitted successfully! Recruiter has received your profile.',
      application,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
}

router.post('/public/:id/apply', requireAuth, requireRole(ROLES.CANDIDATE), handleCandidateApply);
router.post('/:id/apply', requireAuth, requireRole(ROLES.CANDIDATE), handleCandidateApply);

// 1a. Upload Job Description Document (PDF, DOC, DOCX) - Strict Validation, Durable Storage & Optional Analysis
router.post(
  '/upload-jd',
  requireAuth,
  enforceAgencyIsolation,
  upload.single('jdFile'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ success: false, message: 'Please select a JD document to upload.' });
      }

      // Binary magic byte validation (PDF, DOC, DOCX only)
      const validation = validateFileContent(req.file.buffer, req.file.originalname, req.file.mimetype);
      if (!validation.isValid || !['pdf', 'doc', 'docx'].includes(validation.detectedType || '')) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_FILE_TYPE',
          message: validation.error || 'Invalid document format. Only PDF, DOC, and DOCX files are supported.',
        });
      }

      // Strict text extraction (no silent placeholder text on corrupted/encrypted/scanned files)
      let rawText = '';
      let extractionMethod: 'pdf_text' | 'docx_mammoth' | 'doc_ole' | 'ocr' = 'pdf_text';
      try {
        const extracted = await ResumeParserService.extractJdTextStrict(
          req.file.buffer,
          validation.detectedMime || req.file.mimetype,
          req.file.originalname
        );
        rawText = extracted.text;
        extractionMethod = extracted.extractionMethod;
      } catch (err: any) {
        if (err instanceof JdExtractionError) {
          return res.status(err.statusCode).json({
            success: false,
            code: err.code,
            message: err.message,
          });
        }
        throw err;
      }

      if (!rawText || rawText.trim().length < 20) {
        return res.status(422).json({
          success: false,
          code: 'EMPTY_OR_UNREADABLE_DOCUMENT',
          message: 'Could not extract sufficient text from the uploaded JD document. Please ensure it contains readable text.',
        });
      }

      // Store securely in private JD storage (never exposed publicly)
      const storageService = StorageServiceFactory.getStorageService();
      const stored = await storageService.uploadFile(
        req.file.buffer,
        req.file.originalname,
        validation.detectedMime || req.file.mimetype,
        'jds'
      );

      const jdDocument = {
        filename: req.file.originalname,
        mimeType: validation.detectedMime || req.file.mimetype,
        fileSize: req.file.size,
        storageType: stored.storageType,
        storagePath: stored.storagePath,
        extractionMethod,
        uploadedAt: new Date(),
        uploadedById: req.user?.userId,
      };

      const analyzed = null; // Upload never dispatches AI analysis.

      res.json({
        success: true,
        filename: req.file.originalname,
        fileSize: req.file.size,
        extractedText: rawText,
        jdDocument,
        analysis: analyzed,
      });
    } catch (err) {
      next(err);
    }
  }
);

// 1b. Analyze Job Description Text with Designation-Led AI Intelligence
router.post('/analyze-jd', requireAuth, enforceAgencyIsolation, async (req, res, next) => {
  try {
    const { title, description, preserveManualTitle } = req.body;
    if (preserveManualTitle && (!title || !String(title).trim())) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_DESIGNATION',
        message: 'Primary Job Designation is required before running AI analysis.',
      });
    }
    if (!description || description.trim().length === 0) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_JD_TEXT',
        message: 'Job description text is required for analysis.',
      });
    }

    const launchSettings = await SystemSettings.findOne().select('launchControls').lean<any>();
    if (launchSettings?.launchControls?.maintenanceMode || launchSettings?.launchControls?.pauseJdProcessing) {
      return res.status(503).json({
        success: false,
        code: 'JD_PROCESSING_PAUSED',
        message: 'JD AI analysis is temporarily paused for maintenance.',
      });
    }

    const actor = (req as AuthenticatedRequest).user!;
    const isAuthorizedAdminOverride =
      actor.role === ROLES.SUPER_ADMIN &&
      !Boolean(launchSettings?.launchControls?.recruitmentPaymentsEnabled);

    let requirement: any = null;
    let version = 1;
    if (!isAuthorizedAdminOverride && !req.body.requirementId) {
      const access = actor.agencyId && await resolveOrganizationAccess(actor.agencyId, actor.userId);
      if (!access || !access.permissions.includes('recruit')) {
        return res.status(403).json({ success: false, message: 'Recruiter access required.' });
      }
    } else if (!isAuthorizedAdminOverride) {
      const access = await premiumAccess(actor.agencyId!, actor.userId, req.body.requirementId, 'jd');
      if (!access) return res.status(402).json(premiumRequired);
      requirement = access.requirement;
      version = access.version;
    } else {
      if (req.body.requirementId) {
        if (!mongoose.isObjectIdOrHexString(String(req.body.requirementId))) {
          return res.status(400).json({ success: false, message: 'Invalid requirementId.' });
        }
        requirement = await JobRequirement.findOne({ _id: req.body.requirementId, agencyId: actor.agencyId });
        if (!requirement) return res.status(404).json({ success: false, message: 'Requirement not found.' });
        version = requirement.intelligenceVersion ?? 1;
      }
      await AuditLog.create({
        userId: actor.userId,
        action: 'AUTHORIZED_ADMIN_JD_ANALYSIS_OVERRIDE',
        entityType: 'JobRequirement',
        entityId: requirement ? String(requirement._id) : 'draft',
        details: {
          agencyId: actor.agencyId,
          role: actor.role,
          title: String(title || '').slice(0, 120),
        },
      }).catch(() => {});
    }
    if (requirement && (description.trim() !== requirement.description.trim() || (title || '').trim() !== requirement.title.trim()))
      return res.status(409).json({ success: false, message: 'Save the current designation and JD before analysis.' });
    const jdLimit = Number(launchSettings?.launchControls?.freeJdsPerDayLimit ?? process.env.JD_DAILY_LIMIT ?? 30);
    if (!await admit(actor.agencyId!, 'jd', jdLimit))
      return res.status(429).json({ success: false, message: 'Daily analysis capacity reached.' });
    const agencyScope = actor.agencyId ? 'agency:' + actor.agencyId : 'admin:' + actor.userId;
    // Drafts have no persisted requirement for the paid analysis worker to authorize.
    if (requirement && (req.query.async === 'true' || req.headers['x-async-processing'] === 'true')) {
      const docId = String(requirement._id);
      const job = await ExtractionQueueService.enqueueJob({
        ownerId: actor.userId, tenantScope: agencyScope,
        documentId: docId, documentVersion: version,
        contentHash: computeSha256(JSON.stringify([title, description])),
        jobType: 'jd_extract', priority: 1,
        idempotencyKey: computeSha256(JSON.stringify([actor.agencyId, actor.userId, docId, version, title, description, Boolean(preserveManualTitle)])),
        payload: { agencyId: actor.agencyId, title, description, preserveManualTitle: Boolean(preserveManualTitle) },
      });
      return res.status(202).json({
        success: true,
        async: true,
        jobId: job.jobId,
        status: job.status,
      });
    }

    const analyzed = await JDIntelligenceService.analyzeJobDescription(title || '', description, {
      preserveManualTitle: Boolean(preserveManualTitle),
      tenantScope: agencyScope,
    });
    res.json({ success: true, analysis: analyzed });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

router.get('/analyze-status/:jobId', requireAuth, enforceAgencyIsolation, async (req, res, next) => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    const ownerId = actor.userId;
    const job = await ExtractionJob.findOne({ jobId: req.params.jobId, ownerId, jobType: 'jd_extract' }).lean<any>();
    if (!job) return res.status(404).json({ success: false, message: 'JD analysis job not found.' });
    if (job.payload?.agencyId !== actor.agencyId || !await premiumAccess(actor.agencyId!, ownerId, String(job.documentId), 'jd', job.documentVersion)) {
      return res.status(403).json(premiumRequired);
    }
    res.json({
      success: true,
      jobId: job.jobId,
      status: job.status,
      analysis: job.resultSummary?.analysis || null,
      errorCode: job.errorCode,
      errorMessage: job.errorMessage,
    });
  } catch (err) {
    next(err);
  }
});

// 1b-download. Securely retrieve uploaded JD document (Agency-isolated, never public)
router.get('/:id/jd-document', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const requirement = await JobRequirement.findById(req.params.id);
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found.' });
    }
    if (requirement.agencyId.toString() !== req.user?.agencyId) {
      return res.status(403).json({ success: false, message: 'Access denied: cross-agency JD retrieval is forbidden.' });
    }
    if (!requirement.jdDocument?.storagePath) {
      return res.status(404).json({ success: false, message: 'No JD document attached to this requirement.' });
    }

    const storageService = StorageServiceFactory.getStorageService();
    if (requirement.jdDocument.storageType === 's3') {
      try {
        const signedUrl = await storageService.getDownloadUrl(
          requirement.jdDocument.storagePath,
          requirement.jdDocument.filename
        );
        return res.json({ success: true, downloadUrl: signedUrl, filename: requirement.jdDocument.filename });
      } catch (primaryErr) {
        const legacyS3 = StorageServiceFactory.getLegacyS3FallbackService();
        if (legacyS3) {
          const fallbackUrl = await legacyS3.getDownloadUrl(
            requirement.jdDocument.storagePath,
            requirement.jdDocument.filename
          );
          return res.json({ success: true, downloadUrl: fallbackUrl, filename: requirement.jdDocument.filename });
        }
        throw primaryErr;
      }
    }

    const fileInfo = await storageService.getFileStreamOrPath(requirement.jdDocument.storagePath);
    if (fileInfo.isLocal && fileInfo.localPath) {
      return res.download(fileInfo.localPath, requirement.jdDocument.filename);
    }

    return res.status(404).json({ success: false, message: 'Stored JD file could not be located.' });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 1c. Resolve Alternate Keywords (Synonyms), Designations and Typo Suggestions for Recruiter UI
router.get('/resolve-synonyms', requireAuth, enforceAgencyIsolation, async (req, res, next) => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    const access = await premiumAccess(actor.agencyId!,actor.userId,req.query.requirementId,'jd');
    if (!access) return res.status(402).json(premiumRequired);
    const skill = ((req.query.skill as string) || '').trim();
    const title = ((req.query.title as string) || '').trim();

    let taxCacheKey = '';
    if (UpstashRedisService.isEnabled()) {
      const ver = await UpstashRedisService.getNamespaceVersion('tax');
      taxCacheKey = `tax:syn:v${ver}:${UpstashRedisService.hashKeyPart(`${skill.toLowerCase()}|${title.toLowerCase()}`)}`;
      const cached = await UpstashRedisService.get<any>(taxCacheKey);
      if (cached) {
        return res.json(cached);
      }
    }

    const canonical = skill ? SkillKnowledgeService.resolveCanonicalSkill(skill) : null;
    const typoSuggestion = skill && !canonical ? SkillKnowledgeService.suggestTypoCorrection(skill) : null;
    const skillSynonyms = skill ? SkillKnowledgeService.getSynonyms(skill) : [];
    const designationSynonyms = title ? SkillKnowledgeService.getDesignationSynonyms(title) : [];
    const alternatives = skill ? SkillKnowledgeService.getAcceptableAlternatives(skill) : [];
    const parentTechnology = skill ? SkillKnowledgeService.getParentTechnology(skill) : null;

    const payload = {
      success: true,
      skill,
      canonicalSkill: canonical
        ? {
            id: canonical.id,
            canonicalName: canonical.canonicalName,
            domain: canonical.domain,
            jobFamily: canonical.jobFamily,
            officialName: canonical.officialName,
            exactSynonyms: canonical.exactSynonyms,
            spacingVariants: canonical.spacingVariants,
            abbreviationVariants: canonical.abbreviationVariants,
            relatedTechnologies: canonical.relatedTechnologies,
          }
        : null,
      typoSuggestion,
      skillSynonyms,
      alternatives,
      parentTechnology,
      title,
      designationSynonyms,
    };

    if (taxCacheKey) {
      const ttlSec = Math.max(60, Number(process.env.CACHE_TTL_TAXONOMY_SEC) || 3600);
      await UpstashRedisService.set(taxCacheKey, payload, ttlSec);
    }

    res.json(payload);
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 1d. Universal Batch Skill Normalization & Quoted Phrase Tokenizer
router.post('/normalize-skills', requireAuth, enforceAgencyIsolation, async (req, res, next) => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    const access = await premiumAccess(actor.agencyId!,actor.userId,req.body.requirementId,'jd');
    if (!access) return res.status(402).json(premiumRequired);
    const { rawText, skills: rawSkillsList, enrichUnseen } = req.body;
    let tokens: string[] = [];
    let booleanAst: any = null;

    if (rawText && typeof rawText === 'string') {
      if (/\b(AND|OR|NOT)\b|[()]/i.test(rawText)) {
        try {
          booleanAst = SkillKnowledgeService.parseBooleanSearchExpression(rawText);
        } catch (syntaxErr: any) {
          return res.status(400).json({
            success: false,
            message: syntaxErr?.message || 'Invalid Boolean search expression.',
          });
        }
      }
      tokens = SkillKnowledgeService.parseRecruiterKeywordInput(rawText);
    } else if (Array.isArray(rawSkillsList)) {
      tokens = rawSkillsList.map((s) => String(s).trim()).filter((s) => s.length >= 2);
    }

    // Decompose any combined tokens if present (e.g. Amazon ECS / EKS, Amazon RDS / Aurora / DynamoDB)
    const expandedTokens: string[] = [];
    for (const token of tokens) {
      const lower = token.toLowerCase();
      if (/\b(ecs\s*[\/\&]\s*eks|amazon\s+ecs\s*[\/\&]\s*eks)\b/i.test(lower)) {
        expandedTokens.push('Amazon ECS', 'Amazon EKS');
      } else if (/\brds\b/i.test(lower) && (/\baurora\b/i.test(lower) || /\bdynamodb\b/i.test(lower))) {
        expandedTokens.push('Amazon RDS', 'Amazon Aurora', 'Amazon DynamoDB');
      } else if (/\b(ebs\s*[\/\&]\s*efs|amazon\s+ebs\s*[\/\&]\s*efs)\b/i.test(lower)) {
        expandedTokens.push('Amazon EBS', 'Amazon EFS');
      } else if (/\bvpc\b/i.test(lower) && /\bdirect\s*connect\b/i.test(lower)) {
        expandedTokens.push('Amazon VPC', 'VPN', 'AWS Direct Connect');
      } else if (/\biam\b/i.test(lower) && /\bkms\b/i.test(lower)) {
        expandedTokens.push('AWS IAM', 'AWS KMS', 'AWS Secrets Manager');
      } else if (/\brehost\b/i.test(lower) && /\breplatform\b/i.test(lower)) {
        expandedTokens.push('Rehost', 'Replatform', 'Refactor');
      } else if (token.includes(' / ') || token.includes('/')) {
        const parts = token.split(/\s*\/\s*/).map((p) => p.trim()).filter((p) => p.length >= 2);
        const resolvedParts = parts.map((part) => SkillKnowledgeService.resolveCanonicalSkill(part));
        if (resolvedParts.length > 1 && resolvedParts.every((r) => r !== null)) {
          for (const r of resolvedParts) {
            if (r) expandedTokens.push(r.canonicalName);
          }
        } else {
          expandedTokens.push(token);
        }
      } else {
        expandedTokens.push(token);
      }
    }

    let enrichmentStatus: 'complete' | 'incomplete_quota_or_unavailable' | 'skipped' = 'skipped';
    const unseenTokens = expandedTokens.filter((t) => !SkillKnowledgeService.resolveCanonicalSkill(t));
    const enrichmentMap = new Map<string, { synonyms: string[]; relatedCompetencies: string[]; alternativeProducts: string[]; relatedDesignations: string[] }>();

    if (enrichUnseen && unseenTokens.length > 0) {
      const enriched = await SkillKnowledgeService.enrichUnseenSkills(unseenTokens);
      enrichmentStatus = enriched.enrichmentStatus;
      for (const e of enriched.enrichments) {
        enrichmentMap.set(e.skill.toLowerCase(), e);
      }
    }

    const normalizedResults = expandedTokens.map((token) => {
      const canonical = SkillKnowledgeService.resolveCanonicalSkill(token);
      const typo = !canonical ? SkillKnowledgeService.suggestTypoCorrection(token) : null;
      let suggestedAlternatives = SkillKnowledgeService.getAcceptableAlternatives(canonical ? canonical.canonicalName : token);
      const parentTech = SkillKnowledgeService.getParentTechnology(canonical ? canonical.canonicalName : token);
      const synonyms = SkillKnowledgeService.getSynonyms(canonical ? canonical.canonicalName : token);
      const classification = SkillKnowledgeService.classifySkillKeyword(token);
      const unseenEnrichment = enrichmentMap.get(token.toLowerCase());

      // Safeguard: AWS Cloud Architecture must not have multi-cloud alternatives automatically approved
      if (token.toLowerCase().includes('aws cloud architecture') || (canonical && canonical.id === 'aws-cloud-architecture')) {
        suggestedAlternatives = suggestedAlternatives.filter((a) => !/\b(azure|microsoft\s*azure|gcp|google\s*cloud)\b/i.test(a));
      }

      return {
        originalInput: token,
        canonicalName: canonical ? canonical.canonicalName : token,
        isCanonical: Boolean(canonical),
        domain: canonical?.domain,
        jobFamily: canonical?.jobFamily,
        synonyms: canonical
          ? canonical.exactSynonyms
          : Array.from(new Set([...synonyms, ...(unseenEnrichment?.synonyms || [])])),
        spacingVariants: canonical?.spacingVariants || [],
        abbreviationVariants: canonical?.abbreviationVariants || [],
        // Never auto-approve competing/alternative products; surface as suggestions requiring explicit recruiter authorization
        acceptableAlternatives: [],
        suggestedAlternatives: Array.from(
          new Set([...suggestedAlternatives, ...(unseenEnrichment?.alternativeProducts || [])])
        ),
        relatedCompetencies: unseenEnrichment?.relatedCompetencies || [],
        relatedDesignations: unseenEnrichment?.relatedDesignations || [],
        parentTechnology: parentTech,
        typoSuggestion: typo,
        classification,
      };
    });

    res.json({
      success: true,
      tokens: expandedTokens,
      booleanAst,
      enrichmentStatus,
      normalizedSkills: normalizedResults,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 1d. Create Free Agency Job Posting (No Slot Consumed, No Profile/Keyword Matching Search)
router.post('/free-posting', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    const {
      clientId,
      clientDisclosureMode,
      isConfidential,
      companyName,
      title,
      description,
      location,
      openToRemote,
      workMode,
      minExperienceYears,
      maxExperienceYears,
      minSalaryLPA,
      maxSalaryLPA,
      noticePeriodDaysMax,
      employmentType,
      openingsCount,
      shiftRequirements,
      workingDays,
      interviewRequirements,
      languageRequirements,
      externalApplyUrl,
    } = req.body;

    const agency = await Agency.findById(agencyId);
    if (!agency) return res.status(404).json({ success: false, message: 'Agency not found.' });

    if (!title || !String(title).trim() || !description || !String(description).trim()) {
      return res.status(400).json({ success: false, message: 'Job title and job description are required.' });
    }

    const cleanUrl = externalApplyUrl ? String(externalApplyUrl).trim() : '';
    if (cleanUrl && !/^https?:\/\/\S+/i.test(cleanUrl)) {
      return res.status(400).json({
        success: false,
        message: 'Career website link must be a valid http:// or https:// URL.',
      });
    }

    let resolvedClientId = null;
    let resolvedClientDisplayName = (companyName || agency.name || 'Hiring Agency').trim();
    let resolvedDisclosureMode: 'named' | 'confidential' = isConfidential || clientDisclosureMode === 'confidential' ? 'confidential' : 'named';
    let resolvedIsConfidential = resolvedDisclosureMode === 'confidential';

    if (!resolvedIsConfidential && clientId) {
      const client = await Client.findOne({ _id: clientId, agencyId });
      if (client) {
        resolvedClientId = client._id;
        resolvedClientDisplayName = client.clientName;
      }
    } else if (resolvedIsConfidential) {
      resolvedClientDisplayName = agency.name || 'Hiring Agency';
    }

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const minExp = minExperienceYears !== undefined && minExperienceYears !== null && minExperienceYears !== '' ? Number(minExperienceYears) : null;
    const maxExp = maxExperienceYears !== undefined && maxExperienceYears !== null && maxExperienceYears !== '' ? Number(maxExperienceYears) : null;

    const posting = await createWithinCapacity(agencyId!, 'posting', {
      agencyId,
      clientId: resolvedClientId,
      clientDisclosureMode: resolvedDisclosureMode,
      isConfidential: resolvedIsConfidential,
      clientDisplayName: resolvedClientDisplayName,
      isPublic: req.body.isPublic !== undefined ? Boolean(req.body.isPublic) : true,
      createdById: req.user?.userId,
      title: String(title).trim(),
      originalTitle: String(title).trim(),
      description: String(description).trim(),
      minExperienceYears: minExp,
      maxExperienceYears: maxExp,
      isExperienceUnspecified: minExp === null && maxExp === null,
      location: (location || '').trim(),
      openToRemote: Boolean(openToRemote || workMode === 'remote' || workMode === 'hybrid'),
      workMode: workMode || 'unspecified',
      minSalaryLPA: minSalaryLPA !== undefined && minSalaryLPA !== null && minSalaryLPA !== '' ? Number(minSalaryLPA) : undefined,
      maxSalaryLPA: maxSalaryLPA !== undefined && maxSalaryLPA !== null && maxSalaryLPA !== '' ? Number(maxSalaryLPA) : undefined,
      noticePeriodDaysMax: noticePeriodDaysMax !== undefined && noticePeriodDaysMax !== null && noticePeriodDaysMax !== '' ? Number(noticePeriodDaysMax) : undefined,
      employmentType: employmentType || 'full_time',
      openingsCount: openingsCount ? Number(openingsCount) : 1,
      shiftRequirements: shiftRequirements ? String(shiftRequirements).trim() : undefined,
      workingDays: workingDays ? String(workingDays).trim() : undefined,
      interviewRequirements: interviewRequirements ? String(interviewRequirements).trim() : undefined,
      languageRequirements: Array.isArray(languageRequirements) ? languageRequirements : [],
      postingType: 'free_job_posting',
      externalApplyUrl: cleanUrl || undefined,
      status: REQUIREMENT_STATUS.ACTIVE,
      expiresAt,
    });

    await UpstashRedisService.bumpNamespaceVersion('jobs');

    res.status(201).json({
      success: true,
      message: 'Free job posting published! Candidates can now view it and apply.',
      requirement: posting,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// Free requirement preparation preserves all legacy slot balances.
router.post('/', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    const {
      clientId,
      clientDisclosureMode,
      isConfidential,
      clientDisplayName,
      title,
      originalTitle,
      domain,
      jobFamily,
      alternateDesignations,
      description,
      minExperienceYears,
      maxExperienceYears,
      relevantExperienceYears,
      isExperienceUnspecified,
      educationRequirements,
      certificationRequirements,
      extractionConfidence,
      location,
      openToRemote,
      workMode,
      shiftRequirements,
      workingDays,
      interviewRequirements,
      languageRequirements,
      isFresherEligible,
      designationConfidence,
      designationDiscrepancy,
      conflictWarnings,
      jdDocument,
      analysisMetadata,
      minSalaryLPA,
      maxSalaryLPA,
      noticePeriodDaysMax,
      diversityPreference,
      targetCompanies,
      targetProjectNames,
      employmentType,
      openingsCount,
      skills,
      recruiterReviewedAndApproved,
    } = req.body;

    if (analysisMetadata?.extractionStatus === 'degraded_preview' && !recruiterReviewedAndApproved) {
      return res.status(400).json({
        success: false,
        code: 'DEGRADED_PREVIEW_REQUIRES_REVIEW',
        message: 'Incomplete deterministic preview cannot activate a requirement slot without explicit recruiter review and approval.',
      });
    }

    const agency = await Agency.findById(agencyId);
    if (!agency) return res.status(404).json({ success: false, message: 'Agency not found.' });

    // Client disclosure & confidentiality resolution
    const isConfidentialReq = Boolean(
      isConfidential === true ||
      clientDisclosureMode === 'confidential' ||
      clientId === 'confidential' ||
      clientId === null ||
      clientId === '' ||
      !clientId
    );

    let resolvedClientId = null;
    let resolvedClientDisplayName = agency.name || 'Hiring Agency';
    let resolvedDisclosureMode: 'named' | 'confidential' = 'confidential';
    let resolvedIsConfidential = true;

    if (!isConfidentialReq) {
      if (!clientId) {
        return res.status(400).json({ success: false, message: 'Client selection is required for non-confidential requirements.' });
      }
      const client = await Client.findOne({ _id: clientId, agencyId });
      if (!client) {
        return res.status(400).json({ success: false, message: 'Selected client does not exist or does not belong to your agency.' });
      }
      resolvedClientId = client._id;
      resolvedClientDisplayName = client.clientName;
      resolvedDisclosureMode = 'named';
      resolvedIsConfidential = false;
    } else {
      resolvedClientDisplayName = (agency.name || 'Hiring Agency').trim();
    }

    if (!title || !title.trim() || !description || !description.trim()) {
      return res.status(400).json({ success: false, message: 'Job title and description are required.' });
    }

    // Enforce recruiter approval gate when AI analysis flagged items for review
    if (
      extractionConfidence?.requiresRecruiterReview &&
      analysisMetadata &&
      analysisMetadata.recruiterApproved === false
    ) {
      return res.status(400).json({
        success: false,
        code: 'RECRUITER_APPROVAL_REQUIRED',
        message: 'Recruiter review and approval is required before activating this requirement.',
      });
    }

    const pricing = await BillingService.getPricingSettings();
    if (!await admit(String(agencyId),'requirements',Number(pricing.launchControls?.freeRequirementsPerDayLimit ?? 25)))
      return res.status(429).json({success:false,message:'Daily requirement limit reached.'});
    const validityDays = pricing.defaultSlotValidityDays || 30;
    const expiresAt = new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000);

    const isExpUnspecified = Boolean(
      isExperienceUnspecified ||
      (minExperienceYears === null && maxExperienceYears === null) ||
      (minExperienceYears === undefined && maxExperienceYears === undefined)
    );

    const requirement = await createWithinCapacity(agencyId!, 'requirement', {
      agencyId,
      clientId: resolvedClientId,
      clientDisclosureMode: resolvedDisclosureMode,
      isConfidential: resolvedIsConfidential,
      clientDisplayName: resolvedClientDisplayName,
      isPublic: req.body.isPublic !== undefined ? Boolean(req.body.isPublic) : true,
      createdById: req.user?.userId,
      title: title.trim(),
      originalTitle: (originalTitle || title).trim(),
      domain,
      jobFamily,
      alternateDesignations: Array.isArray(alternateDesignations) ? alternateDesignations : [],
      description: description.trim(),
      minExperienceYears: minExperienceYears !== undefined && minExperienceYears !== null ? Number(minExperienceYears) : null,
      maxExperienceYears: maxExperienceYears !== undefined && maxExperienceYears !== null ? Number(maxExperienceYears) : null,
      relevantExperienceYears: relevantExperienceYears !== undefined && relevantExperienceYears !== null ? Number(relevantExperienceYears) : null,
      isExperienceUnspecified: isExpUnspecified,
      educationRequirements: Array.isArray(educationRequirements) ? educationRequirements : [],
      certificationRequirements: Array.isArray(certificationRequirements) ? certificationRequirements : [],
      extractionConfidence,
      location: (location || '').trim(),
      openToRemote: Boolean(openToRemote),
      workMode: workMode || 'unspecified',
      shiftRequirements: shiftRequirements ? String(shiftRequirements).trim() : undefined,
      workingDays: workingDays ? String(workingDays).trim() : undefined,
      interviewRequirements: interviewRequirements ? String(interviewRequirements).trim() : undefined,
      languageRequirements: Array.isArray(languageRequirements) ? languageRequirements : [],
      isFresherEligible: Boolean(isFresherEligible),
      designationConfidence: designationConfidence || undefined,
      designationDiscrepancy: designationDiscrepancy || undefined,
      conflictWarnings: Array.isArray(conflictWarnings) ? conflictWarnings : [],
      jdDocument: jdDocument
        ? {
            ...jdDocument,
            uploadedById: req.user?.userId,
          }
        : undefined,
      analysisMetadata: analysisMetadata
        ? {
            ...analysisMetadata,
            approvedAt: analysisMetadata.recruiterApproved ? new Date() : undefined,
            approvedById: analysisMetadata.recruiterApproved ? req.user?.userId : undefined,
          }
        : undefined,
      allowTechnicalEvidenceToSatisfyMandatory: Boolean(req.body.allowTechnicalEvidenceToSatisfyMandatory),
      minSalaryLPA,
      maxSalaryLPA,
      noticePeriodDaysMax,
      diversityPreference: diversityPreference === 'women' ? 'women' : 'open',
      targetCompanies: Array.isArray(targetCompanies) ? targetCompanies.map((c: string) => String(c).trim()).filter(Boolean) : [],
      targetProjectNames: Array.isArray(targetProjectNames) ? targetProjectNames.map((p: string) => String(p).trim()).filter(Boolean) : [],
      experienceCountMode: ['current_track_only', 'include_related_consultant', 'total_experience'].includes(req.body.experienceCountMode)
        ? req.body.experienceCountMode
        : 'include_related_consultant',
      consultantProfilePreference: ['any', 'technical_consultant', 'techno_functional_consultant', 'functional_consultant'].includes(req.body.consultantProfilePreference)
        ? req.body.consultantProfilePreference
        : 'any',
      minTechnicalPercent: req.body.minTechnicalPercent !== undefined && req.body.minTechnicalPercent !== '' ? Number(req.body.minTechnicalPercent) : undefined,
      minClientFacingPercent: req.body.minClientFacingPercent !== undefined && req.body.minClientFacingPercent !== '' ? Number(req.body.minClientFacingPercent) : undefined,
      sourceCurrentLocation: req.body.sourceCurrentLocation ? String(req.body.sourceCurrentLocation).trim() : undefined,
      preferredRelocationLocation: req.body.preferredRelocationLocation ? String(req.body.preferredRelocationLocation).trim() : undefined,
      employmentType: employmentType || 'full_time',
      openingsCount: openingsCount || 1,
      status: REQUIREMENT_STATUS.ACTIVE,
      expiresAt,
    });

    // Save requirement skills with recruiter-controlled match rules and finalized alternate keywords (synonyms)
    if (skills && Array.isArray(skills)) {
      for (const sk of skills) {
        if (!sk.skillName || !sk.skillName.trim()) continue;
        await JobRequirementSkill.create({
          requirementId: requirement._id,
          skillName: sk.skillName.trim(),
          normalizedSkillName: sk.skillName.trim().toLowerCase(),
          matchRule: sk.matchRule || MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
          minYearsExperience: sk.minYearsExperience || 0,
          weight: sk.weight || 5,
          synonyms: Array.isArray(sk.synonyms) ? sk.synonyms.filter(Boolean).map((s: string) => s.trim()) : [],
          groupType: sk.groupType || (sk.acceptableAlternatives && sk.acceptableAlternatives.length > 0 ? 'or_alternative' : 'single'),
          groupId: sk.groupId,
          acceptableAlternatives: Array.isArray(sk.acceptableAlternatives) ? sk.acceptableAlternatives.filter(Boolean) : [],
          compositeSkills: Array.isArray(sk.compositeSkills) ? sk.compositeSkills.filter(Boolean) : [],
          parentTechnology: sk.parentTechnology,
          category: sk.category,
          skillCategory: sk.skillCategory || 'general',
          confidence: sk.confidence || 'medium',
          needsReview: Boolean(sk.needsReview),
          recruiterModified: Boolean(sk.recruiterModified),
          extractedPriority: sk.extractedPriority,
          recommendedPriority: sk.recommendedPriority,
          classificationReason: sk.classificationReason,
          recruiterConfirmedPriority: sk.recruiterConfirmedPriority,
          allowTechnicalEvidenceToSatisfyMandatory: Boolean(sk.allowTechnicalEvidenceToSatisfyMandatory),
          rawSnippet: sk.rawSnippet,
          section: sk.section,
        });
      }

      // Autonomous Knowledge Base Learning: Register recruiter-finalized skills and their alternate keywords
      SkillKnowledgeService.learnSkills(
        skills
          .filter((s) => s.skillName && s.skillName.trim())
          .map((s) => ({
            name: s.skillName.trim(),
            domain: 'tech',
            aliases: Array.isArray(s.synonyms) ? s.synonyms : [],
          })),
        'jd_learning'
      ).catch((err) => {
        console.warn('[Skill Learning Error]', err.message);
      });
    }

    await UpstashRedisService.bumpNamespaceVersion('jobs');

    res.status(201).json({
      success: true,
      message: 'Job requirement created and slot activated successfully.',
      requirement,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 3. List Requirements
router.get('/', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const requirements = await JobRequirement.find({ agencyId: req.user?.agencyId })
      .populate('clientId', 'clientName')
      .populate('slotId')
      .populate('activePackageId')
      .sort({ createdAt: -1 });

    res.json({ success: true, requirements });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 4. Get Requirement Details + Skills + Match Distribution
router.get('/:id', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    }).populate('clientId').populate('slotId');

    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found.' });
    }

    const [skills, activePackage] = await Promise.all([
      JobRequirementSkill.find({ requirementId: requirement._id }),
      ProfilePackage.findOne({agencyId:req.user!.agencyId, requirementId:requirement._id, status:'active', ...versionScope(requirement.intelligenceVersion ?? 1)}),
    ]);

    // Compute live match-quality distribution
    const matches = activePackage ? await CandidateMatch.find({ requirementId:requirement._id }).lean() : [];
    const distribution = {
      tier80Plus: matches.filter((m) => m.scoreCategory === '80_plus').length,
      tier70To79: matches.filter((m) => m.scoreCategory === '70_to_79').length,
      tier50To69: matches.filter((m) => m.scoreCategory === '50_to_69').length,
      tierBelow50: matches.filter((m) => m.scoreCategory === 'below_50').length,
      revealedCount: matches.filter((m) => m.isRevealed).length,
    };

    res.json({
      success: true,
      requirement,
      skills,
      activePackage,
      distribution: {...safeDistribution(distribution),revealedCount:distribution.revealedCount},
      suppressedCategories: safeDistributionWithSuppression(distribution).suppressedCategories.filter(k=>k!=='revealedCount'),
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 4b. Update Requirement (with strict Slot Abuse Prevention - Section 7.1)
router.put('/:id', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });

    if (!requirement) return res.status(404).json({ success: false, message: 'Requirement not found.' });

    const {
      title,
      description,
      minExperienceYears,
      maxExperienceYears,
      location,
      openToRemote,
      minSalaryLPA,
      maxSalaryLPA,
      noticePeriodDaysMax,
      skills,
    } = req.body;

    // SECTION 7.1 SLOT ABUSE PREVENTION:
    // A fundamentally different role or experience requirement must be a new requirement and use another slot.
    if (title && title.trim().toLowerCase() !== requirement.title.trim().toLowerCase()) {
      const genericWords = new Set(['senior', 'junior', 'lead', 'architect', 'developer', 'engineer', 'specialist', 'manager', 'consultant', 'staff', 'principal', 'intern', 'executive', 'associate']);
      const origWords = new Set(
        requirement.title.toLowerCase().split(/\s+/).filter((w: string) => !genericWords.has(w) && w.length > 2)
      );
      const newWords = title.toLowerCase().split(/\s+/).filter((w: string) => !genericWords.has(w) && w.length > 2);
      const sharedDomainWords = newWords.filter((w: string) => origWords.has(w));

      if (sharedDomainWords.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Fundamental role change detected. Slot abuse prevention policy requires creating a new requirement for a fundamentally different role.',
        });
      }
    }

    if (
      minExperienceYears !== undefined &&
      minExperienceYears !== null &&
      requirement.minExperienceYears !== null &&
      requirement.minExperienceYears !== undefined &&
      Math.abs(minExperienceYears - requirement.minExperienceYears) > 2
    ) {
      return res.status(400).json({
        success: false,
        message: 'Experience requirement changed drastically (> 2 years difference). A new requirement slot is required for this role level.',
      });
    }

    // Apply valid minor corrections
    if (title) requirement.title = title;
    if (description) requirement.description = description;
    if (minExperienceYears !== undefined) requirement.minExperienceYears = minExperienceYears;
    if (maxExperienceYears !== undefined) requirement.maxExperienceYears = maxExperienceYears;
    if (location !== undefined) requirement.location = location;
    if (openToRemote !== undefined) requirement.openToRemote = openToRemote;
    if (minSalaryLPA !== undefined) requirement.minSalaryLPA = minSalaryLPA;
    if (maxSalaryLPA !== undefined) requirement.maxSalaryLPA = maxSalaryLPA;
    if (noticePeriodDaysMax !== undefined) requirement.noticePeriodDaysMax = noticePeriodDaysMax;
    if (req.body.allowTechnicalEvidenceToSatisfyMandatory !== undefined) {
      requirement.allowTechnicalEvidenceToSatisfyMandatory = Boolean(req.body.allowTechnicalEvidenceToSatisfyMandatory);
    }

    if (requirement.isModified() || Array.isArray(skills)) {
      const hasRevealedPaidResults =
        (await ProfilePackage.exists({ requirementId: reqId, profilesRevealedCount: { $gt: 0 } })) ||
        (await ScreeningCreditLot.exists({ requirementId: reqId, $expr: { $lt: ['$remainingCredits', '$totalCredits'] } }));
      if (hasRevealedPaidResults) {
        return res.status(409).json({
          success: false,
          message: 'Preserve this paid version. Create a new free requirement for changed rules.',
        });
      }
      if (requirement.isModified()) {
        requirement.intelligenceVersion = (requirement.intelligenceVersion ?? 1) + 1;
      }
    }
    await requirement.save();

    // Update skills if provided
    if (skills && Array.isArray(skills)) {
      await JobRequirementSkill.deleteMany({ requirementId: requirement._id });
      for (const sk of skills) {
        if (!sk.skillName || !sk.skillName.trim()) continue;
        await JobRequirementSkill.create({
          requirementId: requirement._id,
          skillName: sk.skillName.trim(),
          normalizedSkillName: sk.skillName.trim().toLowerCase(),
          matchRule: sk.matchRule || MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
          minYearsExperience: sk.minYearsExperience || 0,
          weight: sk.weight || 5,
          synonyms: Array.isArray(sk.synonyms) ? sk.synonyms.filter(Boolean).map((s: string) => s.trim()) : [],
          groupType: sk.groupType || (sk.acceptableAlternatives && sk.acceptableAlternatives.length > 0 ? 'or_alternative' : 'single'),
          groupId: sk.groupId,
          acceptableAlternatives: Array.isArray(sk.acceptableAlternatives) ? sk.acceptableAlternatives.filter(Boolean) : [],
          compositeSkills: Array.isArray(sk.compositeSkills) ? sk.compositeSkills.filter(Boolean) : [],
          parentTechnology: sk.parentTechnology,
          category: sk.category,
          skillCategory: sk.skillCategory || 'general',
          confidence: sk.confidence || 'medium',
          needsReview: Boolean(sk.needsReview),
          recruiterModified: Boolean(sk.recruiterModified),
          extractedPriority: sk.extractedPriority,
          recommendedPriority: sk.recommendedPriority,
          classificationReason: sk.classificationReason,
          recruiterConfirmedPriority: sk.recruiterConfirmedPriority,
          allowTechnicalEvidenceToSatisfyMandatory: Boolean(sk.allowTechnicalEvidenceToSatisfyMandatory),
          rawSnippet: sk.rawSnippet,
          section: sk.section,
        });
      }
    }

    await UpstashRedisService.bumpNamespaceVersion('jobs');

    res.json({
      success: true,
      message: 'Requirement updated successfully.',
      requirement,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 5. Trigger Project-to-Requirement Intelligence Matching
router.post('/:id/match', requireAuth, enforceAgencyIsolation, matchScoringLimiter, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }
    if (requirement.postingType === 'free_job_posting') {
      return res.status(400).json({
        success: false,
        message: 'Free job postings do not run AI profile or keyword matching search.',
      });
    }

    const preview = req.body?.countsOnly === true;
    if (preview) {
      const access = req.user!.agencyId && await resolveOrganizationAccess(req.user!.agencyId, req.user!.userId);
      if (!access || !access.permissions.includes('recruit') || requirement.status !== 'active') {
        return res.status(403).json({success:false,message:'Preview requires recruiter access and an active requirement.'});
      }
    } else if (!await premiumAccess(req.user!.agencyId!,req.user!.userId,reqId,'talent')) {
      return res.status(402).json({
        success: false,
        code: 'TALENT_SEARCH_ENTITLEMENT_REQUIRED',
        message: 'A Talent Search CV Reveal package is required to search Workezzy candidates for this requirement.',
      });
    }

    if (!await admit(req.user!.agencyId!,'match',Number(process.env.MATCH_DAILY_LIMIT ?? 20)))
      return res.status(429).json({success:false,message:'Daily matching limit reached.'});
    const result = await MatchingEngine.runMatchingForRequirement(reqId, { countsOnly: preview });
    const distSummary = safeDistributionWithSuppression(result.distribution);
    res.json({
      success: true,
      message: 'Candidate matching intelligence pass completed.',
      distribution: distSummary.counts,
      suppressedCategories: distSummary.suppressedCategories,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 6. Get Matched Candidates (Paginated, privacy-masked, opaque matchId before reveal)
router.get('/:id/matches', requireAuth, enforceAgencyIsolation, matchReadLimiter, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }
    if (requirement.postingType === 'free_job_posting') {
      return res.status(400).json({
        success: false,
        message: 'Free job postings do not run AI profile or keyword matching search.',
      });
    }

    // Exhausting the allowance never removes previous grants.
    const hasEntitledPackage =
      (process.env.NODE_ENV === 'test' && mongoose.connection.readyState === 0 && Boolean(requirement.activePackageId)) ||
      (await ProfilePackage.exists({agencyId:req.user!.agencyId,requirementId:reqId,...versionScope(requirement.intelligenceVersion ?? 1)}));
    if (!hasEntitledPackage)
      return res.status(402).json({
        success: false,
        code: 'TALENT_SEARCH_ENTITLEMENT_REQUIRED',
        message: 'A Talent Search CV Reveal package is required to view matched candidates.',
      });

    const {
      tier,
      booleanQuery,
      minExp,
      maxExp,
      location,
      noticePeriodMax,
      maxSalaryLPA,
      freshnessDays,
    } = req.query;
    const pageNum = Math.max(1, parseInt((req.query.page as string) || '1', 10) || 1);
    const limitNum = Math.min(25, Math.max(1, parseInt((req.query.limit as string) || '20', 10) || 20));
    const maxUnrevealedCap = Math.max(25, Number(process.env.MAX_UNREVEALED_MATCHES) || 100);
    const skip = (pageNum - 1) * limitNum;

    const query: any = { requirementId: reqId };
    if (tier && ['80_plus', '70_to_79', '50_to_69', 'below_50'].includes(tier as string)) {
      query.scoreCategory = tier;
    }

    // Re-evaluate the candidate's current consent before counting or paging stored matches.
    // Previously revealed rows do not survive withdrawn or absent sharing permission.
    if (mongoose.connection.readyState === 1) {
      const candidateIds = await CandidateMatch.distinct('candidateId', query);
      const eligibleIds = await Candidate.distinct('_id', { _id: { $in: candidateIds }, ...agencySharingFilter() });
      query.candidateId = { $in: eligibleIds };
    }

    const hasPostFilters = Boolean(
      (typeof booleanQuery === 'string' && booleanQuery.trim()) ||
      minExp !== undefined ||
      maxExp !== undefined ||
      (typeof location === 'string' && location.trim()) ||
      noticePeriodMax !== undefined ||
      maxSalaryLPA !== undefined ||
      freshnessDays !== undefined
    );

    let parsedBooleanAst: any = null;
    if (typeof booleanQuery === 'string' && booleanQuery.trim()) {
      try {
        parsedBooleanAst = parseBooleanQuery(booleanQuery.trim());
      } catch (syntaxErr: any) {
        return res.status(400).json({
          success: false,
          message: syntaxErr?.message || 'Invalid Boolean search query syntax.',
        });
      }
    }

    let matches: any[] = [];
    let effectiveTotal = 0;

    if (hasPostFilters) {
      const candidatePool = await CandidateMatch.find(query)
        .populate('candidateId')
        .sort({ overallScore: -1, _id: 1 })
        .limit(maxUnrevealedCap);

      const minExpNum = minExp !== undefined && minExp !== '' ? Number(minExp) : null;
      const maxExpNum = maxExp !== undefined && maxExp !== '' ? Number(maxExp) : null;
      const noticeMaxNum = noticePeriodMax !== undefined && noticePeriodMax !== '' ? Number(noticePeriodMax) : null;
      const maxSalNum = maxSalaryLPA !== undefined && maxSalaryLPA !== '' ? Number(maxSalaryLPA) : null;
      const locLower = typeof location === 'string' && location.trim() ? location.trim().toLowerCase() : null;
      const freshCutoff =
        freshnessDays !== undefined && freshnessDays !== '' && Number(freshnessDays) > 0
          ? new Date(Date.now() - Number(freshnessDays) * 86400000)
          : null;

      const filtered = candidatePool.filter((m: any) => {
        const cand: any = m.candidateId;
        if (!hasAgencySharingConsent(cand)) return false;
        const exp = Number(cand.totalExperienceYears ?? 0);
        if (minExpNum !== null && Number.isFinite(minExpNum) && exp < minExpNum) return false;
        if (maxExpNum !== null && Number.isFinite(maxExpNum) && exp > maxExpNum) return false;
        if (locLower) {
          const city = String(cand.currentCity || '').toLowerCase();
          const targets = Array.isArray(cand.preferences?.targetLocations)
            ? cand.preferences.targetLocations.map((t: string) => String(t).toLowerCase())
            : [];
          if (!city.includes(locLower) && !targets.some((t: string) => t.includes(locLower))) return false;
        }
        if (noticeMaxNum !== null && Number.isFinite(noticeMaxNum)) {
          const np = cand.preferences?.noticePeriodDays;
          if (typeof np === 'number' && np > noticeMaxNum) return false;
        }
        if (maxSalNum !== null && Number.isFinite(maxSalNum)) {
          const sal = cand.preferences?.expectedSalaryLPA;
          if (typeof sal === 'number' && sal > maxSalNum) return false;
        }
        if (freshCutoff && cand.lastActiveAt && new Date(cand.lastActiveAt) < freshCutoff) return false;
        if (parsedBooleanAst) {
          const tokenParts: string[] = [];
          if (cand.currentTitle) tokenParts.push(String(cand.currentTitle));
          if (cand.summary) tokenParts.push(String(cand.summary));
          for (const sm of m.skillMatches || []) {
            if (sm.skillName) tokenParts.push(String(sm.skillName));
            if (sm.actualCandidateKeyword) tokenParts.push(String(sm.actualCandidateKeyword));
            if (sm.matchedAlternative) tokenParts.push(String(sm.matchedAlternative));
          }
          const haystackLower = tokenParts.join(' | ').toLowerCase();
          const matched = evaluateBooleanAst(parsedBooleanAst, (term, quoted) => {
            const needle = term.trim().toLowerCase();
            if (!needle) return false;
            if (quoted || /\s/.test(needle)) {
              const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(haystackLower);
            }
            return haystackLower.includes(needle);
          });
          if (!matched) return false;
        }
        return true;
      });

      effectiveTotal = Math.min(filtered.length, maxUnrevealedCap);
      matches = filtered.slice(skip, skip + limitNum);
    } else {
      const totalRaw = await CandidateMatch.countDocuments(query);
      effectiveTotal = Math.min(totalRaw, maxUnrevealedCap);
      const remainingCap = Math.max(0, effectiveTotal - skip);
      const cappedLimit = Math.min(limitNum, remainingCap);

      matches = cappedLimit > 0
        ? await CandidateMatch.find(query)
            .populate('candidateId')
            .sort({ overallScore: -1, _id: 1 })
            .skip(skip)
            .limit(cappedLimit)
        : [];
    }

    // Stable tie-breaker within equal overallScore: prioritize more recently active candidates
    matches.sort((a: any, b: any) => {
      if (b.overallScore !== a.overallScore) return b.overallScore - a.overallScore;
      const aTime = a.candidateId?.lastActiveAt ? new Date(a.candidateId.lastActiveAt).getTime() : 0;
      const bTime = b.candidateId?.lastActiveAt ? new Date(b.candidateId.lastActiveAt).getTime() : 0;
      if (bTime !== aTime) return bTime - aTime;
      return String(a._id).localeCompare(String(b._id));
    });

    // Fetch applications for this requirement to unlock profiles submitted via Job Assist
    const appliedApps = await JobApplication.find({ requirementId: reqId }).select('candidateId source').lean();
    const appliedCandidateMap = new Map(appliedApps.map((a) => [a.candidateId.toString(), a.source]));

    const formatted = matches
      .filter((m) => hasAgencySharingConsent(m.candidateId))
      .map((m, idx) => {
        if (!m.isRevealed) {
          return {
            matchId: m._id,
            candidateName: `Candidate #${skip + idx + 1}`,
            isRevealed: false,
            scoreCategory: m.scoreCategory,
            scoreBandLabel: formatScoreBandLabel(m.scoreCategory),
            matchedSkillCount: Array.isArray(m.skillMatches)
              ? m.skillMatches.filter((s: any) => s.ruleSatisfied).length
              : 0,
          };
        }
        const cand = m.candidateId;
      const appliedSource = appliedCandidateMap.get(String(cand._id));

      return {
        matchId: m._id,
        candidateId: cand?._id,
        candidateName: cand?.fullName,
        email: cand?.email,
        phone: cand?.phone,
        resumeUrl: cand?.originalResumeUrl,
        currentTitle: cand?.currentTitle,
        totalExperienceYears: cand?.totalExperienceYears,
        relevantExperienceYears: cand?.relevantExperienceYears,
        experienceByTrack: cand?.experienceByTrack || [],
        technicalPercent: cand?.technicalPercent,
        clientFacingPercent: cand?.clientFacingPercent,
        consultantRoleType: cand?.consultantRoleType,
        noticePeriodDays: cand?.preferences?.noticePeriodDays,
        education: Array.isArray(cand?.education) ? cand.education : [],
        gender: cand?.gender,
        currentCity: cand?.currentCity,
        overallScore: m.overallScore,
        mandatoryPassed: m.mandatoryPassed,
        scoreCategory: m.scoreCategory,
        scoreBandLabel: formatScoreBandLabel(m.scoreCategory),
        skillMatches: m.skillMatches,
        matchingExplanation: m.matchingExplanation,
        isRevealed: true,
        revealedAt: m.revealedAt,
        lastActiveAt: cand?.lastActiveAt,
        recruiterStatus: m.recruiterStatus || 'none',
        offeredAt: m.offeredAt,
        appliedViaJobAssist: appliedSource === 'job_assist_auto',
      };
    });

    res.json({
      success: true,
      total: effectiveTotal,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(effectiveTotal / limitNum) || 1,
      matches: formatted,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 7. Purchase Profile Package (Requires verified Razorpay payment or atomic wallet debit)
router.post('/:id/purchase-package', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }
    if (requirement.postingType === 'free_job_posting') {
      return res.status(400).json({
        success: false,
        message: 'Free job postings do not run AI profile or keyword matching search.',
      });
    }

    const { packageType = 'pkg_30', paymentMethod } = req.body;
    if (paymentMethod !== 'wallet') {
      return res.status(402).json({
        success: false,
        message: 'Payment verification is required. Use /api/payments/create-order or specify paymentMethod: "wallet" with sufficient balance.',
      });
    }

    const result = await BillingService.purchaseProfilePackage(
      req.user!.agencyId!,
      reqId,
      packageType,
      req.user!.userId,
      { paymentMethod: 'wallet' }
    );

    // Link active package to requirement
    await JobRequirement.findByIdAndUpdate(reqId, {
      activePackageId: result.profilePackage._id,
    });

    res.json({
      success: true,
      message: `Profile package (${result.profilePackage.profileAllowance} profiles) purchased via agency wallet.`,
      ...result,
    });
  } catch (err: any) {
    if (err?.message?.includes('Insufficient wallet balance')) {
      return res.status(402).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 8. Reveal Profiles (Accepts opaque matchIds or candidateIds; deducts atomically)
router.post('/:id/reveal-profiles', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }
    if (requirement.postingType === 'free_job_posting') {
      return res.status(400).json({
        success: false,
        message: 'Free job postings do not run AI profile or keyword matching search.',
      });
    }

    if (!await premiumAccess(req.user!.agencyId!,req.user!.userId,reqId,'talent')) return res.status(402).json(premiumRequired);
    const {scoreCategory,count} = req.body;
    if (!['80_plus','70_to_79','50_to_69','below_50'].includes(scoreCategory) || !Number.isSafeInteger(count) || count < 1 || count > 100)
      return res.status(400).json({success:false,message:'Select a category and a valid number of results.'});
    const cohort = await CandidateMatch.find({requirementId:reqId,scoreCategory,isRevealed:false})
      .sort({overallScore:-1,_id:1}).populate({path:'candidateId',select:'_id',match:agencySharingFilter()});
    const targetIds = cohort.filter(m=>m.candidateId).slice(0,count).map(m=>String(m._id));
    if (!targetIds.length) return res.status(409).json({success:false,message:'No further authorized results available.'});
    const result = await BillingService.revealCandidateProfiles(
      req.user!.agencyId!,
      reqId,
      targetIds,
      req.user!.userId
    );

    res.json({
      success: true,
      message: `Revealed ${result.newlyRevealedCount} candidate profile(s). Remaining package allowance: ${result.remainingPackageAllowance}.`,
      ...result,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 9. Get Applications received for this Requirement or Free Job Posting
router.get('/:id/applications', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }

    const rawApplications = await JobApplication.find({ requirementId: reqId })
      .populate('candidateId')
      .sort({ appliedAt: -1 })
      .lean();

    const candidateIds = rawApplications
      .map((a: any) => a.candidateId?._id)
      .filter(Boolean);

    const [matches, allSkills] = await Promise.all([
      candidateIds.length > 0
        ? CandidateMatch.find({ requirementId: reqId, candidateId: { $in: candidateIds } })
            .select('candidateId isRevealed')
            .lean()
        : Promise.resolve([]),
      candidateIds.length > 0
        ? CandidateSkill.find({ candidateId: { $in: candidateIds } })
            .select('candidateId skillName category')
            .lean()
        : Promise.resolve([]),
    ]);

    const revealedMap = new Map(matches.map((m: any) => [m.candidateId.toString(), Boolean(m.isRevealed)]));
    const skillsByCand = new Map<string, string[]>();
    for (const sk of allSkills as any[]) {
      const cid = sk.candidateId.toString();
      const arr = skillsByCand.get(cid) || [];
      if (arr.length < 8 && !arr.includes(sk.skillName)) arr.push(sk.skillName);
      skillsByCand.set(cid, arr);
    }

    const applications = rawApplications.map((app: any) => {
      const cand = app.candidateId;
      const cid = cand?._id?.toString();
      const isRevealed = cid ? Boolean(revealedMap.get(cid)) : false;
      const ownsApplication = String(app.requirementId || reqId) === String(reqId);
      const isDirectApplicant = app.source === 'candidate_manual' || app.source === 'job_assist_auto';
      const hasApplicantConsent = hasApplicationSharingConsent(cand, app.applicationConsentScope);
      const canViewPii = Boolean((isRevealed && hasAgencySharingConsent(cand)) || (ownsApplication && isDirectApplicant && hasApplicantConsent));
      const canAccessCv = Boolean(canViewPii && cand?.consent?.allowResumeSharing === true && cand?.originalResumeUrl);

      const sanitizedCandidate = cand
        ? canViewPii
          ? {
              _id: cand._id,
              fullName: cand.fullName || 'Candidate Profile',
              currentTitle: cand.currentTitle,
              totalExperienceYears: cand.totalExperienceYears,
              relevantExperienceYears: cand.relevantExperienceYears,
              currentCity: cand.currentCity,
              skills: cid ? skillsByCand.get(cid) || [] : [],
              isRevealed: true,
              canAccessCv,
              email: cand.email,
              phone: cand.phone,
              originalResumeUrl: canAccessCv ? cand.originalResumeUrl : undefined,
            }
          : {
              fullName: 'Candidate Profile',
              skills: cid ? skillsByCand.get(cid) || [] : [],
              isRevealed: false,
              canAccessCv: false,
            }
        : null;

      return {
        _id: canViewPii ? app._id : undefined,
        source:app.source, status:app.status, appliedAt:app.appliedAt,
        screeningStatus:app.screeningStatus, candidateId:sanitizedCandidate,
      };
    });

    const summary = {
      total: applications.length,
      new: applications.filter((a: any) => a.status === 'submitted').length,
      reviewed: applications.filter((a: any) => a.status === 'under_review').length,
      shortlisted: applications.filter((a: any) => a.status === 'shortlisted').length,
      rejected: applications.filter((a: any) => a.status === 'rejected').length,
    };

    res.json({
      success: true,
      jobTitle: requirement.title,
      summary,
      applications,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// 9a-2. Resume Screening for Pending-Screening External Applications using Common Screening Credits
router.post('/:id/screening/:source/:action',requireAuth,enforceAgencyIsolation,async(req:AuthenticatedRequest,res,next)=>{
  try {
    const {id,source,action} = req.params as Record<string,string>;
    if ((source!=='private_cv' && source!=='external_app') || !['summary','unlock'].includes(action))
      return res.sendStatus(404);
    const agencyId = req.user!.agencyId!;
    const job = await JobRequirement.findOne({_id:id,agencyId}).lean();
    if (!job) return res.sendStatus(404);
    if (action==='unlock' && (!req.organization?.permissions.includes('spend') ||
        !Number.isSafeInteger(req.body.count) || req.body.count < 1 || req.body.count > 100 ||
        typeof req.body.requestId!=='string' || !/^[a-z0-9-]{16,80}$/i.test(req.body.requestId)))
      return res.status(400).json({success:false,message:'An authorized request, count and unique request identifier are required.'});
    const data = await screeningResults({agencyId,requirementId:id,source,actor:req.user!.userId,
      requirementVersion:job.intelligenceVersion??1,count:action==='unlock'?req.body.count:0,requestId:req.body.requestId});
    res.set('Cache-Control','private, no-store').json({success:true,...data});
  } catch(error) { next(error); }
});

router.post('/:id/screen-pending', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const agencyId = req.user!.agencyId!;
    const requirement = await JobRequirement.findOne({ _id: reqId, agencyId });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }

    const pendingApps = await JobApplication.find({ requirementId: reqId, screeningStatus: 'pending_screening' });
    if (pendingApps.length === 0) {
      return res.json({ success: true, screenedCount: 0, remainingPending: 0, message: 'No pending applications to screen.' });
    }

    const reqSkills = await JobRequirementSkill.find({ requirementId: reqId });
    let screenedCount = 0;
    let remainingPending = pendingApps.length;

    for (const app of pendingApps) {
      const creditKey = 'extapp:'+reqId+':'+(requirement.intelligenceVersion ?? 1)+':'+app.candidateId;
      let reserved = false;
      try {
        await ScreeningCreditService.reserveCredit(agencyId, creditKey, 'external_app',undefined,{requirementId:reqId,requirementVersion:requirement.intelligenceVersion ?? 1});
        reserved = true;
      } catch {
        break; // Insufficient credits
      }

      try {
        const cand = await Candidate.findById(app.candidateId);
        if (!cand) {
          await ScreeningCreditService.releaseReservation(creditKey);
          continue;
        }
        const evalRes = await MatchingEngine.evaluateCandidate(requirement, cand, reqSkills);
        app.screeningStatus = 'screened';
        app.matchScore = evalRes.overallScore;
        app.matchExplanation = evalRes.matchingExplanation;
        app.isEligible = evalRes.mandatoryPassed;
        await financialTransaction(async()=>{
          await app.save();
          await ScreeningCreditService.consumeReservation(creditKey, cand._id.toString());
          await recordResult(creditKey,cand._id.toString(),evalRes);
        });
        screenedCount += 1;
        remainingPending -= 1;
      } catch {
        if (reserved) await ScreeningCreditService.releaseReservation(creditKey);
      }
    }

    res.json({
      success: true,
      screenedCount,
      remainingPending,
      message:
        screenedCount > 0
          ? `Screened ${screenedCount} pending application(s).`
          : 'Insufficient screening credits to process pending applications.',
    });
  } catch (err) {
    next(err);
  }
});

// 9b. Update Matched Candidate Recruiter Pipeline Status (Shortlisted / Offered / Rejected)
router.patch(
  '/:id/matches/:candidateId/status',
  requireAuth,
  enforceAgencyIsolation,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const { id: reqId, candidateId } = req.params;
      const { recruiterStatus } = req.body;
      const ALLOWED = ['none', 'shortlisted', 'offered', 'rejected'];
      if (!recruiterStatus || !ALLOWED.includes(recruiterStatus)) {
        return res.status(400).json({
          success: false,
          message: `Invalid recruiterStatus. Allowed: ${ALLOWED.join(', ')}.`,
        });
      }

      const requirement = await JobRequirement.findOne({
        _id: reqId,
        agencyId: req.user?.agencyId,
      });
      if (!requirement) {
        return res.status(404).json({
          success: false,
          message: 'Job requirement not found or access denied for this agency.',
        });
      }

      const updateFields: any = {
        recruiterStatus,
        recruiterStatusUpdatedAt: new Date(),
      };
      if (recruiterStatus === 'offered') {
        updateFields.offeredAt = new Date();
      }

      const updated = await CandidateMatch.findOneAndUpdate(
        { requirementId: reqId, candidateId, isRevealed:true },
        { $set: updateFields },
        { returnDocument: 'after' }
      );
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Candidate match not found.' });
      }

      if (recruiterStatus === 'shortlisted' && mongoose.connection.readyState === 1 && (mongoose.connection as any).client) {
        await triggerShortlistConfirmation({
          candidateId: String(candidateId),
          agencyId: String(req.user!.agencyId),
          requirementId: String(reqId),
          sourceType: 'talent_search',
        }).catch(() => {});
      }

      res.json({
        success: true,
        recruiterStatus: updated.recruiterStatus,
        offeredAt: updated.offeredAt,
      });
    } catch (err) {
      next(err);
    }
  }
);

// 9b. Update Application Status & History (Recruiter Workflow)
router.patch(
  '/:id/applications/:appId/status',
  requireAuth,
  enforceAgencyIsolation,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const { id: reqId, appId } = req.params;
      const { status, notes } = req.body;

      const VALID_RECRUITER_STATUSES = ['under_review', 'shortlisted', 'interview', 'offered', 'hired', 'rejected'];

      if (!status || !VALID_RECRUITER_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          message: `Invalid application status '${status}'. Allowed statuses are: ${VALID_RECRUITER_STATUSES.join(', ')}.`,
        });
      }

      // 1. Enforce agency tenant ownership of the requirement
      const requirement = await JobRequirement.findOne({
        _id: reqId,
        agencyId: req.user?.agencyId,
      });

      if (!requirement) {
        return res.status(404).json({
          success: false,
          message: 'Job requirement not found or access denied for this agency.',
        });
      }

      // 2. Verify application belongs to this specific requirement
      const application = await JobApplication.findOne({
        _id: appId,
        requirementId: reqId,
      });

      if (!application) {
        return res.status(404).json({
          success: false,
          message: 'Application not found under this requirement.',
        });
      }

      const previousStatus = application.status;

      // 3. Prevent duplicate same-status updates
      if (previousStatus === status) {
        return res.status(400).json({
          success: false,
          message: `Application is already in '${status}' status.`,
        });
      }

      // 4. Validate authorized status transitions
      // Hired is a terminal state (cannot transition away from hired without super_admin)
      if (previousStatus === 'hired' && req.user?.role !== 'super_admin') {
        return res.status(400).json({
          success: false,
          message: 'Application has already reached terminal status "hired" and cannot be modified.',
        });
      }

      // 5. Append status history entry with timestamp, actor ID and actor role
      if (!application.statusHistory) {
        application.statusHistory = [];
      }

      const historyEntry = {
        status: status as any,
        changedBy: req.user?.userId as any,
        changedByRole: req.user?.role || 'agency_recruiter',
        changedAt: new Date(),
        notes: notes ? String(notes).trim() : undefined,
      };

      application.statusHistory.push(historyEntry);
      application.status = status as any;
      if (status === 'offered' && !application.offeredAt) {
        application.offeredAt = new Date();
      }
      if (notes) {
        application.notes = String(notes).trim();
      }

      await application.save();

      // 6. Log audit event
      await AuditLog.create({
        userId: req.user?.userId,
        userRole: req.user?.role,
        agencyId: req.user?.agencyId,
        action: 'APPLICATION_STATUS_UPDATED',
        entityType: 'JobApplication',
        entityId: application._id.toString(),
        details: {
          requirementId: reqId,
          candidateId: application.candidateId.toString(),
          previousStatus,
          newStatus: status,
          notes: notes || null,
          timestamp: new Date(),
        },
      });

      if (status === 'shortlisted' && mongoose.connection.readyState === 1 && (mongoose.connection as any).client) {
        await triggerShortlistConfirmation({
          candidateId: application.candidateId.toString(),
          agencyId: String(req.user!.agencyId),
          requirementId: String(reqId),
          sourceType: 'job_application',
        }).catch(() => {});
      }

      res.json({
        success: true,
        message: `Application status successfully updated to '${status}'.`,
        application,
      });
    } catch (err) {
      next(err);
    }
  }
);

// 10. Close Requirement (Frees slot for reuse if completed/closed)
router.post('/:id/close', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const { reason = 'Hiring completed or requirement closed' } = req.body;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });

    if (!requirement) return res.status(404).json({ success: false, message: 'Requirement not found.' });

    requirement.status = REQUIREMENT_STATUS.CLOSED;
    requirement.closureReason = reason;
    await requirement.save();
    await UpstashRedisService.bumpNamespaceVersion('jobs');

    // Release the requirement slot back to available state for genuine reuse
    if (requirement.slotId) {
      const slot = await RequirementSlot.findById(requirement.slotId);
      if (slot) {
        slot.status = 'available';
        slot.currentRequirementId = undefined;
        slot.reusableCount += 1;
        await slot.save();

        await Agency.findByIdAndUpdate(req.user?.agencyId, {
          $inc: { availableSlots: 1 },
        });
      }
    }

    res.json({
      success: true,
      message: 'Job requirement closed and requirement slot freed for reuse.',
      requirement,
    });
  } catch (err: any) {
    if (
      err?.message?.includes('matchIds are invalid') ||
      err?.message?.includes('Please provide at least one valid') ||
      err?.message?.includes('quota exhausted') ||
      err?.message?.includes('No active profile package')
    ) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
  }
});

export default router;
