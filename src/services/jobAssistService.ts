import {CareerAgentProfile} from '../models/CareerAgent.js';
import {CareerAgentService} from './careerAgentService.js';
import { Candidate, ICandidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { MatchingEngine } from './matchingEngine.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { Subscription } from '../models/Subscription.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { BillingService } from './billingService.js';

export class JobAssistService {
  /**
   * Candidate purchases 6-month Job Assist subscription (₹200).
   */
  static async subscribeJobAssist(candidateId: string, userId: string, paymentDetails?: any) {
    const candidate = await Candidate.findById(candidateId);
    if (!candidate) throw new Error('Candidate not found.');

    const pricing = await BillingService.getPricingSettings();
    const bill = BillingService.calculateGST(pricing.jobAssistPriceRupees, pricing.gstRatePercent);

    const startDate = new Date();
    const expiresDate = new Date();
    expiresDate.setMonth(expiresDate.getMonth() + (pricing.jobAssistDurationMonths || 6));

    if(paymentDetails?.orderId && paymentDetails?.paymentId){
      const existing=await Subscription.findOne({candidateId,userId,orderId:paymentDetails.orderId,paymentId:paymentDetails.paymentId});
      if(existing)return {subscription:existing,bill};
    }
    const subscription = await Subscription.create({
      candidateId: candidate._id,
      userId,
      planType: 'job_assist_6m',
      durationMonths: pricing.jobAssistDurationMonths || 6,
      pricePaidRupees: bill.basePriceRupees,
      gstPaidRupees: bill.gstAmountRupees,
      paymentId: paymentDetails?.paymentId || `PAY-${Date.now()}`,
      orderId: paymentDetails?.orderId || `ORD-${Date.now()}`,
      startDate,
      expiresDate,
      isActive: true,
    });

    candidate.hasActiveJobAssist = true;
    if(!candidate.jobAssistExpiresAt||candidate.jobAssistExpiresAt<expiresDate)candidate.jobAssistExpiresAt=expiresDate;
    // Payment does not imply consent to send applications. Keep the candidate's existing preference.
    await candidate.save();

    return { subscription, bill };
  }

  /**
   * Run continuous automated job matching and application submission for Job Assist candidates.
   * STRICT RESTRICTIONS ENFORCED:
   * 1. Only applies to internal Workessy openings (never external job boards).
   * 2. Checks candidate authorization (can be paused/withdrawn).
   * 3. Prevents duplicate applications to same opening.
   * 4. Does not apply to expired or closed jobs.
   * 5. Enforces mandatory skill compliance and high relevance threshold.
   */
  static async processAutomatedApplications(candidateId?: string): Promise<{
    candidatesProcessed: number;
    newApplicationsSubmitted: number;
    summary: Array<{ candidateName: string; requirementTitle: string; matchScore: number }>;
  }> {
    const settings = await SystemSettings.findOne().select('launchControls workezzy3').lean<any>();
    if (settings?.launchControls?.maintenanceMode || settings?.launchControls?.pauseJobAssistProcessing) {
      return { candidatesProcessed: 0, newApplicationsSubmitted: 0, summary: [] };
    }
    const query: any = {
      hasActiveJobAssist: true,
      jobAssistExpiresAt: { $gt: new Date() },
      'consent.allowInternalAutoApply': true,
      extractionStatus: { $nin: ['degraded', 'failed'] },
      isProfileConfirmed: true,
    };
    if (candidateId) query._id = candidateId;

    const activeRequirements = await JobRequirement.find({
      status: 'active', isPublic:true, externalApplyUrl:{$in:[null,'']},
      expiresAt: { $gt: new Date() },
    }).lean();

    if (activeRequirements.length === 0) {
      return { candidatesProcessed: 0, newApplicationsSubmitted: 0, summary: [] };
    }

    const reqIds = activeRequirements.map((r) => r._id);
    const allReqSkills = await JobRequirementSkill.find({ requirementId: { $in: reqIds } }).lean();
    const reqSkillsMap = new Map<string, any[]>();
    for (const rs of allReqSkills) {
      const k = rs.requirementId.toString();
      if (!reqSkillsMap.has(k)) reqSkillsMap.set(k, []);
      reqSkillsMap.get(k)!.push(rs);
    }

    let candidatesProcessed = 0;
    let newApplicationsSubmitted = 0;
    const summary: Array<{ candidateName: string; requirementTitle: string; matchScore: number }> = [];
    const batchSize = 200;
    let lastId: any = null;

    while (true) {
      const batchQuery = lastId ? { ...query, _id: { $gt: lastId } } : query;
      const candidates = await Candidate.find(batchQuery).sort({ _id: 1 }).limit(batchSize).lean();
      if (candidates.length === 0) break;
      lastId = candidates[candidates.length - 1]._id;
      candidatesProcessed += candidates.length;

      const candIds = candidates.map((c) => c._id);
      const [allCandSkills, allCandProjects, existingApps] = await Promise.all([
        CandidateSkill.find({ candidateId: { $in: candIds } }).lean(),
        CandidateProject.find({ candidateId: { $in: candIds } }).lean(),
        JobApplication.find({ candidateId: { $in: candIds }, requirementId: { $in: reqIds } })
          .select('candidateId requirementId')
          .lean(),
      ]);

      const skillsByCand = new Map<string, any[]>();
      for (const s of allCandSkills) {
        const k = s.candidateId.toString();
        if (!skillsByCand.has(k)) skillsByCand.set(k, []);
        skillsByCand.get(k)!.push(s);
      }
      const projectsByCand = new Map<string, any[]>();
      for (const p of allCandProjects) {
        const k = p.candidateId.toString();
        if (!projectsByCand.has(k)) projectsByCand.set(k, []);
        projectsByCand.get(k)!.push(p);
      }
      const appliedSet = new Set(
        existingApps.map((a: any) => `${a.candidateId.toString()}:${a.requirementId.toString()}`)
      );

      const agents=await CareerAgentProfile.find({candidateId:{$in:candIds}}).lean();
      for (const cand of candidates) {
        const agent=agents.find(p=>String(p.candidateId)===String(cand._id));
        if(agent && (!settings?.workezzy3?.careerAgentEnabled || !settings.workezzy3.careerAgentAutoApplyEnabled ||
          !agent.consents.autoApplyEnabled || !cand.isProfileConfirmed)) continue;
        const cKey = cand._id.toString();
        const candSkills = skillsByCand.get(cKey) || [];
        const candProjects = projectsByCand.get(cKey) || [];

        for (const req of activeRequirements) {
          if(agent && !CareerAgentService.fits(agent,req)) continue;
          const rKey = req._id.toString();
          if (appliedSet.has(`${cKey}:${rKey}`)) continue;

          const reqSkills = reqSkillsMap.get(rKey) || [];
          const evaluation = MatchingEngine.evaluateCandidateInMemory(
            req,
            cand,
            reqSkills as any,
            candSkills,
            candProjects
          );

          if (evaluation.mandatoryPassed && evaluation.overallScore >= 65) {
            try {
              if(agent){
                const queued=await CareerAgentService.queueApplication(cKey,String(cand.userId),rKey,'auto_apply');
                if(queued.status!=='submitted') continue;
              } else await JobApplication.create({
                requirementId: req._id,
                candidateId: cand._id,
                source: 'job_assist_auto',
                status: 'submitted',
                matchScore: evaluation.overallScore,
                matchExplanation: evaluation.matchingExplanation,
                isEligible: true,
                notes: 'Automatically submitted via Workessy Candidate Job Assist (Internal Platform Opportunity).',
              });

              appliedSet.add(`${cKey}:${rKey}`);
              await Subscription.updateOne(
                { candidateId: cand._id, isActive: true },
                { $inc: { totalApplicationsTriggered: 1 } }
              );

              newApplicationsSubmitted++;
              summary.push({
                candidateName: cand.fullName,
                requirementTitle: req.title,
                matchScore: evaluation.overallScore,
              });
            } catch (err: any) {
              if (err?.code === 11000 || (err?.name === 'MongoServerError' && err?.code === 11000)) {
                continue;
              }
              throw err;
            }
          }
        }
      }

      if (candidates.length < batchSize) break;
    }

    return {
      candidatesProcessed,
      newApplicationsSubmitted,
      summary,
    };
  }

  /**
   * Pause or withdraw candidate auto-apply authorization.
   */
  static async toggleAutoApplyAuthorization(candidateId: string, allow: boolean) {
    const candidate = await Candidate.findById(candidateId);
    if (!candidate) throw new Error('Candidate not found.');

    candidate.consent.allowInternalAutoApply = allow;
    candidate.consent.consentTimestamp = new Date();
    await candidate.save();

    return { allowInternalAutoApply: candidate.consent.allowInternalAutoApply };
  }
}
