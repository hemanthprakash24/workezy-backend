import { Candidate, ICandidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { JobApplication } from '../models/JobApplication.js';
import { MatchingEngine } from './matchingEngine.js';
import { Subscription } from '../models/Subscription.js';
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
    candidate.jobAssistExpiresAt = expiresDate;
    candidate.consent.allowInternalAutoApply = true; // Auto-apply authorization active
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
    const query: any = {
      hasActiveJobAssist: true,
      jobAssistExpiresAt: { $gt: new Date() },
      'consent.allowInternalAutoApply': true,
      $or: [{ resumeIntelligence: { $exists: false } }, { isProfileConfirmed: true }],
    };
    if (candidateId) query._id = candidateId;

    const candidates = await Candidate.find(query);
    // Find active internal requirements
    const activeRequirements = await JobRequirement.find({
      status: 'active',
      expiresAt: { $gt: new Date() },
    });

    let newApplicationsSubmitted = 0;
    const summary: Array<{ candidateName: string; requirementTitle: string; matchScore: number }> = [];

    for (const cand of candidates) {
      for (const req of activeRequirements) {
        // 1. Check if application already exists (prevent duplicates)
        const alreadyApplied = await JobApplication.findOne({
          requirementId: req._id,
          candidateId: cand._id,
        });

        if (alreadyApplied) continue;

        // 2. Fetch requirement skills and evaluate candidate with matching engine
        const reqSkills = await JobRequirementSkill.find({ requirementId: req._id }).lean();
        const evaluation = await MatchingEngine.evaluateCandidate(req, cand, reqSkills as any);

        // 3. Strict match criteria: Candidate must pass mandatory skills AND have >= 65% overall score
        if (evaluation.mandatoryPassed && evaluation.overallScore >= 65) {
          try {
            await JobApplication.create({
              requirementId: req._id,
              candidateId: cand._id,
              source: 'job_assist_auto',
              status: 'submitted',
              matchScore: evaluation.overallScore,
              matchExplanation: evaluation.matchingExplanation,
              isEligible: true,
              notes: 'Automatically submitted via Workessy Candidate Job Assist (Internal Platform Opportunity).',
            });

            // Increment count in active subscription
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
            // Idempotent duplicate-key guard (MongoDB E11000 on unique requirementId + candidateId index)
            if (err?.code === 11000 || (err?.name === 'MongoServerError' && err?.code === 11000)) {
              console.log(`[JobAssist] Application already exists for candidate ${cand._id} and requirement ${req._id}. Handled idempotently.`);
              continue;
            }
            throw err;
          }
        }
      }
    }

    return {
      candidatesProcessed: candidates.length,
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
