import { Router } from 'express';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { ProfileReveal } from '../models/ProfileReveal.js';
import { Subscription } from '../models/Subscription.js';
import { JobApplication } from '../models/JobApplication.js';
import { AuditLog } from '../models/AuditLog.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { attributeFirstSale, Commission } from '../services/collectionJournal.js';
import { Payment } from '../models/Payment.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { BillingService } from '../services/billingService.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { ROLES } from '../config/constants.js';
import { MonitoringService } from '../services/monitoringService.js';
import { UpstashRedisService } from '../services/upstashRedisService.js';
import { AIGatewayService } from '../services/ai/aiGateway.js';
import { ExtractionQueueService } from '../services/extractionQueueService.js';

const router = Router();

// Restrict all routes in this file to super_admin
import { readQuality } from '../services/resumeQuality.js';
router.use(requireAuth);
router.use(requireRole(ROLES.SUPER_ADMIN));

router.post('/commissions', async (req:AuthenticatedRequest,res,next) => {
  try {
    const {orderId,freelancerId,rateBps}=req.body;
    if (typeof orderId!=='string'||typeof freelancerId!=='string'||!/^[0-9a-f]{24}$/i.test(freelancerId))
      return res.status(400).json({success:false,message:'Order and freelancer required.'});
    const commission=await attributeFirstSale(orderId,freelancerId,String(req.user?.userId),rateBps);
    return res.status(201).json({success:true,commission});
  } catch(error){next(error);}
});

router.get('/commissions', async (_req,res,next)=>{
  try {
    res.json({success:true,payoutsEnabled:false,commissions:await Commission.find().sort({createdAt:-1}).limit(100).lean()});
  } catch(error){next(error);}
});

// 1. Central Executive Metrics
router.get('/overview-metrics', async (req: AuthenticatedRequest, res, next) => {
  try {
    const [
      resumeMetrics,
      totalCandidates,
      totalAgencies,
      activeRequirements,
      totalProfileReveals,
      activeJobAssistSubscriptions,
      totalApplications,
      settings,
    ] = await Promise.all([
      readQuality().catch(() => {
        console.error('[ResumeQuality] Snapshot unavailable.');
        return null;
      }),
      Candidate.countDocuments(),
      Agency.countDocuments(),
      JobRequirement.countDocuments({ status: 'active' }),
      ProfileReveal.countDocuments(),
      Subscription.countDocuments({ isActive: true, expiresDate: { $gt: new Date() } }).then(async (count) => {
        if (count > 0) return count;
        // Fallback sync: if candidate profiles have active Job Assist enabled
        return await Candidate.countDocuments({ hasActiveJobAssist: true, jobAssistExpiresAt: { $gt: new Date() } });
      }),
      JobApplication.countDocuments(),
      BillingService.getPricingSettings(),
    ]);

    // Financial revenue calculation - cash collections exclude internal wallet debits to prevent double-counting
    const now = new Date();
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const activeWindowStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [
      paidCashPayments,
      walletTopupPayments,
      walletConsumedPayments,
      refundedPayments,
      revenueByProductAgg,
      salesPeriodsAgg,
      payingAgenciesIds,
      walletLiabilityAgg,
      activeCandidates,
      slotsRevenue,
      jobAssistRevenue,
    ] = await Promise.all([
      Payment.aggregate([
        { $match: { status: 'paid', paymentMethod: { $ne: 'wallet' } } },
        {
          $group: {
            _id: null,
            totalBaseRupees: { $sum: '$amountRupees' },
            totalGstRupees: { $sum: '$gstAmountRupees' },
            totalCollectedRupees: { $sum: '$totalAmountRupees' },
            paidCount: { $sum: 1 },
          },
        },
      ]),
      Payment.aggregate([
        { $match: { status: 'paid', itemType: 'wallet_topup' } },
        { $group: { _id: null, total: { $sum: '$totalAmountRupees' } } },
      ]),
      Payment.aggregate([
        { $match: { status: 'paid', paymentMethod: 'wallet' } },
        { $group: { _id: null, total: { $sum: '$totalAmountRupees' } } },
      ]),
      Payment.aggregate([
        { $match: { status: 'refunded' } },
        { $group: { _id: null, total: { $sum: '$totalAmountRupees' } } },
      ]),
      Payment.aggregate([
        { $match: { status: 'paid', paymentMethod: { $ne: 'wallet' } } },
        {
          $group: {
            _id: '$itemType',
            baseRupees: { $sum: '$amountRupees' },
            gstRupees: { $sum: '$gstAmountRupees' },
            collectedRupees: { $sum: '$totalAmountRupees' },
            count: { $sum: 1 },
          },
        },
      ]),
      Payment.aggregate([
        { $match: { status: 'paid', paymentMethod: { $ne: 'wallet' } } },
        {
          $group: {
            _id: null,
            dailySalesRupees: { $sum: { $cond: [{ $gte: ['$createdAt', dayStart] }, '$totalAmountRupees', 0] } },
            weeklySalesRupees: { $sum: { $cond: [{ $gte: ['$createdAt', weekStart] }, '$totalAmountRupees', 0] } },
            monthlySalesRupees: { $sum: { $cond: [{ $gte: ['$createdAt', monthStart] }, '$totalAmountRupees', 0] } },
          },
        },
      ]),
      Payment.distinct('agencyId', { status: 'paid', paymentMethod: { $ne: 'wallet' }, agencyId: { $ne: null } }),
      Agency.aggregate([
        { $group: { _id: null, totalLiability: { $sum: '$walletBalanceRupees' } } },
      ]),
      Candidate.countDocuments({ lastActiveAt: { $gte: activeWindowStart } }),
      Agency.aggregate([
        { $group: { _id: null, totalSlots: { $sum: '$totalSlotsPurchased' } } },
      ]),
      Subscription.aggregate([
        { $group: { _id: null, totalRevenue: { $sum: '$pricePaidRupees' } } },
      ]),
    ]);

    const verifiedCollectedRevenue = paidCashPayments[0]?.totalBaseRupees || 0;
    const totalGstCollectedRupees = paidCashPayments[0]?.totalGstRupees || 0;
    const totalCashCollectedRupees = paidCashPayments[0]?.totalCollectedRupees || 0;
    const walletTopupRupees = walletTopupPayments[0]?.total || 0;
    const walletConsumedRupees = walletConsumedPayments[0]?.total || 0;
    const refundedRupees = refundedPayments[0]?.total || 0;
    const outstandingWalletLiabilityRupees = walletLiabilityAgg[0]?.totalLiability || 0;
    const payingAgenciesCount = Array.isArray(payingAgenciesIds) ? payingAgenciesIds.length : 0;
    const estimatedSlotRevenue = (slotsRevenue[0]?.totalSlots || 0) * (settings.requirementSlotPriceRupees || 2500);
    const estimatedSubRevenue = jobAssistRevenue[0]?.totalRevenue || 0;
    const totalEstimatedRevenueRupees = verifiedCollectedRevenue > 0
      ? verifiedCollectedRevenue
      : (estimatedSlotRevenue + estimatedSubRevenue);

    const [aiGatewayMetrics, extractionQueue] = await Promise.all([
      AIGatewayService.getPlatformMetrics(7).catch(() => null),
      ExtractionQueueService.getQueueStats().catch(() => null),
    ]);

    res.json({
      success: true,
      metrics: {
        resumeMetrics,
        aiGatewayMetrics,
        extractionQueue,
        totalCandidates,
        activeCandidates,
        totalAgencies,
        payingAgenciesCount,
        activeRequirements,
        totalProfileReveals,
        activeJobAssistSubscriptions,
        totalApplications,
        totalEstimatedRevenueRupees,
        totalCashCollectedRupees,
        totalGstCollectedRupees,
        walletTopupRupees,
        walletConsumedRupees,
        outstandingWalletLiabilityRupees,
        refundedRupees,
        revenueByProduct: revenueByProductAgg,
        salesPeriods: salesPeriodsAgg[0] || { dailySalesRupees: 0, weeklySalesRupees: 0, monthlySalesRupees: 0 },
        activeAIProvider: settings.aiProvider,
        activeAIModel: settings.activeAIModel,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/launch-controls', async (req: AuthenticatedRequest, res, next) => {
  try {
    const settings = (await SystemSettings.findOne().lean()) || ({} as any);
    const [aiGatewayMetrics, extractionQueue] = await Promise.all([
      AIGatewayService.getPlatformMetrics(1).catch(() => null),
      ExtractionQueueService.getQueueStats().catch(() => null),
    ]);
    res.json({
      success: true,
      launchControls: settings.launchControls || {
        allowCandidateRegistration: true,
        allowAgencyRegistration: true,
        allowResumeUploads: true,
        pauseResumeProcessing: false,
        pauseJdProcessing: false,
        pauseJobAssistProcessing: false,
        pauseNewPayments: false,
        academyPurchasesEnabled: true,
        recruitmentPaymentsEnabled: true,
        paidScreeningEnabled: true,
        requireSlotForRequirement: false,
        freeRequirementsPerDayLimit: 25,
        freeJdsPerDayLimit: 30,
        liveRefundsEnabled: false,
        maintenanceMode: false,
        aiConcurrencyLimit: 2,
        agencyQuotaReservedPercent: 20,
      },
      aiGatewayMetrics,
      extractionQueue,
    });
  } catch (err) {
    next(err);
  }
});

router.put('/launch-controls', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { reason, ...updates } = req.body || {};
    let settings = await SystemSettings.findOne();
    if (!settings) settings = await SystemSettings.create({});

    const current = settings.launchControls || ({} as any);
    const nextControls = {
      allowCandidateRegistration: updates.allowCandidateRegistration ?? current.allowCandidateRegistration ?? true,
      allowAgencyRegistration: updates.allowAgencyRegistration ?? current.allowAgencyRegistration ?? true,
      allowResumeUploads: updates.allowResumeUploads ?? current.allowResumeUploads ?? true,
      pauseResumeProcessing: updates.pauseResumeProcessing ?? current.pauseResumeProcessing ?? false,
      pauseJdProcessing: updates.pauseJdProcessing ?? current.pauseJdProcessing ?? false,
      pauseJobAssistProcessing: updates.pauseJobAssistProcessing ?? current.pauseJobAssistProcessing ?? false,
      pauseNewPayments: updates.pauseNewPayments ?? current.pauseNewPayments ?? false,
      academyPurchasesEnabled: updates.academyPurchasesEnabled ?? current.academyPurchasesEnabled ?? true,
      recruitmentPaymentsEnabled: updates.recruitmentPaymentsEnabled ?? current.recruitmentPaymentsEnabled ?? true,
      paidScreeningEnabled: updates.paidScreeningEnabled ?? current.paidScreeningEnabled ?? true,
      requireSlotForRequirement: updates.requireSlotForRequirement ?? current.requireSlotForRequirement ?? false,
      freeRequirementsPerDayLimit: Math.min(500, Math.max(1, Number(updates.freeRequirementsPerDayLimit ?? current.freeRequirementsPerDayLimit ?? 25))),
      freeJdsPerDayLimit: Math.min(500, Math.max(1, Number(updates.freeJdsPerDayLimit ?? current.freeJdsPerDayLimit ?? 30))),
      liveRefundsEnabled: updates.liveRefundsEnabled ?? current.liveRefundsEnabled ?? false,
      maintenanceMode: updates.maintenanceMode ?? current.maintenanceMode ?? false,
      aiConcurrencyLimit: Math.min(20, Math.max(1, Number(updates.aiConcurrencyLimit ?? current.aiConcurrencyLimit ?? 2))),
      agencyQuotaReservedPercent: Math.min(80, Math.max(5, Number(updates.agencyQuotaReservedPercent ?? current.agencyQuotaReservedPercent ?? 20))),
    };

    settings.launchControls = nextControls;
    settings.lastUpdatedBy = req.user?.userId ? new (await import('mongoose')).default.Types.ObjectId(req.user.userId) : undefined;
    await settings.save();

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'UPDATE_LAUNCH_CONTROLS',
      entityType: 'SystemSettings',
      entityId: settings._id.toString(),
      details: { reason: reason || 'Launch control update', nextControls },
    });

    res.json({ success: true, launchControls: settings.launchControls });
  } catch (err) {
    next(err);
  }
});

// 2. User Management
router.get('/users', async (req, res, next) => {
  try {
    const { role } = req.query;
    const query: any = {};
    if (role) query.role = role;

    const users = await User.find(query)
      .select('-passwordHash -otpCode')
      .populate('agencyId', 'name')
      .sort({ createdAt: -1 })
      .limit(100);

    res.json({ success: true, users });
  } catch (err) {
    next(err);
  }
});

router.put('/users/:id/status', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { status } = req.body;
    if (!['active', 'suspended'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status value.' });
    }

    const updatePayload: Record<string, unknown> = { status };
    const updateQuery =
      status === 'suspended'
        ? { $set: updatePayload, $inc: { tokenVersion: 1 } }
        : { $set: updatePayload };

    const user = await User.findByIdAndUpdate(req.params.id, updateQuery, { returnDocument: 'after' }).select('-passwordHash');
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'UPDATE_USER_STATUS',
      entityType: 'User',
      entityId: user._id.toString(),
      details: { newStatus: status },
    });

    res.json({ success: true, message: `User status changed to ${status}.`, user });
  } catch (err) {
    next(err);
  }
});

// 3. Agency Governance
router.get('/agencies', async (req, res, next) => {
  try {
    const agencies = await Agency.find().sort({ createdAt: -1 });
    res.json({ success: true, agencies });
  } catch (err) {
    next(err);
  }
});

router.put('/agencies/:id/verification', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { verificationStatus } = req.body;
    if (!['pending', 'verified', 'rejected'].includes(verificationStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid verification status.' });
    }

    const agency = await Agency.findByIdAndUpdate(
      req.params.id,
      {
        verificationStatus,
        verifiedAt: verificationStatus === 'verified' ? new Date() : undefined,
        verifiedBy: req.user?.userId,
      },
      { returnDocument: 'after' }
    );

    res.json({ success: true, message: `Agency verification status updated to ${verificationStatus}.`, agency });
  } catch (err) {
    next(err);
  }
});

// 4. Commercial Business Settings
router.get('/pricing-settings', async (req, res, next) => {
  try {
    const settings = await BillingService.getPricingSettings();
    res.json({ success: true, settings });
  } catch (err) {
    next(err);
  }
});

router.put('/pricing-settings', async (req: AuthenticatedRequest, res, next) => {
  try {
    const {
      requirementSlotPriceRupees,
      profilePackage10PriceRupees,
      profilePackage30PriceRupees,
      profilePackage50PriceRupees,
      profilePackage100PriceRupees,
      screeningTrialCredits,
      externalAppFreeAllowance,
      screeningPackage50PriceRupees,
      screeningPackage100PriceRupees,
      screeningPackage250PriceRupees,
      screeningPackage500PriceRupees,
      screeningPackage1000PriceRupees,
      jobAssistPriceRupees,
      jobAssistDurationMonths,
      gstRatePercent,
      defaultSlotValidityDays,
      slotExtensionDays,
      walletExpiryDays,
      aiProvider,
      activeAIModel,
      ollamaBaseUrl,
      ollamaTimeoutMs,
      aiFallbackProvider,
      aiFallbackModel,
    } = req.body;

    let settings = await SystemSettings.findOne();
    if (!settings) {
      settings = new SystemSettings();
    }

    BillingService.applyCommercialPolicy(settings);
    if (requirementSlotPriceRupees !== undefined) settings.requirementSlotPriceRupees = requirementSlotPriceRupees;
    if (profilePackage10PriceRupees !== undefined) settings.profilePackage10PriceRupees = profilePackage10PriceRupees;
    if (profilePackage30PriceRupees !== undefined) settings.profilePackage30PriceRupees = profilePackage30PriceRupees;
    if (profilePackage50PriceRupees !== undefined) settings.profilePackage50PriceRupees = profilePackage50PriceRupees;
    if (profilePackage100PriceRupees !== undefined) settings.profilePackage100PriceRupees = profilePackage100PriceRupees;
    if ([screeningTrialCredits, externalAppFreeAllowance].some(value => value !== undefined && value !== 0)) {
      return res.status(400).json({ success:false, message:'Complimentary premium allowances must remain zero.' });
    }
    const { screeningResultLimits, additionalResultPrices } = req.body;
    const valid = (a: unknown, length: number) => Array.isArray(a) && a.length === length &&
      a.every((n: number) => Number.isSafeInteger(n) && n > 0);
    if ((screeningResultLimits !== undefined && (!valid(screeningResultLimits, 5) ||
        screeningResultLimits.some((n: number, i: number) => n > [50,100,250,500,1000][i]))) ||
        (additionalResultPrices !== undefined && !valid(additionalResultPrices, 4)) ||
        Object.entries(req.body).some(([k,v]) => /PriceRupees$/.test(k) && (!Number.isSafeInteger(v) || Number(v) <= 0))) {
      return res.status(400).json({success:false, message:'Invalid commercial terms.'});
    }
    settings.screeningTrialCredits = 0;
    settings.externalAppFreeAllowance = 0;
    settings.raasCatalogVersion = (settings.raasCatalogVersion ?? 2) + 1;
    if (screeningResultLimits) settings.screeningResultLimits = screeningResultLimits;
    if (additionalResultPrices) settings.additionalResultPrices = additionalResultPrices;
    if (screeningPackage50PriceRupees !== undefined) settings.screeningPackage50PriceRupees = screeningPackage50PriceRupees;
    if (screeningPackage100PriceRupees !== undefined) settings.screeningPackage100PriceRupees = screeningPackage100PriceRupees;
    if (screeningPackage250PriceRupees !== undefined) settings.screeningPackage250PriceRupees = screeningPackage250PriceRupees;
    if (screeningPackage500PriceRupees !== undefined) settings.screeningPackage500PriceRupees = screeningPackage500PriceRupees;
    if (screeningPackage1000PriceRupees !== undefined) settings.screeningPackage1000PriceRupees = screeningPackage1000PriceRupees;
    if (jobAssistPriceRupees !== undefined) settings.jobAssistPriceRupees = jobAssistPriceRupees;
    if (jobAssistDurationMonths !== undefined) settings.jobAssistDurationMonths = jobAssistDurationMonths;
    if (gstRatePercent !== undefined) settings.gstRatePercent = gstRatePercent;
    if (defaultSlotValidityDays !== undefined) settings.defaultSlotValidityDays = defaultSlotValidityDays;
    if (slotExtensionDays !== undefined) settings.slotExtensionDays = slotExtensionDays;
    if (walletExpiryDays !== undefined) settings.walletExpiryDays = walletExpiryDays;
    if (aiProvider) settings.aiProvider = aiProvider;
    if (activeAIModel) settings.activeAIModel = activeAIModel;
    if (ollamaBaseUrl !== undefined) settings.ollamaBaseUrl = ollamaBaseUrl;
    if (ollamaTimeoutMs !== undefined) settings.ollamaTimeoutMs = ollamaTimeoutMs;
    if (aiFallbackProvider !== undefined) settings.aiFallbackProvider = aiFallbackProvider;
    if (aiFallbackModel !== undefined) settings.aiFallbackModel = aiFallbackModel;
    settings.lastUpdatedBy = req.user?.userId as any;

    await settings.save();
    await BillingService.invalidatePricingCache();

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'UPDATE_SYSTEM_SETTINGS',
      entityType: 'SystemSettings',
      entityId: settings._id.toString(),
      details: req.body,
    });

    res.json({
      success: true,
      message: 'Business pricing & AI configuration updated successfully. Existing purchases retain original terms.',
      settings,
    });
  } catch (err) {
    next(err);
  }
});

// 5. AI Observability & Live Provider Health Controls
router.get('/ai-status', async (req: AuthenticatedRequest, res, next) => {
  try {
    const healthData = await AIFactory.checkAllProvidersHealth();
    const settings = await SystemSettings.findOne().lean();

    const activeProvider = process.env.AI_PROVIDER || settings?.aiProvider || 'groq';
    const activeModel =
      activeProvider === 'groq'
        ? process.env.GROQ_MODEL || settings?.activeAIModel || 'openai/gpt-oss-20b'
        : settings?.activeAIModel;
    const fallbackProvider = process.env.AI_FALLBACK_PROVIDER || settings?.aiFallbackProvider || 'groq';
    const fallbackModel =
      process.env.AI_FALLBACK_MODEL ||
      settings?.aiFallbackModel ||
      (fallbackProvider === 'groq' ? 'openai/gpt-oss-120b' : '');

    res.json({
      success: true,
      config: {
        activeProvider,
        activeModel,
        fallbackProvider,
        fallbackModel,
        ollamaBaseUrl: settings?.ollamaBaseUrl || 'http://localhost:11434',
        ollamaTimeoutMs: settings?.ollamaTimeoutMs || 30000,
      },
      health: healthData,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/ai-test', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { provider, model, baseUrl, timeoutMs } = req.body;
    const testProvider = AIFactory.createProvider(provider, model, { baseUrl, timeoutMs });

    if (!testProvider) {
      return res.status(400).json({
        success: false,
        message: `Provider '${provider}' could not be initialized. Check API keys or configuration.`,
      });
    }

    const startTime = Date.now();
    const testPrompt = 'Analyze: Candidate has 5 years experience in Java, Spring Boot, and PostgreSQL.';
    const schema = '{ "skills": [string], "yearsExperience": number }';

    const output = await testProvider.generateJSON(testPrompt, schema, { timeoutMs: timeoutMs || 15000 });
    const latencyMs = Date.now() - startTime;

    res.json({
      success: true,
      provider,
      model: testProvider.modelName,
      latencyMs,
      output,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: `AI provider test failed: ${err.message}`,
    });
  }
});

// 5. Audit Logs
router.get('/audit-logs', async (req, res, next) => {
  try {
    const logs = await AuditLog.find().sort({ timestamp: -1 }).limit(100);
    res.json({ success: true, logs });
  } catch (err) {
    next(err);
  }
});

// 6. Trigger Job Assist Autonomous Matching Batch
router.post('/trigger-job-assist-cycle', async (req, res, next) => {
  try {
    const result = await JobAssistService.processAutomatedApplications();
    res.json({
      success: true,
      message: 'Job Assist automated application cycle executed successfully.',
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// 7. Admin Candidate Management & Oversight
router.get('/candidates', async (req, res, next) => {
  try {
    const { search, isConfirmed, hasJobAssist, page = '1', limit = '20' } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const query: any = {};
    if (search && typeof search === 'string' && search.trim()) {
      const searchRegex = new RegExp(search.trim(), 'i');
      query.$or = [
        { fullName: searchRegex },
        { email: searchRegex },
        { currentTitle: searchRegex },
        { currentCity: searchRegex },
      ];
    }

    if (isConfirmed !== undefined) {
      query.isProfileConfirmed = isConfirmed === 'true';
    }
    if (hasJobAssist !== undefined) {
      query.hasActiveJobAssist = hasJobAssist === 'true';
    }

    const [total, candidates] = await Promise.all([
      Candidate.countDocuments(query),
      Candidate.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    res.json({
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      candidates,
    });
  } catch (err) {
    next(err);
  }
});

// 8. Admin Requirement Management (Cross-Agency Oversight)
router.get('/requirements', async (req, res, next) => {
  try {
    const { search, status, agencyId, page = '1', limit = '20' } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const query: any = {};
    if (search && typeof search === 'string' && search.trim()) {
      const searchRegex = new RegExp(search.trim(), 'i');
      query.$or = [{ title: searchRegex }, { location: searchRegex }];
    }
    if (status) query.status = status;
    if (agencyId) query.agencyId = agencyId;

    const [total, requirements] = await Promise.all([
      JobRequirement.countDocuments(query),
      JobRequirement.find(query)
        .populate('agencyId', 'name email verificationStatus')
        .populate('clientId', 'clientName')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    res.json({
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      requirements,
    });
  } catch (err) {
    next(err);
  }
});

// 9. Admin Applications Oversight (All candidate submissions)
router.get('/applications', async (req, res, next) => {
  try {
    const { source, status, page = '1', limit = '20' } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const query: any = {};
    if (source) query.source = source;
    if (status) query.status = status;

    const [total, applications] = await Promise.all([
      JobApplication.countDocuments(query),
      JobApplication.find(query)
        .populate('candidateId', 'fullName email currentTitle totalExperienceYears')
        .populate('requirementId', 'title location openingsCount status')
        .sort({ appliedAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    res.json({
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      applications,
    });
  } catch (err) {
    next(err);
  }
});

// 10. Admin Financial Transaction Logs & Revenue Auditing
router.get('/payments', async (req, res, next) => {
  try {
    const { status, itemType, page = '1', limit = '20' } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const query: any = {};
    if (status) query.status = status;
    if (itemType) query.itemType = itemType;

    const [total, payments, summary] = await Promise.all([
      Payment.countDocuments(query),
      Payment.find(query)
        .populate('userId', 'fullName email role')
        .populate('agencyId', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Payment.aggregate([
        { $match: { status: 'paid', paymentMethod: { $ne: 'wallet' } } },
        {
          $group: {
            _id: null,
            totalBase: { $sum: '$amountRupees' },
            totalGst: { $sum: '$gstAmountRupees' },
            totalCollected: { $sum: '$totalAmountRupees' },
            paidCount: { $sum: 1 },
          },
        },
      ]),
    ]);

    res.json({
      success: true,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      revenueSummary: summary[0] || { totalBase: 0, totalGst: 0, totalCollected: 0, paidCount: 0 },
      payments,
    });
  } catch (err) {
    next(err);
  }
});

// 8. Super Admin Complimentary Entitlement Grant (Audited)
router.post('/grant-entitlement', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { agencyId, grantType, quantity = 1, requirementId, packageType = 'pkg_30', reason } = req.body;
    if (!agencyId || !grantType || !reason || !String(reason).trim()) {
      return res.status(400).json({
        success: false,
        message: 'agencyId, grantType, and an administrative reason are required.',
      });
    }

    let result: any;
    if (grantType === 'requirement_slots') {
      result = await BillingService.purchaseRequirementSlots(agencyId, quantity, req.user!.userId, {
        paymentMethod: 'admin_grant',
        skipLedger: true,
      });
    } else if (grantType === 'profile_package') {
      if (!requirementId) {
        return res.status(400).json({ success: false, message: 'requirementId is required for profile_package grant.' });
      }
      result = await BillingService.purchaseProfilePackage(agencyId, requirementId, packageType, req.user!.userId, {
        paymentMethod: 'admin_grant',
        skipLedger: true,
      });
      await JobRequirement.findByIdAndUpdate(requirementId, { activePackageId: result.profilePackage._id });
    } else {
      return res.status(400).json({ success: false, message: 'Invalid grantType.' });
    }

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_COMPLIMENTARY_ENTITLEMENT_GRANT',
      entityType: grantType === 'requirement_slots' ? 'Agency' : 'ProfilePackage',
      entityId: agencyId,
      details: { grantType, quantity, requirementId, packageType, reason: String(reason).trim() },
    });

    res.json({
      success: true,
      message: `Complimentary ${grantType} granted and audited.`,
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// Super Admin: correct an agency's officialEmail and its matching agency_admin User email
router.patch('/agencies/:agencyId/email', async (req: AuthenticatedRequest, res, next) => {
  try {
    const newEmail = String(req.body?.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
      return res.status(400).json({ success: false, message: 'Valid email address is required.' });
    }
    const agency = await Agency.findById(req.params.agencyId);
    if (!agency) {
      return res.status(404).json({ success: false, message: 'Agency not found.' });
    }
    const oldEmail = agency.officialEmail;
    if (oldEmail === newEmail) {
      return res.json({ success: true, agency, message: 'Email is already set to this address.' });
    }
    const [existingAgency, existingUser] = await Promise.all([
      Agency.exists({ officialEmail: newEmail, _id: { $ne: agency._id } }),
      User.exists({ email: newEmail, agencyId: { $ne: agency._id } }),
    ]);
    if (existingAgency || existingUser) {
      return res.status(409).json({ success: false, message: 'This email is already in use by another account.' });
    }

    agency.officialEmail = newEmail;
    await agency.save();

    await User.updateMany(
      { agencyId: agency._id, email: oldEmail },
      { $set: { email: newEmail }, $inc: { tokenVersion: 1 } }
    );

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_AGENCY_EMAIL_UPDATED',
      entityType: 'Agency',
      entityId: String(agency._id),
      details: { oldEmail, newEmail },
    });

    res.json({ success: true, agency, message: `Updated agency email from ${oldEmail} to ${newEmail}.` });
  } catch (err) {
    next(err);
  }
});

// Operational & Security Monitoring Snapshot
router.get('/system-metrics', async (_req: AuthenticatedRequest, res) => {
  res.json({
    success: true,
    monitoring: MonitoringService.getSnapshot(),
    redis: UpstashRedisService.getMetrics(),
  });
});

export default router;
