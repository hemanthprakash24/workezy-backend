import { Router } from 'express';
import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import { requireAuth, requireRole, AuthenticatedRequest, canRevealCandidateDetails } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { upload } from '../middleware/upload.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateResumeFile } from '../models/CandidateResumeFile.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { User } from '../models/User.js';
import { AuditLog } from '../models/AuditLog.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { BillingService } from '../services/billingService.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { Subscription } from '../models/Subscription.js';
import { Payment } from '../models/Payment.js';
import { validateFileContent } from '../utils/fileValidation.js';

const router = Router();

// 1. Upload & Parse Resume with Durable Storage Pipeline
router.post(
  '/upload-resume',
  requireAuth,
  requireRole(ROLES.CANDIDATE),
  upload.single('resume'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ success: false, message: 'No resume document provided.' });
      }

      // 1. Content & Magic-Byte Validation (Never trust filename/mimetype alone)
      const validation = validateFileContent(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype
      );

      if (!validation.isValid) {
        return res.status(400).json({
          success: false,
          message: validation.error || 'Invalid file format or corrupted document content.',
        });
      }

      let candidate = await Candidate.findOne({ userId: req.user?.userId });
      if (!candidate) {
        candidate = await Candidate.create({
          userId: req.user?.userId,
          fullName: req.user?.email.split('@')[0] || 'Candidate',
          email: req.user?.email || '',
        });
      }

      // Record old storage path for atomic replacement cleanup
      const oldStoragePath = candidate.internalStoragePath;

      // 2. Extract Raw Text (directly from memory buffer)
      const rawText = await ResumeParserService.extractRawText(
        req.file.buffer,
        validation.detectedMime || req.file.mimetype,
        req.file.originalname
      );

      if (!rawText || rawText.trim().length < 20) {
        return res.status(422).json({
          success: false,
          message:
            'Unable to extract readable text from this resume. If this is a scanned or image-only PDF, please upload a text-selectable PDF or DOCX file (or ensure GEMINI_API_KEY is configured on the server).',
        });
      }

      // 3. Parse Resume Intelligence
      const extractedProfile = await ResumeParserService.parseResumeIntelligence(rawText);

      // 4. Upload to Durable Storage (S3 or configured durable storage)
      const storageService = StorageServiceFactory.getStorageService();
      const storageResult = await storageService.uploadFile(
        req.file.buffer,
        req.file.originalname,
        validation.detectedMime || req.file.mimetype,
        'resumes'
      );

      // 5. Persist candidate profile with durable storage metadata in MongoDB
      try {
        await ResumeParserService.persistCandidateProfile(
          candidate._id.toString(),
          extractedProfile,
          rawText,
          storageResult.storagePath,
          req.file.originalname,
          {
            storageType: storageResult.storageType,
            mimeType: validation.detectedMime || req.file.mimetype,
            fileSizeBytes: storageResult.fileSize,
          }
        );

        // Also store original PDF/Word resume binary in MongoDB for durable backup & download
        await CandidateResumeFile.findOneAndUpdate(
          { candidateId: candidate._id },
          {
            $set: {
              originalFileName: req.file.originalname,
              mimeType: validation.detectedMime || req.file.mimetype,
              fileSizeBytes: req.file.buffer.length,
              data: req.file.buffer,
            },
          },
          { upsert: true, new: true }
        );
      } catch (dbErr) {
        // Compensating transaction: Clean up newly uploaded object if database persistence fails
        try {
          await storageService.deleteFile(storageResult.storagePath);
        } catch (cleanupErr: any) {
          console.warn(`[Storage] Failed to rollback orphaned upload ${storageResult.storagePath}:`, cleanupErr.message);
        }
        throw dbErr;
      }

      // 6. Safe Cleanup: Delete old resume object ONLY after new one is successfully committed in DB
      if (oldStoragePath && oldStoragePath !== storageResult.storagePath) {
        try {
          await storageService.deleteFile(oldStoragePath);
        } catch (cleanupErr: any) {
          console.warn(`[Storage] Old resume cleanup notice for ${oldStoragePath}:`, cleanupErr.message);
          // Non-fatal: do not fail request or corrupt candidate record
        }
      }

      const [updatedCandidate, projects, skills] = await Promise.all([
        Candidate.findById(candidate._id),
        CandidateProject.find({ candidateId: candidate._id }),
        CandidateSkill.find({ candidateId: candidate._id }),
      ]);

      res.json({
        success: true,
        message: 'Resume parsed and stored durably. Please review and confirm your extracted profile.',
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
router.get('/profile', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }

    // Opening the profile marks the candidate as recently active for recruiter prioritization
    const now = new Date();
    candidate.lastActiveAt = now;
    await Candidate.updateOne({ _id: candidate._id }, { $set: { lastActiveAt: now } });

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
router.put('/profile', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const {
      fullName,
      email,
      phone,
      linkedinUrl,
      githubUrl,
      portfolioUrl,
      currentTitle,
      totalExperienceYears,
      currentCity,
      summary,
      education,
      certifications,
      noticePeriodDays,
      currentSalaryLPA,
      expectedSalaryLPA,
      targetLocations,
      gender,
    } = req.body;

    if (fullName) candidate.fullName = fullName;
    if (email) candidate.email = String(email).trim().toLowerCase();
    if (phone) candidate.phone = phone;
    if (linkedinUrl !== undefined) candidate.linkedinUrl = linkedinUrl;
    if (githubUrl !== undefined) candidate.githubUrl = githubUrl;
    if (portfolioUrl !== undefined) candidate.portfolioUrl = portfolioUrl;
    if (currentTitle) candidate.currentTitle = currentTitle;
    if (totalExperienceYears !== undefined && totalExperienceYears !== null && totalExperienceYears !== '') {
      const parsedExp = Number(totalExperienceYears);
      if (Number.isFinite(parsedExp) && parsedExp >= 0) {
        candidate.totalExperienceYears = Math.round(parsedExp * 10) / 10;
      }
    }
    if (currentCity !== undefined) candidate.currentCity = currentCity;
    if (summary !== undefined) candidate.summary = summary;
    if (Array.isArray(education)) candidate.education = education;
    if (Array.isArray(certifications)) candidate.certifications = certifications;
    if (gender) candidate.gender = gender;

    const ensurePreferences = () => {
      if (!candidate.preferences) {
        candidate.preferences = {
          targetJobTitles: [],
          targetLocations: [],
          openToRemote: true,
          preferredEmploymentType: 'full_time',
        };
      }
    };

    if (noticePeriodDays !== undefined && noticePeriodDays !== null && noticePeriodDays !== '') {
      ensurePreferences();
      candidate.preferences.noticePeriodDays = Number(noticePeriodDays);
    }
    if (currentSalaryLPA !== undefined && currentSalaryLPA !== null && currentSalaryLPA !== '') {
      const parsedCurrentCtc = Number(currentSalaryLPA);
      if (Number.isFinite(parsedCurrentCtc) && parsedCurrentCtc >= 0) {
        ensurePreferences();
        candidate.preferences.currentSalaryLPA = Math.round(parsedCurrentCtc * 100) / 100;
      }
    }
    if (expectedSalaryLPA !== undefined && expectedSalaryLPA !== null && expectedSalaryLPA !== '') {
      const parsedExpectedCtc = Number(expectedSalaryLPA);
      if (Number.isFinite(parsedExpectedCtc) && parsedExpectedCtc >= 0) {
        ensurePreferences();
        candidate.preferences.expectedSalaryLPA = Math.round(parsedExpectedCtc * 100) / 100;
      }
    }
    if (targetLocations !== undefined) {
      ensurePreferences();
      const locArray = Array.isArray(targetLocations)
        ? targetLocations
        : String(targetLocations).split(',');
      candidate.preferences.targetLocations = Array.from(
        new Set(locArray.map((l: any) => String(l || '').trim()).filter(Boolean))
      );
    }

    await candidate.save();
    res.json({ success: true, message: 'Profile updated successfully.', candidate });
  } catch (err) {
    next(err);
  }
});

// 3b. Delete Candidate Account & Data (Right to be Forgotten)
router.delete('/profile', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) {
      return res.status(404).json({ success: false, message: 'Candidate profile not found.' });
    }

    const storagePathToClean = candidate.internalStoragePath;
    const candidateId = candidate._id;
    const candidateFullName = candidate.fullName;

    // Helper to perform the database cascade and statutory compliance steps
    const runCascade = async (opts?: { session?: mongoose.ClientSession }) => {
      const hasSession = Boolean(opts?.session);

      // 2a. Delete candidate intelligence entities
      await (hasSession
        ? CandidateSkill.deleteMany({ candidateId }, opts)
        : CandidateSkill.deleteMany({ candidateId }));
      await (hasSession
        ? CandidateProject.deleteMany({ candidateId }, opts)
        : CandidateProject.deleteMany({ candidateId }));
      await (hasSession
        ? CandidateMatch.deleteMany({ candidateId }, opts)
        : CandidateMatch.deleteMany({ candidateId }));
      await (hasSession
        ? JobApplication.deleteMany({ candidateId }, opts)
        : JobApplication.deleteMany({ candidateId }));
      await (hasSession
        ? Subscription.deleteMany({ candidateId }, opts)
        : Subscription.deleteMany({ candidateId }));

      // 2b. Statutory Compliance: Preserve payment and tax records while scrubbing personal identifiable data (PII)
      const paymentUpdate = {
        $set: {
          'metadata.candidateName': '[ANONYMIZED_UPON_DELETION]',
          'metadata.candidateEmail': '[ANONYMIZED_UPON_DELETION]',
          'metadata.candidatePhone': '[ANONYMIZED_UPON_DELETION]',
          'metadata.anonymizedAt': new Date(),
        },
      };
      await (hasSession
        ? Payment.updateMany(
            { $or: [{ candidateId }, { userId: req.user?.userId }] },
            paymentUpdate,
            opts
          )
        : Payment.updateMany(
            { $or: [{ candidateId }, { userId: req.user?.userId }] },
            paymentUpdate
          ));

      // 2c. Delete candidate profile entity
      await (hasSession
        ? Candidate.findByIdAndDelete(candidateId, opts)
        : Candidate.findByIdAndDelete(candidateId));

      // 2d. Anonymize and deactivate User account to prevent orphaned records in Payment/Audit logs
      const userUpdate = {
        $set: {
          fullName: 'Anonymized Candidate',
          email: `deleted_${candidateId}_${Date.now()}@workessy.internal`,
          status: 'suspended',
          isVerified: false,
        },
        $unset: {
          phone: 1,
          passwordHash: 1,
          lastLoginAt: 1,
        },
      };
      await (hasSession
        ? User.findByIdAndUpdate(req.user?.userId, userUpdate, opts)
        : User.findByIdAndUpdate(req.user?.userId, userUpdate));
    };

    // 1. Determine if MongoDB topology supports multi-document transactions (Replica Set / Sharded)
    const client = mongoose.connection.getClient
      ? mongoose.connection.getClient()
      : (mongoose.connection as any).client;
    const topologyType = client?.topology?.description?.type;
    const supportsTransactions =
      topologyType === 'ReplicaSetWithPrimary' ||
      topologyType === 'Sharded' ||
      topologyType === 'LoadBalanced';

    if (supportsTransactions) {
      let session: mongoose.ClientSession | null = null;
      try {
        session = await mongoose.startSession();
        session.startTransaction();
        await runCascade({ session });
        await session.commitTransaction();
      } catch (txErr: any) {
        if (session) {
          try {
            await session.abortTransaction();
          } catch (_) {}
        }
        console.error(
          `[Candidate Deletion] Transaction failed for ${candidateId}: ${txErr.message}`
        );
        return res.status(500).json({
          success: false,
          message: 'Failed to safely delete candidate profile. Database changes rolled back.',
          error: txErr.message,
        });
      } finally {
        if (session) {
          try {
            await session.endSession();
          } catch (_) {}
        }
      }
    } else {
      // Standalone MongoDB (local dev / CI without replica set): Execute clean sequential cascade
      try {
        await runCascade();
      } catch (seqErr: any) {
        console.error(
          `[Candidate Deletion] Sequential cascade failed for ${candidateId}: ${seqErr.message}`
        );
        return res.status(500).json({
          success: false,
          message: 'Failed to safely delete candidate profile.',
          error: seqErr.message,
        });
      }
    }

    // 3. Physical Storage Cleanup with Retry & Failure Logging (Only after DB commit)
    let storagePurged = false;
    let storageAttempts = 0;
    let lastStorageErr: any = null;

    if (storagePathToClean) {
      const storageService = StorageServiceFactory.getStorageService();
      while (storageAttempts < 3 && !storagePurged) {
        storageAttempts++;
        try {
          await storageService.deleteFile(storagePathToClean);
          storagePurged = true;
        } catch (sErr: any) {
          lastStorageErr = sErr;
          console.warn(
            `[Candidate Deletion] Storage cleanup attempt ${storageAttempts}/3 failed for ${storagePathToClean}: ${sErr.message}`
          );
          if (storageAttempts < 3) {
            await new Promise((resolve) => setTimeout(resolve, 200 * storageAttempts));
          }
        }
      }

      if (!storagePurged) {
        // Log critical audit failure so administrative/ops workers can sweep unlinked storage object
        await AuditLog.create({
          userId: req.user?.userId,
          userRole: 'candidate',
          action: 'STORAGE_CLEANUP_FAILED',
          entityType: 'Candidate',
          entityId: candidateId.toString(),
          details: {
            storagePath: storagePathToClean,
            attempts: storageAttempts,
            error: lastStorageErr?.message,
            timestamp: new Date(),
          },
        });
      }
    } else {
      storagePurged = true;
    }

    // 4. Log successful account deletion audit event
    await AuditLog.create({
      userId: req.user?.userId,
      userRole: 'candidate',
      action: 'CANDIDATE_ACCOUNT_DELETED',
      entityType: 'Candidate',
      entityId: candidateId.toString(),
      details: {
        candidateName: candidateFullName,
        storagePurged,
        storagePath: storagePathToClean || null,
        financialRecordsPreserved: true,
        timestamp: new Date(),
      },
    });

    res.json({
      success: true,
      message:
        'Candidate account, resumes, and associated intelligence data permanently deleted. Financial records anonymized for statutory compliance.',
      storagePurged,
    });
  } catch (err) {
    next(err);
  }
});

// 4. Candidate Confirms Profile
router.post('/confirm-profile', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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
router.post('/projects', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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

router.put('/projects/:projectId', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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

router.delete('/projects/:projectId', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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
router.post('/skills', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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

router.delete('/skills/:skillId', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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
router.put('/consent-preferences', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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
router.get('/applications', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const applications = await JobApplication.find({ candidateId: candidate._id })
      .populate('requirementId')
      .select('-notes') // Hide internal agency recruiter notes from candidates
      .sort({ appliedAt: -1 });

    res.json({ success: true, applications });
  } catch (err) {
    next(err);
  }
});

// 7. Subscribe to Job Assist (₹200 / 6 months with verified payment)
router.post('/subscribe-job-assist', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const { orderId, paymentId, signature } = req.body;
    if (!orderId || !paymentId || !signature) {
      return res.status(400).json({
        success: false,
        message: 'Payment verification failed: orderId, paymentId, and signature are required.',
      });
    }

    // Verify HMAC signature
    const isValid = BillingService.verifyRazorpaySignature(orderId, paymentId, signature);
    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: 'Invalid Razorpay payment signature. Payment could not be verified.',
      });
    }

    // Verify order exists, belongs to authenticated candidate, and is for job_assist
    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment order record not found.' });
    }
    if (payment.userId && payment.userId.toString() !== req.user?.userId) {
      return res.status(403).json({ success: false, message: 'Forbidden: Payment order does not belong to you.' });
    }
    if (payment.itemType && payment.itemType !== 'job_assist') {
      return res.status(400).json({ success: false, message: 'Invalid order type for Job Assist subscription.' });
    }
    if (payment.status === 'paid') {
      return res.json({
        success: true,
        alreadyFulfilled: true,
        message: 'Job Assist subscription was already activated for this payment.',
      });
    }

    if (mongoose.connection.readyState === 1) {
      const reusedPayment = await Payment.findOne({ paymentId, status: 'paid', orderId: { $ne: orderId } }).lean();
      if (reusedPayment) {
        return res.status(409).json({ success: false, message: 'This payment ID has already been used.' });
      }
    }

    const claimed = await Payment.findOneAndUpdate(
      { orderId, status: { $ne: 'paid' } },
      { status: 'paid', paymentId, signature, paymentMethod: 'razorpay' }
    );
    if (!claimed) {
      return res.json({
        success: true,
        alreadyFulfilled: true,
        message: 'Job Assist subscription was already activated for this payment.',
      });
    }

    const result = await JobAssistService.subscribeJobAssist(
      candidate._id.toString(),
      req.user!.userId,
      { paymentId, orderId }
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
router.post('/toggle-auto-apply', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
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
    const presignedTtlSec = Math.min(300, Math.max(120, Number(process.env.RESUME_PRESIGNED_TTL_SEC) || 180));

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    // 1. If stored in object storage (B2/S3) or configured for S3/B2 presigned retrieval, redirect to time-limited presigned URL
    const isS3 =
      candidate.storageType === 's3' ||
      internalPath.startsWith('resumes/') ||
      internalPath.startsWith('prod/') ||
      internalPath.startsWith('staging/') ||
      internalPath.startsWith('dev/') ||
      process.env.STORAGE_TYPE === 's3' ||
      process.env.STORAGE_PROVIDER === 'b2';
    if (isS3) {
      try {
        const downloadUrl = await storageService.getDownloadUrl(internalPath, candidate.originalFileName, presignedTtlSec);
        if (downloadUrl.startsWith('http://') || downloadUrl.startsWith('https://')) {
          return res.redirect(downloadUrl);
        }
      } catch (s3Err: any) {
        const legacyS3 = StorageServiceFactory.getLegacyS3FallbackService();
        if (legacyS3) {
          try {
            const legacyUrl = await legacyS3.getDownloadUrl(internalPath, candidate.originalFileName, presignedTtlSec);
            if (legacyUrl.startsWith('http://') || legacyUrl.startsWith('https://')) {
              return res.redirect(legacyUrl);
            }
          } catch {
            // Fall through to stream/local
          }
        }
        console.warn('[Storage] Object storage presign warning, falling back to stream/local:', s3Err.message);
      }
    }

    // 2. Direct Stream or Local File Delivery via Storage Service
    try {
      const fileInfo = await storageService.getFileStreamOrPath(internalPath);
      if (fileInfo.isLocal && fileInfo.localPath) {
        if (!fs.existsSync(fileInfo.localPath)) {
          return res.status(404).json({ success: false, message: 'Document file not found on storage server.' });
        }
        return res.download(fileInfo.localPath, candidate.originalFileName || 'Candidate_Resume.pdf');
      } else if (fileInfo.stream) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${candidate.originalFileName || 'Candidate_Resume.pdf'}"`
        );
        res.setHeader('Content-Type', candidate.mimeType || 'application/pdf');
        return fileInfo.stream.pipe(res);
      }
    } catch (storageErr: any) {
      console.warn(`[Storage] Storage service stream error for ${internalPath}:`, storageErr.message);
    }

    // 3. Backwards-compatibility fallback for legacy local paths
    const filename = path.basename(internalPath);
    const uploadDir = process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads');
    const fullFilePath = path.join(uploadDir, filename);

    if (fs.existsSync(fullFilePath)) {
      return res.download(fullFilePath, candidate.originalFileName || 'Candidate_Resume.pdf');
    }

    // 4. Durable MongoDB binary fallback (ensures uploaded PDF/Word CVs are always downloadable)
    const dbResume = await CandidateResumeFile.findOne({ candidateId: candidate._id });
    if (dbResume && dbResume.data) {
      const safeName = (dbResume.originalFileName || candidate.originalFileName || 'Candidate_Resume.pdf').replace(/"/g, '');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Content-Type', dbResume.mimeType || candidate.mimeType || 'application/pdf');
      return res.send(dbResume.data);
    }

    res.status(404).json({ success: false, message: 'Document file not found on server.' });
  } catch (err) {
    next(err);
  }
});

export default router;
