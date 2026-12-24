import { AiUsageDaily, AiQuotaState } from '../models/AiGatewayTelemetry.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { ExtractionCache } from '../models/ExtractionCache.js';

export interface CostBudgetCheckResult {
  allowed: boolean;
  reason?: string;
  dayRequestsUsed: number;
  dayTokensUsed: number;
  dailyRequestBudget: number;
  dailyTokenBudget: number;
}

const DEFAULT_COST_ASSUMPTIONS = {
  // Paid-tier replacement estimate for Groq/equivalent inference ($0.15 / 1M blended tokens)
  paidTierUsdPer1kTokens: 0.00015,
  // Free-tier actual cash expenditure = $0 (within free quota)
  freeTierCashUsd: 0,
  // Estimated marginal server/storage/PDF cost per operation in INR
  marginalCostInr: {
    resumeExtraction: 0.4,
    jdExtraction: 0.25,
    resumeRewrite: 0.6,
    pdfGeneration: 0.15,
    emailOtp: 0.05,
  },
  allocatedInfraPerActiveUserInr: 4.5,
  razorpayFeePercent: 2.0,
};

export class CostMonitorService {
  static getDayKey(date = new Date()): string {
    return date.toISOString().slice(0, 10);
  }

  static async checkDailyAiBudget(): Promise<CostBudgetCheckResult> {
    const settings = await SystemSettings.findOne().select('growthConfig.aiCostBudget').lean<any>();
    const budget = settings?.growthConfig?.aiCostBudget || {
      dailyRequestBudget: 1200,
      dailyTokenBudget: 400000,
    };

    const dayKey = this.getDayKey();
    const dailyRows = await AiUsageDaily.find({ day: dayKey }).lean();
    const dayRequestsUsed = dailyRows.reduce((s, r: any) => s + (r.requests || 0), 0);
    const dayTokensUsed = dailyRows.reduce((s, r: any) => s + (r.totalTokens || 0), 0);

    if (dayRequestsUsed >= budget.dailyRequestBudget) {
      return {
        allowed: false,
        reason: 'DAILY_AI_REQUEST_BUDGET_REACHED',
        dayRequestsUsed,
        dayTokensUsed,
        dailyRequestBudget: budget.dailyRequestBudget,
        dailyTokenBudget: budget.dailyTokenBudget,
      };
    }

    if (dayTokensUsed >= budget.dailyTokenBudget) {
      return {
        allowed: false,
        reason: 'DAILY_AI_TOKEN_BUDGET_REACHED',
        dayRequestsUsed,
        dayTokensUsed,
        dailyRequestBudget: budget.dailyRequestBudget,
        dailyTokenBudget: budget.dailyTokenBudget,
      };
    }

    return {
      allowed: true,
      dayRequestsUsed,
      dayTokensUsed,
      dailyRequestBudget: budget.dailyRequestBudget,
      dailyTokenBudget: budget.dailyTokenBudget,
    };
  }

  static async getDashboardSnapshot(days = 7) {
    const since = new Date(Date.now() - Math.max(1, days) * 86400000).toISOString().slice(0, 10);
    const [usageRows, quotaStates, cacheCount, settings] = await Promise.all([
      AiUsageDaily.find({ day: { $gte: since } }).sort({ day: -1 }).lean(),
      AiQuotaState.find().lean(),
      ExtractionCache.countDocuments({ verificationStatus: 'verified' }),
      SystemSettings.findOne().select('growthConfig').lean<any>(),
    ]);

    const totals = usageRows.reduce(
      (acc: any, r: any) => {
        acc.requests += r.requests || 0;
        acc.successes += r.successes || 0;
        acc.failures += r.failures || 0;
        acc.rateLimitErrors += r.rateLimitErrors || 0;
        acc.retries += r.retries || 0;
        acc.cacheHits += r.cacheHits || 0;
        acc.cacheMisses += r.cacheMisses || 0;
        acc.avoidedRequests += r.avoidedRequests || 0;
        acc.inputTokens += r.inputTokens || 0;
        acc.outputTokens += r.outputTokens || 0;
        acc.totalTokens += r.totalTokens || 0;
        acc.totalLatencyMs += r.totalLatencyMs || 0;
        return acc;
      },
      {
        requests: 0,
        successes: 0,
        failures: 0,
        rateLimitErrors: 0,
        retries: 0,
        cacheHits: 0,
        cacheMisses: 0,
        avoidedRequests: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        totalLatencyMs: 0,
      }
    );

    const estimatedPaidTierReplacementUsd =
      (totals.totalTokens / 1000) * DEFAULT_COST_ASSUMPTIONS.paidTierUsdPer1kTokens;
    const avgLatencyMs = totals.requests > 0 ? Math.round(totals.totalLatencyMs / totals.requests) : 0;

    return {
      windowDays: days,
      since,
      metricsLabel: 'Measured AI telemetry from AiUsageDaily + estimated cost models',
      totals: {
        ...totals,
        avgLatencyMs,
        verifiedCacheEntries: cacheCount,
      },
      costBreakdown: {
        actualCashExpenditureUsd: DEFAULT_COST_ASSUMPTIONS.freeTierCashUsd,
        estimatedPaidTierReplacementUsd: Number(estimatedPaidTierReplacementUsd.toFixed(4)),
        estimatedMarginalProcessingInrPerUnit: DEFAULT_COST_ASSUMPTIONS.marginalCostInr,
        allocatedInfraPerActiveUserInr: DEFAULT_COST_ASSUMPTIONS.allocatedInfraPerActiveUserInr,
        note: 'Estimated costs are modeled from observed token counts; free-tier Groq inference has $0 cash AI fee within quota.',
      },
      productUnitEconomics: this.computeProductUnitEconomics(settings?.growthConfig),
      quotaStates,
      dailyBreakdown: usageRows,
    };
  }

  static computeProductUnitEconomics(growthConfig?: any) {
    const gstMultiplier = 1.18;
    const feeRate = DEFAULT_COST_ASSUMPTIONS.razorpayFeePercent / 100;
    const mc = DEFAULT_COST_ASSUMPTIONS.marginalCostInr;

    const resumeProPrice = growthConfig?.candidateProducts?.resumeProPriceRupees ?? 199;
    const careerApplyPrice = growthConfig?.candidateProducts?.careerIntelligencePriceRupees ?? 699;
    const seatPrice = growthConfig?.membership?.pricePerAdditionalSeatRupees ?? 449;

    const resumeProEstCost = mc.resumeExtraction + mc.resumeRewrite * 5 + mc.pdfGeneration * 5 + resumeProPrice * gstMultiplier * feeRate;
    const careerApplyEstCost = mc.resumeExtraction + mc.resumeRewrite * 20 + mc.pdfGeneration * 20 + careerApplyPrice * gstMultiplier * feeRate;
    const seatEstCost = mc.jdExtraction * 2 + mc.resumeExtraction * 10 + seatPrice * gstMultiplier * feeRate;

    return [
      {
        product: 'Recruiter Competition Participant',
        priceInr: 0,
        estimatedProcessingCostInr: Number((mc.jdExtraction * 0).toFixed(2)),
        estimatedContributionInr: 0,
        note: 'Zero-LLM deterministic matching against preprocessed challenge dataset.',
      },
      {
        product: 'Five-CV Introductory Screening',
        priceInr: 0,
        estimatedProcessingCostInr: Number((mc.jdExtraction + mc.resumeExtraction * 5).toFixed(2)),
        estimatedContributionInr: Number((-(mc.jdExtraction + mc.resumeExtraction * 5)).toFixed(2)),
        note: 'Customer acquisition cost for verified organizations only.',
      },
      {
        product: 'Free Candidate Readiness Assessment & Preview',
        priceInr: 0,
        estimatedProcessingCostInr: Number((mc.resumeExtraction + mc.resumeRewrite).toFixed(2)),
        estimatedContributionInr: Number((-(mc.resumeExtraction + mc.resumeRewrite)).toFixed(2)),
        note: 'Capped by daily preview budget.',
      },
      {
        product: 'Resume Pro (₹199)',
        priceInr: resumeProPrice,
        estimatedProcessingCostInr: Number(resumeProEstCost.toFixed(2)),
        estimatedContributionInr: Number((resumeProPrice - resumeProEstCost).toFixed(2)),
        note: 'Contribution before taxes/partner commission/refund allocation.',
      },
      {
        product: 'Career Intelligence Apply (₹699 / 4m)',
        priceInr: careerApplyPrice,
        estimatedProcessingCostInr: Number(careerApplyEstCost.toFixed(2)),
        estimatedContributionInr: Number((careerApplyPrice - careerApplyEstCost).toFixed(2)),
        note: 'Contribution before taxes/partner commission/refund allocation.',
      },
      {
        product: 'Additional Recruiter Seat (₹449 / m)',
        priceInr: seatPrice,
        estimatedProcessingCostInr: Number(seatEstCost.toFixed(2)),
        estimatedContributionInr: Number((seatPrice - seatEstCost).toFixed(2)),
        note: 'Includes 1 eligible monthly intelligence benefit.',
      },
    ];
  }
}
