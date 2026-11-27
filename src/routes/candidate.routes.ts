import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { requireAuth, AuthenticatedRequest, canRevealCandidateDetails } from '../middleware/auth.js';
import { upload } from '../middleware/upload.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { Subscription } from '../models/Subscription.js';

const router = Router();

// 1. Upload & Parse Resume
router.post(
  '/upload-resume',
  requireAuth,
  upload.single('resume'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, message: 'No resume document provided.' });
      }

      let candidate = await Candidate.findOne({ userId: req.user?.userId });
      if (!candidate) {
        candidate = await Candidate.create({
          userId: req.user?.userId,
          fullName: req.user?.email.split('@')[0] || 'Candidate',
          email: req.user?.email || '',
        });
      }

      const filePath = req.file.path;
      const rawText = await ResumeParserService.extractRawText(filePath, req.file.mimetype);
      const extractedProfile = await ResumeParserService.parseResumeIntelligence(rawText);

      await ResumeParserService.persistCandidateProfile(
        candidate._id.toString(),
        extractedProfile,
        rawText,
        `/uploads/${req.file.filename}`,
        req.file.originalname
      );

      const [updatedCandidate, projects, skills] = await Promise.all([
        Candidate.findById(candidate._id),
        CandidateProject.find({ candidateId: candidate._id }),
        CandidateSkill.find({ candidateId: candidate._id }),
      ]);

      res.json({
        success: true,
        message: 'Resume parsed successfully. Please review and confirm your extracted profile.',
        candidate: updatedCandidate,
        projects,
        skills,
      });
    } catch (err) {
      next(err);
    }
  }
);

// 2. Get Structured Profile with 3 Skill Categories & Projects
router.get('/profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }

    const [projects, skills, activeSubscription] = await Promise.all([
      CandidateProject.find({ candidateId: candidate._id }).sort({ isCurrent: -1, startDate: -1 }),
      CandidateSkill.find({ candidateId: candidate._id }),
      Subscription.findOne({ candidateId: candidate._id, isActive: true }),
    ]);

    // Group skills into the 3 mandatory categories
    const currentProjectSkills = skills.filter((s) => s.category === 'current_project');
    const previousProjectSkills = skills.filter((s) => s.category === 'previous_project');
    const generalSkills = skills.filter((s) => s.category === 'general');

    res.json({
      success: true,
      candidate,
      projects,
      skills: {
        all: skills,
        currentProjectSkills,
        previousProjectSkills,
        generalSkills,
      },
      subscription: activeSubscription,
    });
  } catch (err) {
    next(err);
  }
});

// 3. Update & Confirm Profile
router.put('/profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const { fullName, phone, currentTitle, totalExperienceYears, currentCity, summary, education, certifications } = req.body;

    if (fullName) candidate.fullName = fullName;
    if (phone) candidate.phone = phone;
    if (currentTitle) candidate.currentTitle = currentTitle;
    if (typeof totalExperienceYears === 'number') candidate.totalExperienceYears = totalExperienceYears;
    if (currentCity) candidate.currentCity = currentCity;
    if (summary) candidate.summary = summary;
    if (education) candidate.education = education;
    if (certifications) candidate.certifications = certifications;

    await candidate.save();
    res.json({ success: true, message: 'Profile updated successfully.', candidate });
  } catch (err) {
    next(err);
  }
});

// 4. Candidate Confirms Profile
router.post('/confirm-profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const [projects, skills] = await Promise.all([
      CandidateProject.find({ candidateId: candidate._id }),
      CandidateSkill.find({ candidateId: candidate._id }),
    ]);

    candidate.isProfileConfirmed = true;
    candidate.confirmedAt = new Date();

    // Snapshot confirmed state
    candidate.confirmedProfileSnapshot = {
      fullName: candidate.fullName,
      currentTitle: candidate.currentTitle,
      totalExperienceYears: candidate.totalExperienceYears,
      currentCity: candidate.currentCity,
      summary: candidate.summary,
      education: candidate.education,
      certifications: candidate.certifications,
      projectsCount: projects.length,
      skillsCount: skills.length,
      confirmedAt: new Date(),
    };

    if (!candidate.profileUpdateHistory) {
      candidate.profileUpdateHistory = [];
    }
    candidate.profileUpdateHistory.push({
      timestamp: new Date(),
      action: 'confirmed',
      summary: candidate.summary,
      skillsCount: skills.length,
      projectsCount: projects.length,
    });

    await candidate.save();

    // Mark all candidate skills as candidateConfirmed
    await CandidateSkill.updateMany(
      { candidateId: candidate._id },
      { $set: { candidateConfirmed: true } }
    );

    res.json({
      success: true,
      message: 'Candidate profile successfully confirmed and activated for intelligent matching.',
      candidate,
    });
  } catch (err) {
    next(err);
  }
});

// 4b. Candidate Project Management (Add, Edit, Delete)
router.post('/projects', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const {
      projectName,
      clientOrCompany,
      role,
      startDate,
      endDate,
      isCurrent,
      durationMonths,
      description,
      responsibilities,
      technologiesUsed,
    } = req.body;

    if (!projectName || !role) {
      return res.status(400).json({ success: false, message: 'Project name and role are required.' });
    }

    const project = await CandidateProject.create({
      candidateId: candidate._id,
      projectName,
      clientOrCompany,
      role,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
      isCurrent: Boolean(isCurrent),
      durationMonths: durationMonths || 12,
      description,
      responsibilities: responsibilities || [],
      technologiesUsed: technologiesUsed || [],
    });

    res.status(201).json({ success: true, message: 'Project added successfully.', project });
  } catch (err) {
    next(err);
  }
});

router.put('/projects/:projectId', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const project = await CandidateProject.findOneAndUpdate(
      { _id: req.params.projectId, candidateId: candidate._id },
      { $set: req.body },
      { new: true }
    );

    if (!project) return res.status(404).json({ success: false, message: 'Project not found.' });

    res.json({ success: true, message: 'Project updated successfully.', project });
  } catch (err) {
    next(err);
  }
});

router.delete('/projects/:projectId', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    await CandidateProject.findOneAndDelete({ _id: req.params.projectId, candidateId: candidate._id });
    res.json({ success: true, message: 'Project removed successfully.' });
  } catch (err) {
    next(err);
  }
});

// 4c. Candidate Skill Management (Add, Edit, Delete)
router.post('/skills', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const { skillName, category, evidenceStrength, yearsExperience, responsibilityEvidence } = req.body;
    if (!skillName || !category) {
      return res.status(400).json({ success: false, message: 'Skill name and category are required.' });
    }

    const skill = await CandidateSkill.create({
      candidateId: candidate._id,
      skillName,
      normalizedSkillName: skillName.toLowerCase().trim(),
      category,
      evidenceStrength: evidenceStrength || 'weak',
      yearsExperience: yearsExperience || 1,
      responsibilityEvidence: responsibilityEvidence || [],
      candidateConfirmed: true,
    });

    res.status(201).json({ success: true, message: 'Skill added successfully.', skill });
  } catch (err) {
    next(err);
  }
});

router.delete('/skills/:skillId', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    await CandidateSkill.findOneAndDelete({ _id: req.params.skillId, candidateId: candidate._id });
    res.json({ success: true, message: 'Skill removed successfully.' });
  } catch (err) {
    next(err);
  }
});

// 5. Update Consent & Preferences
router.put('/consent-preferences', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const { consent, preferences } = req.body;
    if (consent) {
      candidate.consent = {
        ...candidate.consent,
        ...consent,
        consentTimestamp: new Date(),
      };
    }
    if (preferences) {
      candidate.preferences = {
        ...candidate.preferences,
        ...preferences,
      };
    }

    await candidate.save();
    res.json({ success: true, message: 'Consent and preferences updated.', candidate });
  } catch (err) {
    next(err);
  }
});

// 6. Candidate Job Applications (Internal openings)
router.get('/applications', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const applications = await JobApplication.find({ candidateId: candidate._id })
      .populate('requirementId')
      .sort({ appliedAt: -1 });

    res.json({ success: true, applications });
  } catch (err) {
    next(err);
  }
});

// 7. Subscribe to Job Assist (₹200 / 6 months)
router.post('/subscribe-job-assist', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const result = await JobAssistService.subscribeJobAssist(
      candidate._id.toString(),
      req.user!.userId,
      req.body.paymentDetails
    );

    // Immediately trigger internal matching pass for the candidate
    JobAssistService.processAutomatedApplications(candidate._id.toString()).catch((e) =>
      console.error('[JobAssist Pass Error]', e)
    );

    res.json({
      success: true,
      message: 'Job Assist subscription activated! Workessy will now automatically match and submit your authorized profile to suitable internal openings.',
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// 8. Toggle Auto-Apply Authorization
router.post('/toggle-auto-apply', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const { allow } = req.body;
    const result = await JobAssistService.toggleAutoApplyAuthorization(candidate._id.toString(), Boolean(allow));

    res.json({
      success: true,
      message: `Auto-apply authorization ${allow ? 'activated' : 'paused'}.`,
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// 9. Protected Resume Document Download (Enforces Privacy & Reveal Authorization)
router.get('/documents/:candidateId/resume', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidateId = req.params.candidateId as string;
    const candidate = await Candidate.findById(candidateId);
    if (!candidate) {
      return res.status(404).json({ success: false, message: 'Candidate not found.' });
    }

    // Security & Privacy Verification:
    // 1. Is user the candidate themselves?
    const isOwner = req.user?.candidateId === candidateId || req.user?.userId === candidate.userId.toString();
    // 2. Is user Super Admin?
    const isSuperAdmin = req.user?.role === 'super_admin';
    // 3. Is user an Agency recruiter who revealed this candidate or candidate applied to their requirement?
    let isAuthorizedAgency = false;
    if (req.user?.agencyId) {
      const requirementId = typeof req.query.requirementId === 'string' ? req.query.requirementId : undefined;
      isAuthorizedAgency = await canRevealCandidateDetails(req.user.agencyId, candidateId, requirementId);
    }

    if (!isOwner && !isSuperAdmin && !isAuthorizedAgency) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: You do not have authorization to view or download this candidate\'s protected resume document.',
      });
    }

    const internalPath = candidate.internalStoragePath || candidate.originalResumeUrl;
    if (!internalPath) {
      return res.status(404).json({ success: false, message: 'No resume document stored for this candidate.' });
    }

    const storageService = StorageServiceFactory.getStorageService();

    // If file is stored in S3, redirect to time-limited presigned URL
    if (internalPath.startsWith('resumes/') || process.env.STORAGE_TYPE === 's3') {
      try {
        const presignedUrl = await storageService.getDownloadUrl(internalPath, candidate.originalFileName);
        return res.redirect(presignedUrl);
      } catch (s3Err: any) {
        console.warn('[Storage] S3 presign warning, falling back to local inspection:', s3Err.message);
      }
    }

    const filename = path.basename(internalPath);
    const uploadDir = process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads');
    const fullFilePath = path.join(uploadDir, filename);

    if (!fs.existsSync(fullFilePath)) {
      return res.status(404).json({ success: false, message: 'Document file not found on server.' });
    }

    res.download(fullFilePath, candidate.originalFileName || 'Candidate_Resume.pdf');
  } catch (err) {
    next(err);
  }
});

export default router;
