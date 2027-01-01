import {weekly,safeLink} from './careerCoach.js';
import mongoose from 'mongoose';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobApplication } from '../models/JobApplication.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { financialTransaction } from './financialTransaction.js';
import { ApplicationNotificationService } from './applicationNotificationService.js';
import { MatchingEngine } from './matchingEngine.js';
import { SystemSettings } from '../models/SystemSettings.js';
import {
  CareerAgentActivity,
  CareerAgentApplication,
  CareerAgentProfile,
  CareerAgentReverseInvite,
} from '../models/CareerAgent.js';

export class CareerAgentError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'CAREER_AGENT_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class CareerAgentService {
  static openJobs() {
    return {status:'active' as const,isPublic:{$ne:false},externalApplyUrl:{$in:[null,'']},
      $or:[{expiresAt:{$exists:false}},{expiresAt:{$gt:new Date()}}]};
  }

  static fits(profile:any, job:any) {
    const target = profile.targetRole.trim().toLowerCase();
    return target.length >= 2 && job.title.toLowerCase().includes(target)
      && (!profile.targetSalaryMinLakhs || job.maxSalaryLPA >= profile.targetSalaryMinLakhs)
      && (!profile.targetLocations.length || profile.targetLocations.some((s:string)=>s.toLowerCase()===job.location?.toLowerCase()));
  }

  private static async deliver(candidateId:string, requirementId:string, auto:boolean) {
    const job = await JobRequirement.findOne({_id:requirementId,...this.openJobs()});
    if (!job) throw new CareerAgentError('This job is no longer accepting applications.',409);
    // Recheck the latest profile within the delivery transaction, not only at queue time.
    if(!await Candidate.exists({_id:candidateId,isProfileConfirmed:true}))
      throw new CareerAgentError('Confirm your candidate profile before submitting this application.',409,'PROFILE_CONFIRMATION_REQUIRED');
    const existing = await JobApplication.findOne({candidateId,requirementId});
    if (existing) return null;
    return JobApplication.create({candidateId,requirementId,source:auto?'job_assist_auto':'candidate_manual',
      applicationConsentScope:'requirement_only', screeningStatus:'pending_screening',status:'submitted',
      matchScore:0,matchExplanation:'Awaiting recruiter screening.',isEligible:false,appliedAt:new Date(),referralSource:'career_agent'});
  }

  private static notify(id?:string) {
    if (id && process.env.NODE_ENV !== 'test') ApplicationNotificationService.enqueueApplicationNotification(id);
  }
  static async assertEnabled() {
    const settings = await SystemSettings.findOne().lean<any>();
    const w3 = settings?.workezzy3 || {};
    if (!w3.careerAgentEnabled) {
      throw new CareerAgentError('AI Career Agent is currently disabled by platform administration.', 503, 'CAREER_AGENT_DISABLED');
    }
    return w3;
  }

  static async getOrCreateProfile(candidateId: string, userId: string) {
    const existing = await CareerAgentProfile.findOne({ candidateId: new mongoose.Types.ObjectId(candidateId) });
    if (existing) return existing;
    return CareerAgentProfile.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      userId: new mongoose.Types.ObjectId(userId),
      consents: {
        autoApplyEnabled: false,
        reverseRecruitmentOptIn: false,
        allowResumeOptimization: true,
        allowInterviewPrep: true,
        updatedAt: new Date(),
      },
    });
  }

  static async updateProfile(
    candidateId: string,
    userId: string,
    payload: {
      targetRole?: string;
      targetSalaryMinLakhs?: number;
      targetLocations?: string[];
      consents?: {
        autoApplyEnabled?: boolean;
        reverseRecruitmentOptIn?: boolean;
        allowResumeOptimization?: boolean;
        allowInterviewPrep?: boolean;
      };
    }
  ) {
    await this.assertEnabled();
    const profile = await this.getOrCreateProfile(candidateId, userId);

    if (typeof payload.targetRole === 'string') profile.targetRole = payload.targetRole.trim();
    if (typeof payload.targetSalaryMinLakhs === 'number') profile.targetSalaryMinLakhs = Math.max(0, payload.targetSalaryMinLakhs);
    if (Array.isArray(payload.targetLocations)) profile.targetLocations = payload.targetLocations.map((s) => String(s).trim()).filter(Boolean);

    if (payload.consents) {
      const prevAuto = profile.consents.autoApplyEnabled;
      const prevRev = profile.consents.reverseRecruitmentOptIn;
      if (typeof payload.consents.autoApplyEnabled === 'boolean') {
        profile.consents.autoApplyEnabled = payload.consents.autoApplyEnabled;
      }
      if (typeof payload.consents.reverseRecruitmentOptIn === 'boolean') {
        profile.consents.reverseRecruitmentOptIn = payload.consents.reverseRecruitmentOptIn;
      }
      if (typeof payload.consents.allowResumeOptimization === 'boolean') {
        profile.consents.allowResumeOptimization = payload.consents.allowResumeOptimization;
      }
      if (typeof payload.consents.allowInterviewPrep === 'boolean') {
        profile.consents.allowInterviewPrep = payload.consents.allowInterviewPrep;
      }
      profile.consents.updatedAt = new Date();
      if ((prevAuto && !profile.consents.autoApplyEnabled) || (prevRev && !profile.consents.reverseRecruitmentOptIn)) {
        profile.consents.revokedAt = new Date();
      }
      await CareerAgentActivity.create({
        candidateId: profile.candidateId,
        actionType: 'consent_updated',
        summary: `Updated Career Agent consents (autoApply=${profile.consents.autoApplyEnabled}, reverseOptIn=${profile.consents.reverseRecruitmentOptIn}).`,
        truthfulOnly: true,
      });
    }

    await profile.save();
    return profile;
  }

  static async queueApplication(
    candidateId: string,
    userId: string,
    requirementId: string,
    requestedMode: 'review_first' | 'auto_apply' = 'review_first'
  ) {
    const w3 = await this.assertEnabled();
    const profile = await this.getOrCreateProfile(candidateId, userId);

    const existing = await CareerAgentApplication.findOne({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      requirementId: new mongoose.Types.ObjectId(requirementId),
    }).lean();
    if (existing) {
      throw new CareerAgentError('Already queued or applied for this requirement.', 409, 'DUPLICATE_APPLICATION');
    }

    const reqDoc = await JobRequirement.findOne({_id:requirementId,...this.openJobs()}).lean<any>();
    if (!reqDoc) throw new CareerAgentError('Requirement not found.', 404, 'REQUIREMENT_NOT_FOUND');

    const cand = await Candidate.findOne({_id:candidateId,userId}).lean<any>();
    if (!cand) throw new CareerAgentError('Candidate profile unavailable.',403);
    if (await JobApplication.exists({candidateId,requirementId})) throw new CareerAgentError('Already applied.',409,'DUPLICATE_APPLICATION');
    const verifiedSkills: string[] = await CandidateSkill.distinct('skillName',{candidateId});
    const reqSkills: string[] = await JobRequirementSkill.distinct('skillName',{requirementId});
    const matchedVerified = verifiedSkills.filter((s) =>
      reqSkills.some((r) => r.toLowerCase() === s.toLowerCase())
    );

    // Truthful resume summary: only cite skills actually present on Candidate profile
    const tailoredSummary = matchedVerified.length > 0
      ? `Profile skills matching ${reqDoc.title}: ${matchedVerified.join(', ')}.`
      : `Review the requirements for ${reqDoc.title} before submitting.`;

    const autoEligible =
      requestedMode === 'auto_apply' &&
      Boolean(w3.careerAgentAutoApplyEnabled) &&
      profile.consents.autoApplyEnabled === true && this.fits(profile,reqDoc) &&
      cand.hasActiveJobAssist && cand.jobAssistExpiresAt > new Date() &&
      cand.consent?.allowInternalAutoApply && cand.isProfileConfirmed &&
      !['failed','degraded'].includes(cand.extractionStatus);
    const criteria = autoEligible ? await JobRequirementSkill.find({requirementId}).lean() : [];
    const match = criteria.length ? await MatchingEngine.evaluateCandidate(reqDoc,cand,criteria as any) : null;
    const canAutoApply = !!match && match.mandatoryPassed && match.overallScore >= 65;

    const prep = profile.consents.allowInterviewPrep===false ? {interviewQuestions:[],skillGaps:[]} : this.buildJdInterviewPrep(reqDoc.title, reqSkills, verifiedSkills);
    const {appDoc:created,receipt}=await financialTransaction(async()=>{
    if (canAutoApply && !await CareerAgentProfile.exists({_id:profile._id,'consents.autoApplyEnabled':true,updatedAt:profile.updatedAt}))
      throw new CareerAgentError('Preferences changed. Please review again.',409);
    const appDoc = await CareerAgentApplication.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      requirementId: new mongoose.Types.ObjectId(requirementId),
      mode: canAutoApply ? 'auto_apply' : 'review_first',
      status: canAutoApply ? 'submitted' : 'pending_review',
      tailoredSummary,
      interviewQuestions: prep.interviewQuestions,
      skillGaps: prep.skillGaps,
      ...(canAutoApply ? { submittedAt: new Date() } : {}),
    });

    await CareerAgentActivity.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      actionType: canAutoApply ? 'auto_applied' : 'job_queued',
      summary: canAutoApply
        ? `Auto-applied to ${reqDoc.title || 'requirement'} with explicit consent.`
        : `Queued ${reqDoc.title || 'requirement'} for candidate review-first approval.`,
      requirementId: reqDoc._id,
      truthfulOnly: true,
    });

    return {appDoc,receipt:canAutoApply ? await this.deliver(candidateId,requirementId,true):null};
    });
    this.notify(receipt?._id.toString());
    return created;
  }

  static async approveQueuedApplication(candidateId: string, appId: string) {
    await this.assertEnabled();
    const queued=await CareerAgentApplication.findOne({_id:appId,candidateId}).lean();
    if(!queued || !await JobRequirement.exists({_id:queued.requirementId,...this.openJobs()}))
      throw new CareerAgentError('Job unavailable.',409);
    const {appDoc:approved,receipt}=await financialTransaction(async()=>{
    const appDoc = await CareerAgentApplication.findOneAndUpdate(
      { _id: appId, candidateId: new mongoose.Types.ObjectId(candidateId), status: 'pending_review' },
      { $set: { status: 'submitted', submittedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!appDoc) throw new CareerAgentError('Pending application not found.', 404, 'APPLICATION_NOT_FOUND');

    await CareerAgentActivity.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      actionType: 'review_approved',
      summary: 'Candidate approved and submitted queued application.',
      requirementId: appDoc.requirementId,
      truthfulOnly: true,
    });
    return {appDoc,receipt:await this.deliver(candidateId,String(appDoc.requirementId),false)};
    });
    this.notify(receipt?._id.toString());
    return approved;
  }

  static async sendReverseInvite(candidateId: string, agencyId: string, sanitizedPitch: string, requirementId?: string) {
    const w3 = await this.assertEnabled();
    if (!w3.careerAgentReverseRecruitmentEnabled) {
      throw new CareerAgentError('Reverse recruitment is currently disabled.', 503, 'REVERSE_RECRUITMENT_DISABLED');
    }
    const profile = await CareerAgentProfile.findOne({ candidateId: new mongoose.Types.ObjectId(candidateId) }).lean();
    if (!profile || !profile.consents.reverseRecruitmentOptIn) {
      throw new CareerAgentError('Candidate has not opted in to reverse recruitment.', 403, 'REVERSE_OPT_IN_REQUIRED');
    }
    if(requirementId && await CareerAgentReverseInvite.exists({candidateId,agencyId,requirementId}))
      throw new CareerAgentError('Invitation already recorded.',409);
    const invite = await CareerAgentReverseInvite.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      agencyId: new mongoose.Types.ObjectId(agencyId),
      ...(requirementId ? { requirementId: new mongoose.Types.ObjectId(requirementId) } : {}),
      sanitizedPitch: sanitizedPitch.trim().slice(0, 600),
      status: 'pending',
    });
    await CareerAgentActivity.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      actionType: 'reverse_invite_received',
      summary: 'Received reverse recruitment invitation (opt-in active).',
      truthfulOnly: true,
    });
    return invite;
  }

  static async respondReverseInvite(candidateId: string, inviteId: string, decision: 'accepted' | 'declined') {
    await this.assertEnabled();
    const updated = await CareerAgentReverseInvite.findOneAndUpdate(
      { _id: inviteId, candidateId: new mongoose.Types.ObjectId(candidateId), status: 'pending' },
      { $set: { status: decision, respondedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!updated) throw new CareerAgentError('Reverse invite not found.', 404, 'INVITE_NOT_FOUND');
    await CareerAgentActivity.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      actionType: 'reverse_invite_responded',
      summary: `Candidate ${decision} reverse recruitment invitation.`,
      truthfulOnly: true,
    });
    return updated;
  }

  static async getDashboard(candidateId: string, userId: string) {
    await this.assertEnabled();
    const profile = await this.getOrCreateProfile(candidateId, userId);
    const [activities, applications, reverseInvites] = await Promise.all([
      CareerAgentActivity.find({ candidateId: profile.candidateId }).sort({ createdAt: -1 }).limit(30).lean(),
      CareerAgentApplication.find({ candidateId: profile.candidateId }).sort({ createdAt: -1 }).limit(30).lean(),
      CareerAgentReverseInvite.find({ candidateId: profile.candidateId }).sort({ createdAt: -1 }).limit(20).lean(),
    ]);
    const receipts=await JobApplication.find({candidateId}).select('requirementId status').lean();
    const stages=new Map(receipts.map(r=>[String(r.requirementId),r.status]));
    const seen=[...receipts,...applications].map(a=>a.requirementId);
    const role=profile.targetRole.trim();
    const {externalApplyUrl:internalOnly,...publicFilters}=this.openJobs();
    const jobs=role.length<2?[]:await JobRequirement.find({...publicFilters,isPublic:true,_id:{$nin:seen},
      title:{$regex:role.slice(0,100).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),$options:'i'}})
      .select('title location minSalaryLPA maxSalaryLPA externalApplyUrl').sort({_id:-1}).limit(100).lean();
    const picks=jobs.filter(j=>this.fits(profile,j)&&(!j.externalApplyUrl||safeLink(j.externalApplyUrl)));
    const skills=new Set((await CandidateSkill.distinct('skillName',{candidateId})).map(s=>s.toLowerCase()));
    const criteria=await JobRequirementSkill.find({requirementId:{$in:picks.map(j=>j._id)}}).select('requirementId skillName matchRule').lean();
    const recommendations=picks.map(j=>{
      const names=criteria.filter(c=>String(c.requirementId)===String(j._id)).map(c=>c.skillName);
      const matched=names.filter(n=>skills.has(n.toLowerCase()));
      const required=criteria.filter(c=>String(c.requirementId)===String(j._id)&&c.matchRule?.startsWith('mandatory')).map(c=>c.skillName);
      const missing=required.filter(n=>!matched.includes(n));
      const questions=profile.consents.allowInterviewPrep===false?[]:this.buildJdInterviewPrep(j.title,[...new Set([...required,...names])],Array.from(skills)).interviewQuestions.filter(q=>!q.startsWith('Preparation note'));
      return {id:j._id,title:j.title,location:j.location,matched,missing,questions,link:safeLink(j.externalApplyUrl),
        min:j.minSalaryLPA,max:j.maxSalaryLPA,gaps:names.filter(n=>!matched.includes(n)),
        practice:profile.consents.allowInterviewPrep===false?'':matched.length?'How did you use '+matched[0]+' in a project, and what changed?':'Which project best prepares you for '+j.title+'?'};
    });
    return {
      profile,weekly:await weekly(candidateId),recommendations:recommendations.sort((a,b)=>a.missing.length-b.missing.length||b.matched.length-a.matched.length).slice(0,8),
      whileYouWereAway: activities,
      applications:applications.map(a=>({...a,...(profile.consents.allowInterviewPrep===false?{interviewQuestions:[],skillGaps:[]}:{}),recruiterStatus:stages.get(String(a.requirementId))})),
      reverseInvites,
    };
  }

  static buildJdInterviewPrep(roleTitle: string, reqSkills: string[], candSkills: string[]) {
    const candLower = new Set(candSkills.map((s) => s.toLowerCase()));
    const skillGaps = reqSkills.filter((s) => !candLower.has(s.toLowerCase()));
    const title = roleTitle || 'this role';

    const interviewQuestions: string[] = [
      `Walk through a production project where you applied your core skills for ${title}.`,
      ...reqSkills.slice(0, 4).map(
        (skill) => candLower.has(skill.toLowerCase())
          ? `How did you use ${skill} in your work? Describe a decision and its outcome.`
          : `How would you learn and apply ${skill} for this role? Distinguish practice from professional experience.`
      ),
    ];
    if (skillGaps.length > 0) {
      interviewQuestions.push(
        `Preparation note: Review fundamentals of ${skillGaps.slice(0, 3).join(', ')} (not currently on your resume — do not claim hands-on production experience unless verified).`
      );
    }
    return { interviewQuestions, skillGaps };
  }

  static async getInterviewPrep(candidateId: string, requirementId: string) {
    await this.assertEnabled();
    if(await CareerAgentProfile.exists({candidateId,'consents.allowInterviewPrep':false}))
      throw new CareerAgentError('Interview preparation is off.',403);
    const reqDoc = await JobRequirement.findOne({_id:requirementId,...this.openJobs()}).select('title').lean<any>();
    if (!reqDoc) throw new CareerAgentError('Requirement not found.', 404, 'REQUIREMENT_NOT_FOUND');
    const [reqSkills, candSkills] = await Promise.all([
      JobRequirementSkill.distinct('skillName', { requirementId }),
      CandidateSkill.distinct('skillName', { candidateId }),
    ]);
    return {
      requirementTitle: reqDoc.title,
      ...this.buildJdInterviewPrep(reqDoc.title, reqSkills, candSkills),
    };
  }
}
