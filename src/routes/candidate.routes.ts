import { Router } from 'express';
import mongoose from 'mongoose';
import { runWithOptionalTransaction } from '../utils/mongoTransaction.js';
import fs from 'fs';
import path from 'path';
import { requireAuth, requireRole, AuthenticatedRequest, canRevealCandidateDetails } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { upload } from '../middleware/upload.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateResumeFile } from '../models/CandidateResumeFile.js';
import {CandidateExtraction,reserveExtraction,settleExtraction} from '../services/candidateAllowance.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { User } from '../models/User.js';
import { AuditLog } from '../models/AuditLog.js';
import { beginAttempt, settleAttempt, recordCorrection, type Attempt } from '../services/resumeQuality.js';
import { uploadScope, auditExtraction } from '../services/resumeTelemetry.js';
import { ResumeParserService } from '../services/resumeParser.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { BillingService } from '../services/billingService.js';
import { StorageServiceFactory } from '../services/storageService.js';
import { Subscription } from '../models/Subscription.js';
import { Payment } from '../models/Payment.js';
import { validateFileContent } from '../utils/fileValidation.js';
import { buildSkillPassport } from '../services/skillPassportService.js';
import { analyzeCandidateConsistency, recordCandidateClarification } from '../services/cvConsistencyService.js';
import {
  getAvailabilityConfirmationStatus,
  respondToAvailabilityConfirmation,
} from '../services/candidateConfirmationService.js';
import { computeSha256 } from '../services/extractionCacheService.js';
import { ExtractionQueueService } from '../services/extractionQueueService.js';
import { ExtractionJob } from '../models/ExtractionJob.js';
import { SystemSettings } from '../models/SystemSettings.js';

const router = Router();
import { period,professionalMonths } from '../services/resumeEvidence.js';
import { reviewHistory } from '../services/resumeReview.js';
import { analyzeCareerTracks } from '../services/careerTrackAnalyzer.js';
import type { ICandidate } from '../models/Candidate.js';

async function refreshDerived(candidate:ICandidate,session:mongoose.ClientSession){
  const profile=candidate.resumeIntelligence;
  if(!profile)return;
  const jobs=profile.entries.filter(e=>e.employment&&!['internship','training','personal','academic'].includes(e.type));
  const skills=await CandidateSkill.find({candidateId:candidate._id}).session(session).lean();
  const tracks=analyzeCareerTracks({currentTitle:candidate.currentTitle,summary:candidate.summary,
    totalExperienceYears:candidate.totalExperienceYears,skills,
    projects:jobs.map(e=>({projectName:e.name,role:e.role,responsibilities:e.source.slice(1).map(s=>s.text),
      durationMonths:e.months??0,isCurrent:e.current===true}))});
  candidate.relevantExperienceYears=Math.min(candidate.totalExperienceYears,tracks.relevantExperienceYears);
  candidate.experienceByTrack=tracks.experienceByTrack;
  candidate.technicalPercent=tracks.technicalPercent;
  candidate.clientFacingPercent=tracks.clientFacingPercent;
  candidate.consultantRoleType=tracks.consultantRoleType;
  candidate.roleSpecialization=tracks.roleSpecialization;
  candidate.isProfileConfirmed=false;
  candidate.confirmedAt=undefined;
  candidate.confirmedProfileSnapshot=undefined;
  profile.asOf=new Date(Math.max(Date.now(),Date.parse(profile.asOf)+1)).toISOString();
  candidate.markModified('resumeIntelligence');
  await invalidateMatches(candidate._id as mongoose.Types.ObjectId,session);
}

router.put('/review-history',requireAuth,requireRole(ROLES.CANDIDATE),async(req:AuthenticatedRequest,res,next)=>{
  try{
    const {asOf,line,start,end,company,role,months}=req.body||{};
    const inputDate=typeof start==='string'&&/^\d{4}-(?:0[1-9]|1[012])$/.test(start)&&typeof end==='string'&&/^(?:present|\d{4}-(?:0[1-9]|1[012]))$/.test(end);
    const dates=inputDate?period(start+' to '+end):null;
    const pair=[company,role].every(v=>typeof v==='string'&&v.trim()&&v.length<=120);
    const total=Number.isSafeInteger(months)&&months>=0&&months<=1200;
    if(typeof asOf!=='string'||(!total&&!pair&&!dates?.interval) || ((start||end)&&!dates?.interval) ||
       (dates?.interval && dates.interval[0]<1900*12))return res.status(400).json({message:'Check your dates, title or experience.'});
    const saved=await runWithOptionalTransaction(async session=>{
      const c=await Candidate.findOne({userId:req.user?.userId},'+resumeIntelligence',{session});
      const p=c?.resumeIntelligence;
      if(!c||!p||p.asOf!==asOf)return false;
      p.review??=reviewHistory(p.entries,p.reportedYears,p.professionalMonths,false);
      if(total){
        p.candidateExperience={months,confirmedAt:new Date().toISOString()};
        c.totalExperienceYears=months/12;
        p.review=p.review.filter(q=>q.field!=='experience');
      }else{
        const entry=p.entries.find(e=>e.employment&&e.source[0]?.line===line);
        if(!entry)return false;
        if(pair){
          entry.name=entry.company=company.trim();entry.role=role.trim();
          entry.assignmentOrigin='candidate-confirmed';entry.assignmentConfirmedAt=new Date().toISOString();
        }
        if(dates?.interval){
          Object.assign(entry,dates,{dateOrigin:'candidate-confirmed'});
          // Candidate dates cannot upgrade the strength or recency of documentary evidence.
          await CandidateSkill.updateMany({candidateId:c._id,sourceLine:{$in:entry.source.map(s=>s.line)}},
            {$set:{category:'general'}},{session});
          p.professionalMonths=professionalMonths(p.entries.filter(e=>e.employment&&!['internship','training','academic','personal'].includes(e.type)));
          p.candidateExperience=undefined;c.totalExperienceYears=p.professionalMonths/12;
        }
        c.currentTitle=p.entries.find(e=>e.employment&&e.current)?.role||'';
        p.review=[...p.review.filter(q=>!['employment','dates','experience'].includes(q.field)),
          ...reviewHistory(p.entries,p.reportedYears,p.professionalMonths,false).filter(q=>!p.candidateExperience||q.field!=='experience')];
      }
      await refreshDerived(c,session);
      await c.save({session});
      await recordCorrection(session,c.parserVersion,total?'experience':'employment');
      return true;
    });
    if(!saved)return res.status(409).json({message:'Reload the latest resume before making changes.'});
    res.json({success:true});
  }catch(error){next(error)}
});

async function invalidateMatches(candidateId: mongoose.Types.ObjectId, session: mongoose.ClientSession) {
  await CandidateMatch.updateMany({ candidateId }, { $set: {
    overallScore: 0, mandatoryPassed: false, scoreCategory: 'below_50', skillMatches: [],
    matchingExplanation: 'Resume updated. Recalculation required.', experienceMatchScore: 0,
    locationMatch: false, salaryMatch: false, noticePeriodMatch: false,
  } }, { session });
}


// 1b. Async Upload Processing Status (owner-authorized)
router.get('/upload-status/:jobId', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId }).select('_id').lean();
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const job = await ExtractionJob.findOne({
      jobId: req.params.jobId,
      ownerId: candidate._id.toString(),
    }).lean<any>();
    if (!job) return res.status(404).json({ success: false, message: 'Upload job not found.' });
    res.json({
      success: true,
      jobId: job.jobId,
      status: job.status,
      attempts: job.attempts,
      errorCode: job.errorCode,
      errorMessage: job.errorMessage,
      updatedAt: job.updatedAt,
    });
  } catch (err) {
    next(err);
  }
});

// 1. Upload & Parse Resume with Durable Storage Pipeline
router.post(
  '/upload-resume',
  requireAuth,
  requireRole(ROLES.CANDIDATE),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const key = req.get('Idempotency-Key');
      const attempt = await beginAttempt(String(req.user!.userId),key);
      if (!attempt) return res.status(409).json({success:false,message:'This upload was already submitted. Refresh your profile before trying again.'});
      res.locals.resumeAttempt = attempt;
      await new Promise<void>((resolve,reject)=>{
        upload.single('resume')(req,res,err=>err?reject(err):resolve());
      });
      uploadScope.run(attempt.counts, next);
    } catch(error) {
      const attempt = res.locals.resumeAttempt as Attempt | undefined;
      if(attempt) await settleAttempt(attempt,'invalidFile').catch(()=>console.error('[ResumeQuality] File rejection pending recovery'));
      next(error);
    }
  },
  async (req: AuthenticatedRequest, res, next) => {
    const attempt = res.locals.resumeAttempt as Attempt;
    let reservation:string|undefined;
    let queuedPath:string|undefined;
    try {
      if (!req.file || !req.file.buffer) {
        await settleAttempt(attempt,'invalidFile');
        return res.status(400).json({ success: false, message: 'No resume document provided.' });
      }

      // 1. Content & Magic-Byte Validation (Never trust filename/mimetype alone)
      const validation = validateFileContent(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype
      );

      if (!validation.isValid) {
        await settleAttempt(attempt,'invalidFile');
        return res.status(400).json({
          success: false,
          message: validation.error || 'Invalid file format or corrupted document content.',
        });
      }

      attempt.failure='databaseError';
      const launchSettings = await SystemSettings.findOne().select('launchControls').lean<any>();
      if (launchSettings?.launchControls?.maintenanceMode || launchSettings?.launchControls?.allowResumeUploads === false) {
        await settleAttempt(attempt, 'parserError');
        return res.status(503).json({
          success: false,
          code: 'UPLOADS_PAUSED',
          message: 'Resume uploads are temporarily paused for maintenance. Please try again shortly.',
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
      attempt.failure='unreadable';
      const rawText = await ResumeParserService.extractRawText(
        req.file.buffer,
        validation.detectedMime || req.file.mimetype,
        req.file.originalname
      );

      if (!rawText || rawText.trim().length < 20) {
        await settleAttempt(attempt,'unreadable');
        return res.status(422).json({
          success: false,
          message:
            'Unable to extract readable text from this resume. If this is a scanned or image-only PDF, please upload a text-selectable PDF or DOCX file.',
        });
      }

      // 3. Parse Resume Intelligence (or enqueue durable async job when requested)
      const fileHash = computeSha256(req.file.buffer);
      if(mongoose.connection.readyState===1 || process.env.NODE_ENV!=='test')
        reservation=await reserveExtraction(String(req.user!.userId),fileHash);
      const isAsyncRequested =
        req.query.async === 'true' || req.headers['x-async-processing'] === 'true';

      if (isAsyncRequested) {
        const storageService = StorageServiceFactory.getStorageService();
        const storageResult = await storageService.uploadFile(
          req.file.buffer,
          req.file.originalname,
          validation.detectedMime || req.file.mimetype,
          'resumes'
        );
        queuedPath=storageResult.storagePath;
        const job = await ExtractionQueueService.enqueueJob({
          ownerId: candidate._id.toString(),
          tenantScope: `candidate:${candidate._id.toString()}`,
          documentId: candidate._id.toString(),
          contentHash: fileHash,
          jobType: 'resume_extract',
          idempotencyKey: req.header('Idempotency-Key') || undefined,
          storagePath: storageResult.storagePath,
          originalFileName: req.file.originalname,
          mimeType: validation.detectedMime || req.file.mimetype,
          payload: { rawTextLength: rawText.length, reservation },
        });
        if(job.storagePath===queuedPath){
          queuedPath=undefined;
          reservation=undefined;
        }
        await settleAttempt(attempt, 'accepted');
        return res.status(202).json({
          success: true,
          async: true,
          jobId: job.jobId,
          status: job.status,
          message: 'Resume uploaded successfully and queued for AI analysis.',
        });
      }

      attempt.failure='parserError';
      const extractedProfile = await ResumeParserService.parseResumeIntelligence(rawText, {
        tenantScope: `candidate:${candidate._id.toString()}`,
        fileHash,
      });
      attempt.counts.parsed=1;
      auditExtraction(extractedProfile,rawText,attempt.counts);

      if (
        (extractedProfile.intelligence?.diagnostics as Record<string, number> | undefined)?.degraded === 1 &&
        process.env.NODE_ENV !== 'test' &&
        process.env.ALLOW_DEGRADED_RESUME_FALLBACK !== 'true'
      ) {
        await settleAttempt(attempt, 'parserError');
        return res.status(503).json({
          success: false,
          code: 'EXTRACTION_UNAVAILABLE_RETRY',
          message:
            'Our AI resume extractor is temporarily unavailable. Your existing profile was preserved; please retry shortly.',
        });
      }

      const emailMatches = extractedProfile.email && extractedProfile.email.toLowerCase() === (candidate.email || req.user?.email || '').toLowerCase();
      const sameName = extractedProfile.fullName && extractedProfile.fullName.toLowerCase().trim() === (candidate.fullName || '').toLowerCase().trim();
      if (!emailMatches && (extractedProfile.email || !sameName)) {
        await settleAttempt(attempt,'identityMismatch');
        return res.status(409).json({ success: false, message: 'Resume identity could not be matched to this account. Check your name and email.' });
      }
      if (!extractedProfile.skills.length && !extractedProfile.projects.length &&
          !extractedProfile.education.length && !extractedProfile.intelligence?.entries.length) {
        await settleAttempt(attempt,'insufficientEvidence');
        return res.status(422).json({ success: false, message: 'Insufficient resume evidence. Please check the document text.' });
      }

      attempt.failure='storageError';
      // 4. Upload to Durable Storage (S3 or configured durable storage)
      const storageService = StorageServiceFactory.getStorageService();
      const storageResult = await storageService.uploadFile(
        req.file.buffer,
        req.file.originalname,
        validation.detectedMime || req.file.mimetype,
        'resumes'
      );

      attempt.failure='databaseError';
      // 5. Persist candidate profile with durable storage metadata in MongoDB
      try {
        const file = req.file;
        await runWithOptionalTransaction(async session => {
          await ResumeParserService.persistCandidateProfile(
            candidate._id.toString(),
            extractedProfile,
            rawText,
            storageResult.storagePath,
            file.originalname,
            {
              session, expectedPath: oldStoragePath,
              storageType: storageResult.storageType,
              mimeType: validation.detectedMime || file.mimetype,
              fileSizeBytes: storageResult.fileSize,
            }
          );

          // Also store original PDF/Word resume binary in MongoDB for durable backup & download
          await CandidateResumeFile.findOneAndUpdate(
            { candidateId: candidate._id },
            {
              $set: {
                originalFileName: file.originalname,
                mimeType: validation.detectedMime || file.mimetype,
                fileSizeBytes: file.buffer.length,
                data: file.buffer,
              },
            },
            { upsert: true, new: true, session }
          );
          await invalidateMatches(candidate._id, session);
          if(reservation) await settleExtraction(reservation,true,session);
          await settleAttempt(attempt,'accepted',session);
        }, {writeConcern:{w:'majority'}});
      } catch (dbErr: any) {
        if (dbErr?.hasErrorLabel?.('UnknownTransactionCommitResult')) throw dbErr;
        // Compensating transaction: Clean up newly uploaded object if database persistence fails
        try {
          await storageService.deleteFile(storageResult.storagePath);
        } catch (cleanupErr: any) {
          console.warn('[Storage] Orphaned resume cleanup failed.');
        }
        throw dbErr;
      }

      // 6. Safe Cleanup: Delete old resume object ONLY after new one is successfully committed in DB
      if (oldStoragePath && oldStoragePath !== storageResult.storagePath) {
        try {
          await storageService.deleteFile(oldStoragePath);
        } catch (cleanupErr: any) {
          console.warn('[Storage] Previous resume cleanup failed.');
          // Non-fatal: do not fail request or corrupt candidate record
        }
      }

      const [updatedCandidate, projects, skills] = await Promise.all([
        Candidate.findById(candidate._id, '+resumeIntelligence'),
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
      // Compare-and-set leaves an already committed outcome untouched.
      if ((err as any)?.code==='OCR_BUSY') {
        await settleAttempt(attempt,'ocrBusy');
        return res.set('Retry-After','15').status(503).json({success:false,message:'Document recognition is busy. Please retry shortly.'});
      }
      if (!(err as any)?.hasErrorLabel?.('UnknownTransactionCommitResult')) {
        await settleAttempt(attempt,attempt.failure).catch(()=>console.error('[ResumeQuality] Failed attempt pending recovery'));
      } else {
        reservation=undefined;
        queuedPath=undefined;
      }
      next(err);
    } finally {
      if(reservation) await settleExtraction(reservation,false).catch(()=>console.warn('Reservation pending cleanup'));
      if(queuedPath) await StorageServiceFactory.getStorageService().deleteFile(queuedPath).catch(()=>console.warn('Queued upload pending cleanup'));
    }
  }
);

// 2. Get Structured Profile with 3 Skill Categories & Projects
router.get('/profile', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId }, '+resumeIntelligence');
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

// Only allow selection of existing source tokens for this revision and authenticated owner.
router.put('/review-employment', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  const { asOf, line, employerIndex } = req.body || {};
  if (typeof asOf !== 'string' || !Number.isSafeInteger(line) || ![0, 1].includes(employerIndex)) {
    return res.status(400).json({ success: false, message: 'Choose one of the source options.' });
  }
  try {
    const updated = await runWithOptionalTransaction(async session => {
      const candidate = await Candidate.findOne({ userId: req.user?.userId }, '+resumeIntelligence', { session });
      const profile = candidate?.resumeIntelligence;
      if (!candidate || !profile || profile.asOf !== asOf) return false;
      const entry = profile.entries.find(e => e.employment && !e.company && e.source[0]?.line === line);
      const parts = entry?.name.split(/\s+[-–—]\s+/).map(s => s.trim());
      if (!entry || !parts || parts.length !== 2 || parts.some(s => !s)) return false;
      entry.company = entry.name = parts[employerIndex];
      entry.role = parts[1 - employerIndex];
      entry.assignmentOrigin = 'candidate-confirmed';
      entry.assignmentConfirmedAt = new Date().toISOString();
      profile.issues = profile.issues.filter(issue => issue !== 'Confirm employer and role on line ' + line);
      candidate.markModified('resumeIntelligence');
      if (entry.current && !candidate.currentTitle) candidate.currentTitle = entry.role;
      if(profile.review)profile.review=profile.review.filter(q=>q.field!=='employment'||q.line!==line);
      await refreshDerived(candidate,session);
      candidate.isProfileConfirmed = false;
      candidate.confirmedAt = undefined;
      candidate.confirmedProfileSnapshot = undefined;
      await candidate.save({ session });
      await invalidateMatches(candidate._id, session);
      await recordCorrection(session,candidate.parserVersion);
      return true;
    }, {writeConcern:{w:'majority'}});
    if (!updated) return res.status(409).json({ success: false, message: 'Refresh the profile before reviewing this entry.' });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// 3. Update & Confirm Profile
router.put('/profile', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId },'+resumeIntelligence');
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const oldTotal=candidate.totalExperienceYears;
    const oldTitle=candidate.currentTitle;

    const {
      fullName,
      email,
      phone,
      linkedinUrl,
      githubUrl,
      portfolioUrl,
      currentTitle,
      totalExperienceYears,
      experienceYears,
      experienceMonths,
      totalExperienceMonths,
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
    if (experienceYears !== undefined || experienceMonths !== undefined || totalExperienceMonths !== undefined) {
      const yrs = Math.max(0, Number(experienceYears || 0));
      const mos = Math.min(11, Math.max(0, Math.round(Number(experienceMonths || 0))));
      const totalMos = totalExperienceMonths !== undefined
        ? Math.max(0, Math.round(Number(totalExperienceMonths)))
        : Math.round(yrs * 12) + mos;
      if (Number.isFinite(totalMos)) {
        candidate.totalExperienceYears = Math.round((totalMos / 12) * 100) / 100;
      }
    } else if (totalExperienceYears !== undefined && totalExperienceYears !== null && totalExperienceYears !== '') {
      const parsedExp = Number(totalExperienceYears);
      if (Number.isFinite(parsedExp) && parsedExp >= 0) {
        candidate.totalExperienceYears = parsedExp;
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

    const p=candidate.resumeIntelligence;
    if(p && (candidate.totalExperienceYears!==oldTotal || candidate.currentTitle!==oldTitle)){
      if(req.body.asOf!==p.asOf)return res.status(409).json({message:'Refresh before editing your experience.'});
      candidate.$where={'resumeIntelligence.asOf':p.asOf};
      if(candidate.totalExperienceYears!==oldTotal){
        p.candidateExperience={months:Math.round(candidate.totalExperienceYears*12),confirmedAt:new Date().toISOString()};
        p.review=p.review?.filter(q=>q.field!=='experience')||[];
      }
      await runWithOptionalTransaction(async session=>{
        await refreshDerived(candidate,session);
        await candidate.save({session});
        await recordCorrection(session,candidate.parserVersion,'experience');
      });
    }else await candidate.save();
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
      await CandidateResumeFile.deleteOne({candidateId},opts);
      if(mongoose.connection.readyState===1) await CandidateExtraction.deleteMany({owner:String(req.user!.userId)},opts);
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
      try {
        await runWithOptionalTransaction(async (session) => runCascade({ session }));
      } catch (txErr: any) {
        console.error(
          `[Candidate Deletion] Transaction failed for ${candidateId}: ${txErr.message}`
        );
        return res.status(500).json({
          success: false,
          message: 'Failed to safely delete candidate profile. Database changes rolled back.',
          error: txErr.message,
        });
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
    const candidate = await Candidate.findOne({ userId: req.user?.userId }, '+resumeIntelligence');
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const revision = candidate.resumeIntelligence;
    if(revision?.review?.some(q=>q.severity==='critical'))return res.status(409).json({message:'Resolve the highlighted work history or source questions first.'});
    if (revision && (req.body?.asOf !== revision.asOf ||
        req.body?.experienceYears !== candidate.totalExperienceYears ||
        ((revision.review?.some(q=>q.severity==='recommended')??revision.issues.length) && req.body?.reviewed !== true))) {
      return res.status(409).json({ success: false, message: 'Refresh and review this resume and your experience before confirming.' });
    }
    candidate.$where = revision
      ? { 'resumeIntelligence.asOf': revision.asOf, totalExperienceYears: candidate.totalExperienceYears }
      : { resumeIntelligence: { $exists: false } };

    const [projects, skills] = await Promise.all([
      CandidateProject.find({ candidateId: candidate._id }),
      CandidateSkill.find({ candidateId: candidate._id }),
    ]);

    if (candidate.isProfileConfirmed) return res.json({success:true,message:'Profile already confirmed.',candidate});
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

    await runWithOptionalTransaction(async session => {
      await candidate.save({session});
      if(revision)await recordCorrection(session,candidate.parserVersion,'confirmation');
      await CandidateSkill.updateMany(
        { candidateId: candidate._id },
        { $set: { candidateConfirmed: true } },
        { session }
      );
      await invalidateMatches(candidate._id, session);
    });

    res.json({
      success: true,
      message: 'Candidate profile successfully confirmed and activated for intelligent matching.',
      candidate,
    });
  } catch (err) {
    if (err instanceof mongoose.Error.DocumentNotFoundError) {
      return res.status(409).json({success: false, message: 'Your resume changed. Refresh and review the latest version.'});
    }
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

    if (!projectName) {
      return res.status(400).json({ success: false, message: 'Project name is required.' });
    }

    const project = await CandidateProject.create({
      candidateId: candidate._id,
      projectName,
      clientOrCompany,
      role,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
      isCurrent: Boolean(isCurrent),
      durationMonths: durationMonths ?? 0,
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

    const { projectName, clientOrCompany, role, startDate, endDate, isCurrent, durationMonths, description, responsibilities, technologiesUsed } = req.body;
    const updates: Record<string, any> = {};
    if (projectName !== undefined) updates.projectName = projectName;
    if (clientOrCompany !== undefined) updates.clientOrCompany = clientOrCompany;
    if (role !== undefined) updates.role = role;
    if (startDate !== undefined) updates.startDate = startDate ? new Date(startDate) : undefined;
    if (endDate !== undefined) updates.endDate = endDate ? new Date(endDate) : undefined;
    if (isCurrent !== undefined) updates.isCurrent = Boolean(isCurrent);
    if (durationMonths !== undefined) updates.durationMonths = Math.max(0, Number(durationMonths) || 0);
    if (description !== undefined) updates.description = description;
    if (Array.isArray(responsibilities)) updates.responsibilities = responsibilities;
    if (Array.isArray(technologiesUsed)) updates.technologiesUsed = technologiesUsed;

    const project = await CandidateProject.findOneAndUpdate(
      { _id: req.params.projectId, candidateId: candidate._id },
      { $set: updates },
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

    const skill = new CandidateSkill({
      candidateId: candidate._id,
      skillName,
      normalizedSkillName: skillName.toLowerCase().trim(),
      category,
      evidenceStrength: 'weak',
      evidenceType: 'candidate-confirmed',
      yearsExperience: yearsExperience ?? 0,
      responsibilityEvidence: responsibilityEvidence || [],
      candidateConfirmed: true,
    });
    await runWithOptionalTransaction(async session=>{
      const owner=await Candidate.findById(candidate._id,'+resumeIntelligence',{session});
      if(!owner)throw Error('Missing skill owner');
      await skill.save({session});
      if(owner.resumeIntelligence){
        await refreshDerived(owner,session);
        await owner.save({session});
        await recordCorrection(session,owner.parserVersion,'skill');
      }
    });

    res.status(201).json({ success: true, message: 'Skill added successfully.', skill });
  } catch (err) {
    next(err);
  }
});

router.put('/skills/:skillId', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const { years, months, yearsExperience } = req.body;
    let resolvedYears = Number(yearsExperience || 0);
    if (years !== undefined || months !== undefined) {
      const y = Math.max(0, Math.floor(Number(years || 0)));
      const m = Math.min(11, Math.max(0, Math.floor(Number(months || 0))));
      resolvedYears = Math.round(((y * 12 + m) / 12) * 100) / 100;
    }

    const skill = await CandidateSkill.findOneAndUpdate(
      { _id: req.params.skillId, candidateId: candidate._id },
      {
        $set: {
          yearsExperience: Math.max(0, resolvedYears),
          candidateConfirmed: true,
        },
      },
      { new: true }
    );
    if (!skill) return res.status(404).json({ success: false, message: 'Skill not found.' });

    res.json({ success: true, message: 'Skill duration updated.', skill });
  } catch (err) {
    next(err);
  }
});

router.delete('/skills/:skillId', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    await runWithOptionalTransaction(async session=>{
      const owner=await Candidate.findById(candidate._id,'+resumeIntelligence',{session});
      if(!owner)throw Error('Missing skill owner');
      const removed=await CandidateSkill.findOneAndDelete({ _id: req.params.skillId, candidateId: candidate._id },{session});
      if(removed && owner.resumeIntelligence){
        await refreshDerived(owner,session);
        await owner.save({session});
        await recordCorrection(session,owner.parserVersion,'skill');
      }
    });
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

// 10. Workezzy 2.0 Candidate Skill Passport, Live Intent, Consistency & Availability Confirmation
router.get('/passport', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const [passport, availabilityConfirmation] = await Promise.all([
      buildSkillPassport(String(candidate._id)),
      getAvailabilityConfirmationStatus(String(candidate._id)),
    ]);
    res.json({ success: true, passport, availabilityConfirmation });
  } catch (err) {
    next(err);
  }
});

router.post('/passport/snapshot', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const passport = await buildSkillPassport(String(candidate._id), { persistSnapshot: true });
    res.status(201).json({ success: true, passport });
  } catch (err) {
    next(err);
  }
});

router.put('/intent', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const now = new Date();
    const allowedKeys = [
      'currentSalaryLPA',
      'expectedSalaryLPA',
      'noticePeriodDays',
      'lastWorkingDate',
      'preferredDesignation',
      'targetLocations',
      'workModePreference',
      'relocationWillingness',
      'preferredEmploymentType',
      'interviewAvailability',
      'careerAspirations',
      'availabilityStatus',
      'opportunityInterest',
    ] as const;

    const updates: Record<string, any> = {
      'preferences.intentUpdatedAt': now,
      lastActiveAt: now,
    };
    for (const key of allowedKeys) {
      if (req.body[key] !== undefined) {
        updates[`preferences.${key}`] = req.body[key];
        updates[`preferences.intentFieldTimestamps.${key}`] = now;
      }
    }

    const updated = await Candidate.findByIdAndUpdate(candidate._id, { $set: updates }, { new: true });
    res.json({ success: true, preferences: updated?.preferences, updatedAt: now });
  } catch (err) {
    next(err);
  }
});

router.get('/consistency', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const report = await analyzeCandidateConsistency(String(candidate._id));
    res.json({ success: true, report });
  } catch (err) {
    next(err);
  }
});

router.post('/consistency/clarify', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const { issueCode, explanation } = req.body;
    const result = await recordCandidateClarification(String(candidate._id), String(issueCode || 'GENERAL'), String(explanation || ''));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/availability-confirmation', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const status = await getAvailabilityConfirmationStatus(String(candidate._id));
    res.json({ success: true, availabilityConfirmation: status });
  } catch (err) {
    next(err);
  }
});

router.post('/availability-confirmation/respond', requireAuth, requireRole(ROLES.CANDIDATE), async (req: AuthenticatedRequest, res, next) => {
  try {
    const candidate = await Candidate.findOne({ userId: req.user?.userId });
    if (!candidate) return res.status(404).json({ success: false, message: 'Candidate not found.' });
    const { response } = req.body;
    if (!['active_looking', 'not_looking'].includes(response)) {
      return res.status(400).json({ success: false, message: 'Response must be active_looking or not_looking.' });
    }
    const result = await respondToAvailabilityConfirmation(String(candidate._id), response);
    res.json({ success: true, availabilityConfirmation: result });
  } catch (err) {
    next(err);
  }
});

export default router;
