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
import { Payment } from '../models/Payment.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { BillingService } from '../services/billingService.js';
import { AIFactory } from '../services/ai/aiFactory.js';
import { ROLES } from '../config/constants.js';

const router = Router();

// Restrict all routes in this file to super_admin
router.use(requireAuth);
router.use(requireRole(ROLES.SUPER_ADMIN));

// 1. Central Executive Metrics
router.get('/overview-metrics', async (req: AuthenticatedRequest, res, next) => {
  try {
    const [
      totalCandidates,
      totalAgencies,
      activeRequirements,
      totalProfileReveals,
      activeJobAssistSubscriptions,
      totalApplications,
      settings,
    ] = await Promise.all([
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

    // Financial revenue calculation - direct from verified paid transactions
    const [paidPayments, packagesRevenue, slotsRevenue, jobAssistRevenue] = await Promise.all([
      Payment.aggregate([
        { $match: { status: 'paid' } },
        {
          $group: {
            _id: null,
            totalBaseRupees: { $sum: '$amountRupees' },
            totalGstRupees: { $sum: '$gstAmountRupees' },
            totalCollectedRupees: { $sum: '$totalAmountRupees' },
          },
        },
      ]),
      ProfileReveal.aggregate([
        { $group: { _id: null, totalReveals: { $sum: 1 } } },
      ]),
      Agency.aggregate([
        { $group: { _id: null, totalSlots: { $sum: '$totalSlotsPurchased' } } },
      ]),
      Subscription.aggregate([
        { $group: { _id: null, totalRevenue: { $sum: '$pricePaidRupees' } } },
      ]),
    ]);

    const verifiedCollectedRevenue = paidPayments[0]?.totalBaseRupees || 0;
    const estimatedSlotRevenue = (slotsRevenue[0]?.totalSlots || 0) * (settings.requirementSlotPriceRupees || 2500);
    const estimatedSubRevenue = jobAssistRevenue[0]?.totalRevenue || 0;
    const totalEstimatedRevenueRupees = verifiedCollectedRevenue > 0
      ? verifiedCollectedRevenue
      : (estimatedSlotRevenue + estimatedSubRevenue);

    res.json({
      success: true,
      metrics: {
        totalCandidates,
        totalAgencies,
        activeRequirements,
        totalProfileReveals,
        activeJobAssistSubscriptions,
        totalApplications,
        totalEstimatedRevenueRupees,
        activeAIProvider: settings.aiProvider,
        activeAIModel: settings.activeAIModel,
      },
    });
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

    const user = await User.findByIdAndUpdate(req.params.id, { status }, { new: true }).select('-passwordHash');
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
      { new: true }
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
      profilePackage30PriceRupees,
      profilePackage50PriceRupees,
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

    if (requirementSlotPriceRupees !== undefined) settings.requirementSlotPriceRupees = requirementSlotPriceRupees;
    if (profilePackage30PriceRupees !== undefined) settings.profilePackage30PriceRupees = profilePackage30PriceRupees;
    if (profilePackage50PriceRupees !== undefined) settings.profilePackage50PriceRupees = profilePackage50PriceRupees;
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

    res.json({
      success: true,
      config: {
        activeProvider: settings?.aiProvider || process.env.AI_PROVIDER || 'gemini',
        activeModel: settings?.activeAIModel,
        fallbackProvider: settings?.aiFallbackProvider || 'none',
        fallbackModel: settings?.aiFallbackModel || '',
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

export default router;
