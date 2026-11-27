import { Router } from 'express';
import { requireAuth, AuthenticatedRequest, enforceAgencyIsolation } from '../middleware/auth.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { Agency } from '../models/Agency.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { Candidate } from '../models/Candidate.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { JobApplication } from '../models/JobApplication.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { BillingService } from '../services/billingService.js';
import { REQUIREMENT_STATUS, MATCH_RULES } from '../config/constants.js';

const router = Router();

// 1. Analyze Job Description with JD Intelligence
router.post('/analyze-jd', requireAuth, enforceAgencyIsolation, async (req, res, next) => {
  try {
    const { title, description } = req.body;
    if (!title || !description) {
      return res.status(400).json({ success: false, message: 'Job title and description are required.' });
    }

    const analyzed = await JDIntelligenceService.analyzeJobDescription(title, description);
    res.json({ success: true, analysis: analyzed });
  } catch (err) {
    next(err);
  }
});

// 2. Create Requirement (Consumes 1 Available Slot)
router.post('/', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    const {
      clientId,
      title,
      description,
      minExperienceYears,
      maxExperienceYears,
      location,
      openToRemote,
      minSalaryLPA,
      maxSalaryLPA,
      noticePeriodDaysMax,
      employmentType,
      openingsCount,
      skills,
    } = req.body;

    if (!clientId || !title || !description) {
      return res.status(400).json({ success: false, message: 'Client, title, and description are required.' });
    }

    const agency = await Agency.findById(agencyId);
    if (!agency) return res.status(404).json({ success: false, message: 'Agency not found.' });

    // Check available slot
    let availableSlot = await RequirementSlot.findOne({ agencyId, status: 'available' });

    if (!availableSlot) {
      if (agency.availableSlots <= 0) {
        return res.status(402).json({
          success: false,
          message: 'No available requirement slots. Please purchase requirement slots to activate a new job requirement.',
        });
      }
      // Create slot from available allowance
      availableSlot = await RequirementSlot.create({
        agencyId,
        slotCode: `SLOT-${Date.now().toString(36).toUpperCase()}`,
        status: 'available',
        pricePaidRupees: 2500,
        purchaseDate: new Date(),
      });
    }

    const pricing = await BillingService.getPricingSettings();
    const validityDays = pricing.defaultSlotValidityDays || 30;
    const expiresAt = new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000);

    const requirement = await JobRequirement.create({
      agencyId,
      clientId,
      createdById: req.user?.userId,
      title,
      description,
      minExperienceYears: minExperienceYears || 0,
      maxExperienceYears: maxExperienceYears || 30,
      location: location || 'Bengaluru',
      openToRemote: Boolean(openToRemote),
      minSalaryLPA,
      maxSalaryLPA,
      noticePeriodDaysMax,
      employmentType: employmentType || 'full_time',
      openingsCount: openingsCount || 1,
      status: REQUIREMENT_STATUS.ACTIVE,
      slotId: availableSlot._id,
      slotOccupiedAt: new Date(),
      expiresAt,
    });

    // Mark slot occupied
    availableSlot.status = 'occupied';
    availableSlot.currentRequirementId = requirement._id;
    availableSlot.activatedDate = new Date();
    availableSlot.expiresDate = expiresAt;
    await availableSlot.save();

    agency.availableSlots = Math.max(0, agency.availableSlots - 1);
    await agency.save();

    // Save requirement skills with recruiter-controlled match rules
    if (skills && Array.isArray(skills)) {
      for (const sk of skills) {
        await JobRequirementSkill.create({
          requirementId: requirement._id,
          skillName: sk.skillName,
          normalizedSkillName: sk.skillName.toLowerCase(),
          matchRule: sk.matchRule || MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
          minYearsExperience: sk.minYearsExperience || 0,
          weight: sk.weight || 5,
        });
      }
    }

    // Automatically run initial matching pass
    MatchingEngine.runMatchingForRequirement(requirement._id.toString()).catch((e) =>
      console.error('[Initial Match Pass Error]', e)
    );

    res.status(201).json({
      success: true,
      message: 'Job requirement created and slot activated successfully.',
      requirement,
    });
  } catch (err) {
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
  } catch (err) {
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
      ProfilePackage.findOne({ requirementId: requirement._id, status: 'active' }),
    ]);

    // Compute live match-quality distribution
    const matches = await CandidateMatch.find({ requirementId: requirement._id }).lean();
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
      distribution,
    });
  } catch (err) {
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

    if (minExperienceYears !== undefined && Math.abs(minExperienceYears - requirement.minExperienceYears) > 2) {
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

    await requirement.save();

    // Update skills if provided
    if (skills && Array.isArray(skills)) {
      await JobRequirementSkill.deleteMany({ requirementId: requirement._id });
      for (const sk of skills) {
        await JobRequirementSkill.create({
          requirementId: requirement._id,
          skillName: sk.skillName,
          normalizedSkillName: sk.skillName.toLowerCase(),
          matchRule: sk.matchRule || MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
          minYearsExperience: sk.minYearsExperience || 0,
          weight: sk.weight || 5,
        });
      }
    }

    // Re-evaluate candidates with updated rules
    MatchingEngine.runMatchingForRequirement(requirement._id.toString()).catch((e) =>
      console.error('[Requirement Update Re-match Error]', e)
    );

    res.json({
      success: true,
      message: 'Requirement updated successfully.',
      requirement,
    });
  } catch (err) {
    next(err);
  }
});

// 5. Trigger Project-to-Requirement Intelligence Matching
router.post('/:id/match', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }

    const result = await MatchingEngine.runMatchingForRequirement(reqId);
    res.json({
      success: true,
      message: 'Candidate matching intelligence pass completed.',
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// 6. Get Matched Candidates (With tier filters & privacy masking)
router.get('/:id/matches', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const reqId = req.params.id as string;
    const requirement = await JobRequirement.findOne({
      _id: reqId,
      agencyId: req.user?.agencyId,
    });
    if (!requirement) {
      return res.status(404).json({ success: false, message: 'Requirement not found or access denied.' });
    }

    const { tier } = req.query;
    const query: any = { requirementId: reqId };

    if (tier && ['80_plus', '70_to_79', '50_to_69', 'below_50'].includes(tier as string)) {
      query.scoreCategory = tier;
    }

    const matches = await CandidateMatch.find(query)
      .populate('candidateId')
      .sort({ overallScore: -1 });

    // Fetch applications for this requirement to unlock profiles submitted via Job Assist
    const appliedApps = await JobApplication.find({ requirementId: reqId }).select('candidateId source').lean();
    const appliedCandidateMap = new Map(appliedApps.map((a) => [a.candidateId.toString(), a.source]));

    // Format profiles: Mask private contact details UNLESS revealed or candidate applied!
    const formatted = matches.map((m) => {
      const cand: any = m.candidateId;
      const appliedSource = cand ? appliedCandidateMap.get(cand._id.toString()) : undefined;
      const isRevealed = m.isRevealed || Boolean(appliedSource);

      return {
        matchId: m._id,
        candidateId: cand?._id,
        // Anonymous masking if not revealed
        candidateName: isRevealed ? cand?.fullName : `Candidate #${cand?._id.toString().slice(-4).toUpperCase()}`,
        email: isRevealed ? cand?.email : '***@***.com (Reveal to view)',
        phone: isRevealed ? cand?.phone : '********** (Reveal to view)',
        resumeUrl: isRevealed ? cand?.originalResumeUrl : undefined,
        currentTitle: cand?.currentTitle,
        totalExperienceYears: cand?.totalExperienceYears,
        currentCity: cand?.currentCity,
        overallScore: m.overallScore,
        mandatoryPassed: m.mandatoryPassed,
        scoreCategory: m.scoreCategory,
        skillMatches: m.skillMatches,
        matchingExplanation: m.matchingExplanation,
        isRevealed,
        revealedAt: m.revealedAt,
        appliedViaJobAssist: appliedSource === 'job_assist_auto',
      };
    });

    res.json({ success: true, matches: formatted });
  } catch (err) {
    next(err);
  }
});

// 7. Purchase Profile Package (₹999 / ₹1260)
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

    const { packageType = 'pkg_30' } = req.body;
    const result = await BillingService.purchaseProfilePackage(
      req.user!.agencyId!,
      reqId,
      packageType,
      req.user!.userId
    );

    // Link active package to requirement
    await JobRequirement.findByIdAndUpdate(reqId, {
      activePackageId: result.profilePackage._id,
    });

    res.json({
      success: true,
      message: `Profile package (${packageType === 'pkg_30' ? '30 profiles' : '50 profiles'}) purchased successfully.`,
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// 8. Reveal Profiles (Deducts from package allowance, prevents duplicate billing)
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

    const { candidateIds } = req.body;
    if (!candidateIds || !Array.isArray(candidateIds) || candidateIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Please provide at least one candidate ID to reveal.' });
    }

    const result = await BillingService.revealCandidateProfiles(
      req.user!.agencyId!,
      reqId,
      candidateIds,
      req.user!.userId
    );

    res.json({
      success: true,
      message: `Revealed ${result.newlyRevealedCount} candidate profile(s). Remaining package allowance: ${result.remainingPackageAllowance}.`,
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// 9. Get Applications received for this Requirement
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

    const applications = await JobApplication.find({ requirementId: reqId })
      .populate('candidateId')
      .sort({ appliedAt: -1 });

    res.json({ success: true, applications });
  } catch (err) {
    next(err);
  }
});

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
  } catch (err) {
    next(err);
  }
});

export default router;
