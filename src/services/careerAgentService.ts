import mongoose from 'mongoose';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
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

    const reqDoc = await JobRequirement.findById(requirementId).lean<any>();
    if (!reqDoc) throw new CareerAgentError('Requirement not found.', 404, 'REQUIREMENT_NOT_FOUND');

    const cand = await Candidate.findById(candidateId).lean<any>();
    const verifiedSkills: string[] = Array.isArray(cand?.skills) ? cand.skills.slice(0, 8) : [];
    const reqSkills: string[] = Array.isArray(reqDoc.mandatorySkills) ? reqDoc.mandatorySkills : [];
    const matchedVerified = verifiedSkills.filter((s) =>
      reqSkills.some((r) => r.toLowerCase() === s.toLowerCase())
    );

    // Truthful resume summary: only cite skills actually present on Candidate profile
    const tailoredSummary = matchedVerified.length > 0
      ? `Verified profile skills matching ${reqDoc.title || 'role'}: ${matchedVerified.join(', ')}.`
      : `Candidate profile queued for ${reqDoc.title || 'role'} with existing verified credentials only.`;

    const canAutoApply =
      requestedMode === 'auto_apply' &&
      Boolean(w3.careerAgentAutoApplyEnabled) &&
      profile.consents.autoApplyEnabled === true;

    const appDoc = await CareerAgentApplication.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      requirementId: new mongoose.Types.ObjectId(requirementId),
      mode: canAutoApply ? 'auto_apply' : 'review_first',
      status: canAutoApply ? 'submitted' : 'pending_review',
      tailoredSummary,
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

    return appDoc;
  }

  static async approveQueuedApplication(candidateId: string, appId: string) {
    await this.assertEnabled();
    const appDoc = await CareerAgentApplication.findOneAndUpdate(
      { _id: appId, candidateId: new mongoose.Types.ObjectId(candidateId), status: 'pending_review' },
      { $set: { status: 'submitted', submittedAt: new Date() } },
      { new: true }
    );
    if (!appDoc) throw new CareerAgentError('Pending application not found.', 404, 'APPLICATION_NOT_FOUND');

    await CareerAgentActivity.create({
      candidateId: new mongoose.Types.ObjectId(candidateId),
      actionType: 'review_approved',
      summary: 'Candidate approved and submitted queued application.',
      requirementId: appDoc.requirementId,
      truthfulOnly: true,
    });
    return appDoc;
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
      { new: true }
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
    return {
      profile,
      whileYouWereAway: activities,
      applications,
      reverseInvites,
    };
  }
}
