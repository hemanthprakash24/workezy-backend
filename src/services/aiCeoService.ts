import mongoose from 'mongoose';
import { SystemSettings } from '../models/SystemSettings.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { CandidatePipelineState } from '../models/RecruitmentPipeline.js';
import { AiCeoDailyTask, AiCeoGoalPlan, AiCeoOutreachDraft } from '../models/AiCeo.js';

export class AiCeoError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'AI_CEO_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function calculateBackwardGoalPlan(input: {
  annualRevenueTargetRupees: number;
  achievedRevenueRupees: number;
  averageFeePerPlacementRupees: number;
  offerToPlacementRatePercent: number;
  interviewToOfferRatePercent: number;
}) {
  const remainingRevenueRupees = Math.max(0, input.annualRevenueTargetRupees - input.achievedRevenueRupees);
  const avgFee = Math.max(1, input.averageFeePerPlacementRupees);
  const offerToPlacement = Math.min(100, Math.max(1, input.offerToPlacementRatePercent)) / 100;
  const interviewToOffer = Math.min(100, Math.max(1, input.interviewToOfferRatePercent)) / 100;

  const requiredPlacements = Math.ceil(remainingRevenueRupees / avgFee);
  const requiredOffers = Math.ceil(requiredPlacements / offerToPlacement);
  const requiredInterviews = Math.ceil(requiredOffers / interviewToOffer);

  const formulaSummary =
    `Remaining ₹${remainingRevenueRupees.toLocaleString('en-IN')} / ₹${avgFee.toLocaleString('en-IN')} avg fee = ${requiredPlacements} placements; ` +
    `at ${input.offerToPlacementRatePercent}% offer-to-placement = ${requiredOffers} offers; ` +
    `at ${input.interviewToOfferRatePercent}% interview-to-offer = ${requiredInterviews} interviews.`;

  return {
    remainingRevenueRupees,
    requiredPlacements,
    requiredOffers,
    requiredInterviews,
    formulaSummary,
  };
}

export class AiCeoService {
  static async assertEnabled() {
    const settings = await SystemSettings.findOne().lean<any>();
    const enabled = Boolean(settings?.workezzy3?.aiCeoEnabled);
    if (!enabled) {
      throw new AiCeoError('AI CEO is currently disabled by platform administration.', 503, 'AI_CEO_DISABLED');
    }
    return settings?.workezzy3 || {};
  }

  static async upsertGoalPlan(
    agencyId: string,
    input: {
      annualRevenueTargetRupees: number;
      achievedRevenueRupees?: number;
      averageFeePerPlacementRupees: number;
      offerToPlacementRatePercent: number;
      interviewToOfferRatePercent: number;
      approve?: boolean;
    }
  ) {
    await this.assertEnabled();
    const achieved = Number(input.achievedRevenueRupees || 0);
    const calc = calculateBackwardGoalPlan({
      annualRevenueTargetRupees: Number(input.annualRevenueTargetRupees),
      achievedRevenueRupees: achieved,
      averageFeePerPlacementRupees: Number(input.averageFeePerPlacementRupees),
      offerToPlacementRatePercent: Number(input.offerToPlacementRatePercent),
      interviewToOfferRatePercent: Number(input.interviewToOfferRatePercent),
    });

    return AiCeoGoalPlan.findOneAndUpdate(
      { agencyId: new mongoose.Types.ObjectId(agencyId) },
      {
        $set: {
          annualRevenueTargetRupees: Number(input.annualRevenueTargetRupees),
          achievedRevenueRupees: achieved,
          averageFeePerPlacementRupees: Number(input.averageFeePerPlacementRupees),
          offerToPlacementRatePercent: Number(input.offerToPlacementRatePercent),
          interviewToOfferRatePercent: Number(input.interviewToOfferRatePercent),
          ...calc,
          approvedByOwner: Boolean(input.approve),
          ...(input.approve ? { approvedAt: new Date() } : {}),
        },
      },
      { upsert: true, new: true }
    );
  }

  static async getDashboard(agencyId: string) {
    await this.assertEnabled();
    const agencyObjId = new mongoose.Types.ObjectId(agencyId);
    const today = new Date().toISOString().slice(0, 10);

    const [goalPlan, activeReqs, pipelineItems, tasks, outreachDrafts] = await Promise.all([
      AiCeoGoalPlan.findOne({ agencyId: agencyObjId }).lean(),
      JobRequirement.find({ agencyId: agencyObjId, status: 'active' }).limit(50).lean<any[]>(),
      CandidatePipelineState.find({ agencyId: agencyObjId }).limit(200).lean<any[]>(),
      AiCeoDailyTask.find({ agencyId: agencyObjId, scheduledForDate: today }).sort({ priority: 1 }).lean(),
      AiCeoOutreachDraft.find({ agencyId: agencyObjId }).sort({ createdAt: -1 }).limit(20).lean(),
    ]);

    // Deduplicated Revenue Rescue items by requirement/pipeline ID
    const seenRescueKeys = new Set<string>();
    const revenueRescue: Array<{ id: string; type: string; title: string; evidence: string }> = [];
    const staleCutoff = Date.now() - 14 * 86400000;
    for (const req of activeReqs) {
      const key = `req:${req._id.toString()}`;
      if (seenRescueKeys.has(key)) continue;
      if (new Date(req.updatedAt || req.createdAt).getTime() < staleCutoff) {
        seenRescueKeys.add(key);
        revenueRescue.push({
          id: key,
          type: 'aging_requirement',
          title: req.title || 'Active Requirement',
          evidence: 'No pipeline update in 14+ days — prioritize candidate submissions or client check-in.',
        });
      }
    }

    // Supportive joining-risk insights (never auto-rejects candidates)
    const joiningRisks: Array<{ pipelineId: string; stage: string; guidance: string; autoRejected: false }> = [];
    for (const item of pipelineItems) {
      const stage = String(item.currentStage || item.stage || '').toLowerCase();
      if (stage.includes('offer') || stage.includes('onboard')) {
        joiningRisks.push({
          pipelineId: item._id.toString(),
          stage: item.currentStage || item.stage || 'Offer',
          guidance: 'Schedule supportive pre-joining check-in to confirm notice buyout / start date readiness.',
          autoRejected: false,
        });
      }
    }

    // Idempotent daily check-in task creation (Render-safe)
    if (tasks.length === 0) {
      const seedTasks = [
        {
          agencyId: agencyObjId,
          idempotencyKey: `${agencyId}:${today}:pipeline_checkin`,
          scheduledForDate: today,
          title: 'Review active offer & interview pipeline conversion',
          category: 'pipeline_checkin' as const,
          priority: 'high' as const,
        },
        ...(revenueRescue.length > 0
          ? [
              {
                agencyId: agencyObjId,
                idempotencyKey: `${agencyId}:${today}:revenue_rescue`,
                scheduledForDate: today,
                title: `Follow up on ${revenueRescue.length} aging mandate(s)`,
                category: 'revenue_rescue' as const,
                priority: 'high' as const,
              },
            ]
          : []),
      ];
      for (const t of seedTasks) {
        await AiCeoDailyTask.updateOne({ idempotencyKey: t.idempotencyKey }, { $setOnInsert: t }, { upsert: true });
      }
    }

    const refreshedTasks = await AiCeoDailyTask.find({ agencyId: agencyObjId, scheduledForDate: today }).lean();

    return {
      goalPlan: goalPlan || null,
      dailyTasks: refreshedTasks,
      revenueRescue,
      joiningRisks: joiningRisks.slice(0, 15),
      outreachDrafts,
    };
  }

  static async completeTask(agencyId: string, taskId: string, outcomeNotes?: string) {
    await this.assertEnabled();
    const updated = await AiCeoDailyTask.findOneAndUpdate(
      { _id: taskId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { status: 'completed', outcomeNotes, completedAt: new Date() } },
      { new: true }
    );
    if (!updated) throw new AiCeoError('Task not found.', 404, 'TASK_NOT_FOUND');
    return updated;
  }

  static async approveOutreachDraft(agencyId: string, draftId: string, userId: string) {
    await this.assertEnabled();
    const updated = await AiCeoOutreachDraft.findOneAndUpdate(
      { _id: draftId, agencyId: new mongoose.Types.ObjectId(agencyId) },
      { $set: { status: 'approved', approvedByUserId: new mongoose.Types.ObjectId(userId), approvedAt: new Date() } },
      { new: true }
    );
    if (!updated) throw new AiCeoError('Outreach draft not found.', 404, 'DRAFT_NOT_FOUND');
    return updated;
  }
}
