import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Client } from '../models/Client.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { AuditLog } from '../models/AuditLog.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { JobApplication } from '../models/JobApplication.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { Payment } from '../models/Payment.js';
import { RefundRequest } from '../models/RefundRequest.js';
import { ScreeningCreditLot, ScreeningCreditReservation } from '../models/ScreeningCredit.js';
import { financialTransaction } from '../services/financialTransaction.js';
import { isObjectIdOrHexString } from 'mongoose';
import { ScreeningCreditService } from '../services/screeningCreditService.js';
import { requireAuth, AuthenticatedRequest, enforceAgencyIsolation, requireRole } from '../middleware/auth.js';
import { BillingService } from '../services/billingService.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';
import { Organization } from '../models/Organization.js';
import { normalizeClaim, teamsEnabled } from '../services/organizationService.js';

const router = Router();

// 1. Agency Registration
router.post('/register', async (req, res, next) => {
  try {
    const { name, officialEmail, phone, city, address, gstNumber, adminFullName, password } = req.body;

    if (!name || !officialEmail || !phone || !city || !adminFullName || !password) {
      return res.status(400).json({ success: false, message: 'All required agency registration fields must be provided.' });
    }

    const normalizedEmail = officialEmail.toLowerCase().trim();
    const [existingAgency, existingUser] = await Promise.all([
      Agency.findOne({ officialEmail: normalizedEmail }).select('_id').lean(),
      User.findOne({ email: normalizedEmail }).select('_id').lean(),
    ]);
    if (existingAgency || existingUser) {
      return res.status(400).json({ success: false, message: 'An agency or user with this official email already exists.' });
    }

    const [agency, passwordHash] = await Promise.all([
      Agency.create({
        name,
        officialEmail: normalizedEmail,
        phone,
        city,
        address,
        gstNumber,
        verificationStatus: teamsEnabled() ? 'pending' : 'verified',
                  productAccountType:'hiresmart',
          aiCeoRental:{enabled:false,standaloneOnly:false,paymentManaged:true},
          availableSlots: 0, // Zero free-trial policy: no complimentary slots or credits
        totalSlotsPurchased: 0,
      }),
      bcrypt.hash(password, 8),
    ]);

    const user = await User.create({
      email: normalizedEmail,
      fullName: adminFullName,
      phone,
      passwordHash,
      role: ROLES.AGENCY_ADMIN,
      agencyId: agency._id,
      isVerified: !teamsEnabled(),
    });

    if (teamsEnabled()) {
      await Organization.create({agencyId:agency._id,owner:user._id,normalizedName:normalizeClaim(agency.name),
        businessKey:agency.gstNumber ? normalizeClaim(agency.gstNumber) : undefined});
    }
    const token = generateToken({
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
      agencyId: agency._id.toString(),
      tokenVersion: user.tokenVersion ?? 0,
    });

    res.status(201).json({
      success: true,
      message: 'Agency registered successfully.',
      token,
      agency,
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        agencyId: agency._id,
      },
    });
  } catch (err) {
    next(err);
  }
});


/** Neutral AI Chiefs-only account: no HireSmart access, credits, seats or paid entitlements. */
router.post('/register-ai-chiefs', async (req,res,next)=>{
  try {
    const {name,officialEmail,phone,city,adminFullName,password,policyAccepted}=req.body||{};
    if(policyAccepted!==true || ![name,officialEmail,phone,city,adminFullName,password].every(v=>typeof v==='string' && v.trim()) ||
       name.length>160 || adminFullName.length>100 || city.length>80 ||
       !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(officialEmail) || officialEmail.length>254 ||
       password.length<8 || password.length>128 || phone.length>30)
      return res.status(400).json({success:false,message:'Enter valid business details and accept the account policies.'});
    const email=officialEmail.toLowerCase().trim();
    if(await Agency.exists({officialEmail:email}) || await User.exists({email}))
      return res.status(409).json({success:false,message:'This account already exists. Sign in instead.'});
    const passwordHash=await bcrypt.hash(password,12);
    const {agency,user}=await financialTransaction(async()=>{
      const agency=await Agency.create({
        name:name.trim(),officialEmail:email,phone:phone.trim(),city:city.trim(),
        productAccountType:'ai_chiefs_only', verificationStatus:teamsEnabled()?'pending':'verified',
        availableSlots:0,totalSlotsPurchased:0,walletBalanceRupees:0,
        aiCeoRental:{enabled:false,standaloneOnly:true,paymentManaged:true},
      });
      const user=await User.create({email,fullName:adminFullName.trim(),phone:phone.trim(),
        passwordHash,role:ROLES.AGENCY_ADMIN,agencyId:agency._id,isVerified:!teamsEnabled()});
      await Organization.create({agencyId:agency._id,owner:user._id,
        normalizedName:normalizeClaim(agency.name),plan:'solo',seats:1,paidSeats:0,
        review:teamsEnabled()?'pending':'verified'});
      return {agency,user};
    });
    const token=generateToken({userId:String(user._id),email:user.email,role:user.role,
      agencyId:String(agency._id),tokenVersion:user.tokenVersion??0});
    return res.status(201).json({success:true,message:'AI Boardroom business account created.',token,
      agency:{id:agency._id,name:agency.name,productAccountType:agency.productAccountType},
      user:{id:user._id,email:user.email,fullName:user.fullName,role:user.role,agencyId:agency._id,productAccountType:agency.productAccountType}});
  }catch(err:any){if(err?.code===11000)return res.status(409).json({success:false,message:'This business account already exists.'});next(err);}
});
// 2. Get Agency Dashboard Details & Stats
router.get('/dashboard-stats', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    const agency = await Agency.findById(agencyId);
    if (!agency) return res.status(404).json({ success: false, message: 'Agency not found.' });

    const agencyReqIds = await JobRequirement.find({ agencyId }).distinct('_id').catch(() => []);
    const [
      activeRequirements,
      totalClients,
      occupiedSlots,
      walletTxs,
      activePackages,
      screeningSummary,
      applicationsReceived,
      pendingScreeningApplications,
      privateCvPoolCount,
      matchShortlisted,
      appShortlisted,
      privateShortlisted,
      pricing,
    ] = await Promise.all([
      JobRequirement.countDocuments({ agencyId, status: 'active' }),
      Client.countDocuments({ agencyId }),
      RequirementSlot.countDocuments({ agencyId, status: 'occupied' }),
      WalletTransaction.find({ agencyId }).sort({ createdAt: -1 }).limit(5),
      ProfilePackage.find({ agencyId, status: 'active' }).lean().catch(() => []),
      ScreeningCreditService.getCreditSummary(String(agencyId)).catch(() => ({ availableCredits: 0, reservedCredits: 0, totalPurchasedCredits: 0, lots: [] })),
      agencyReqIds.length > 0 ? JobApplication.countDocuments({ requirementId: { $in: agencyReqIds } }).catch(() => 0) : Promise.resolve(0),
      agencyReqIds.length > 0 ? JobApplication.countDocuments({ requirementId: { $in: agencyReqIds }, screeningStatus: 'pending_screening' }).catch(() => 0) : Promise.resolve(0),
      PrivateAgencyCandidate.countDocuments({ agencyId }).catch(() => 0),
      agencyReqIds.length > 0 ? CandidateMatch.countDocuments({ requirementId: { $in: agencyReqIds }, recruiterStatus: 'shortlisted' }).catch(() => 0) : Promise.resolve(0),
      agencyReqIds.length > 0 ? JobApplication.countDocuments({ requirementId: { $in: agencyReqIds }, status: 'shortlisted' }).catch(() => 0) : Promise.resolve(0),
      PrivateAgencyCandidate.countDocuments({ agencyId, recruiterStatus: 'shortlisted' }).catch(() => 0),
      BillingService.getPricingSettings().catch(() => null),
    ]);

    const availableRevealCredits = (activePackages as any[]).reduce(
      (sum, pkg) => sum + Math.max(0, (pkg.profileAllowance || 0) - (pkg.profilesRevealedCount || 0)),
      0
    );
    const shortlistedCandidates = (matchShortlisted || 0) + (appShortlisted || 0) + (privateShortlisted || 0);

    const finance = !req.organization || req.organization.permissions.includes('finance');
    res.json({
      success: true,
      agency: finance ? agency : {name:agency.name,_id:agency._id},
      stats: {
        availableSlots: agency.availableSlots,
        totalSlotsPurchased: agency.totalSlotsPurchased,
        occupiedSlots,
        activeRequirements,
        totalClients,
        walletBalanceRupees: finance ? agency.walletBalanceRupees : undefined,
        availableRevealCredits,
        activeRevealPackagesCount: (activePackages as any[]).length,
        availableScreeningCredits: screeningSummary.availableCredits,
        reservedScreeningCredits: screeningSummary.reservedCredits,
        applicationsReceived,
        pendingScreeningApplications,
        privateCvPoolCount,
        shortlistedCandidates,
        requireSlotForRequirement: Boolean(pricing?.launchControls?.requireSlotForRequirement),
        paidScreeningEnabled: Boolean(pricing?.launchControls?.paidScreeningEnabled),
        recruitmentPaymentsEnabled: Boolean(pricing?.launchControls?.recruitmentPaymentsEnabled),
      },
      recentTransactions: finance ? walletTxs : [],
    });
  } catch (err) {
    next(err);
  }
});

// 2B. Centralized Credits & Billing Summary
router.post('/assign-package', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    if (!agencyId || !req.organization?.permissions.includes('spend')) return res.sendStatus(403);
    const { kind, packageId, requirementId } = req.body || {};
    if (!['reveal', 'screening'].includes(kind) || !isObjectIdOrHexString(packageId) || !isObjectIdOrHexString(requirementId)) {
      return res.status(400).json({ message: 'Choose a package and a requirement.' });
    }
    const assigned = await financialTransaction(async () => {
      const job = await JobRequirement.findOne({ _id: requirementId, agencyId, status: 'active', postingType: { $ne: 'free_job_posting' } });
      if (!job) return false;
      const filter = { _id: packageId, agencyId, pendingAssignment: true, requirementId: null, status: 'active' as const };
      const update = { $set: { requirementId: job._id, requirementVersion: job.intelligenceVersion ?? 1 }, $unset: { pendingAssignment: 1 } };
      if (kind === 'screening') {
        const result = await ScreeningCreditLot.updateOne({
          ...filter, remainingCredits: { $gt: 0 }, resultExpiresAt: { $gt: new Date() },
          scopeSource: { $in: ['external_app', 'private_cv', 'inbound_email'] },
        }, update);
        return result.modifiedCount === 1;
      }
      const result = await ProfilePackage.updateOne({ ...filter, profilesRevealedCount: 0 }, update);
      if (!result.modifiedCount) return false;
      await JobRequirement.updateOne({ _id: job._id, agencyId }, { $set: { activePackageId: packageId } });
      return true;
    });
    if (!assigned) return res.status(409).json({ message: 'Package or requirement unavailable. Refresh and choose an active requirement.' });
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.get('/credits-summary', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user!.agencyId!;
    const [
      agency,
      revealPackages,
      screeningSummary,
      screeningHistory,
      walletTransactions,
      purchasedSlots,
      payments,
      refundRequests,
      pricing,
    ] = await Promise.all([
      Agency.findById(agencyId).lean(),
      ProfilePackage.find({ agencyId }).populate('requirementId', 'title status').sort({ createdAt: -1 }).lean(),
      ScreeningCreditService.getCreditSummary(agencyId),
      ScreeningCreditReservation.find({ agencyId }).sort({ createdAt: -1 }).limit(50).lean(),
      WalletTransaction.find({ agencyId }).sort({ createdAt: -1 }).limit(50).lean(),
      RequirementSlot.find({ agencyId }).sort({ createdAt: -1 }).limit(50).lean(),
      Payment.find({ agencyId }).sort({ createdAt: -1 }).limit(50).lean(),
      RefundRequest.find({ agencyId }).sort({ createdAt: -1 }).limit(30).lean(),
      BillingService.getPricingSettings(),
    ]);

    if (!agency) return res.status(404).json({ success: false, message: 'Agency not found.' });

    const availableRevealCredits = (revealPackages as any[]).reduce(
      (sum, pkg) => sum + (pkg.status === 'active' ? Math.max(0, (pkg.profileAllowance || 0) - (pkg.profilesRevealedCount || 0)) : 0),
      0
    );

    res.json({
      success: true,
      availableRevealCredits,
      revealPackages,
      screeningSummary,
      screeningHistory,
      walletBalanceRupees: agency.walletBalanceRupees || 0,
      walletTransactions,
      availableSlots: agency.availableSlots || 0,
      purchasedSlots,
      payments,
      refundRequests,
      pricing: {
        gstRatePercent: pricing.gstRatePercent,
        walletExpiryDays: pricing.walletExpiryDays,
        requirementSlotPriceRupees: pricing.requirementSlotPriceRupees,
        revealPackages: [
          { packageType: 'pkg_10', name: 'Starter', credits: 10, basePrice: pricing.profilePackage10PriceRupees },
          { packageType: 'pkg_30', name: 'Growth', credits: 30, basePrice: pricing.profilePackage30PriceRupees },
          { packageType: 'pkg_50', name: 'Professional', credits: 50, basePrice: pricing.profilePackage50PriceRupees },
          { packageType: 'pkg_100', name: 'Agency', credits: 100, basePrice: pricing.profilePackage100PriceRupees },
        ],
        screeningPackages: [
          { packageType: 'screen_50', name: 'Starter', credits: 50, basePrice: pricing.screeningPackage50PriceRupees },
          { packageType: 'screen_100', name: 'Growth', credits: 100, basePrice: pricing.screeningPackage100PriceRupees },
          { packageType: 'screen_250', name: 'Professional', credits: 250, basePrice: pricing.screeningPackage250PriceRupees },
          { packageType: 'screen_500', name: 'Business', credits: 500, basePrice: pricing.screeningPackage500PriceRupees },
          { packageType: 'screen_1000', name: 'Agency', credits: 1000, basePrice: pricing.screeningPackage1000PriceRupees },
        ],
        launchControls: {
          requireSlotForRequirement: Boolean(pricing.launchControls?.requireSlotForRequirement),
          paidScreeningEnabled: Boolean(pricing.launchControls?.paidScreeningEnabled),
          recruitmentPaymentsEnabled: Boolean(pricing.launchControls?.recruitmentPaymentsEnabled),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// 3. Client Management
router.get('/clients', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const clients = await Client.find({ agencyId: req.user?.agencyId }).sort({ createdAt: -1 });
    res.json({ success: true, clients });
  } catch (err) {
    next(err);
  }
});

router.post('/clients', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { clientName, industry, contactPerson, contactEmail, contactPhone, city, notes } = req.body;
    if (!clientName || !clientName.trim()) {
      return res.status(400).json({ success: false, message: 'Client name is required.' });
    }

    const trimmedName = clientName.trim();
    // Validate duplicate client name within the agency's tenant (case-insensitive)
    const existing = await Client.findOne({
      agencyId: req.user?.agencyId,
      clientName: { $regex: new RegExp(`^${trimmedName.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&')}$`, 'i') },
    });

    if (existing) {
      return res.status(409).json({
        success: false,
        message: `A client named '${trimmedName}' already exists for your agency.`,
        client: existing,
      });
    }

    const client = await Client.create({
      agencyId: req.user?.agencyId,
      clientName: trimmedName,
      industry: (industry || '').trim(),
      contactPerson: (contactPerson || '').trim(),
      contactEmail: (contactEmail || '').trim(),
      contactPhone: (contactPhone || '').trim(),
      city: (city || '').trim(),
      notes,
    });

    res.status(201).json({ success: true, message: 'Client added successfully.', client });
  } catch (err) {
    next(err);
  }
});

router.get('/clients/:id', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const client = await Client.findOne({ _id: req.params.id, agencyId: req.user?.agencyId });
    if (!client) return res.status(404).json({ success: false, message: 'Client not found.' });

    const requirements = await JobRequirement.find({
      agencyId: req.user?.agencyId,
      clientId: client._id,
    }).sort({ createdAt: -1 });

    res.json({ success: true, client, requirements });
  } catch (err) {
    next(err);
  }
});

const ALLOWED_CLIENT_UPDATE_FIELDS = [
  'clientName',
  'industry',
  'contactPerson',
  'contactEmail',
  'contactPhone',
  'city',
  'notes',
] as const;

router.put('/clients/:id', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const bodyKeys = Object.keys(body);
    const disallowedKeys = bodyKeys.filter(
      (k) => !(ALLOWED_CLIENT_UPDATE_FIELDS as readonly string[]).includes(k)
    );

    if (disallowedKeys.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Protected or unsupported field(s) cannot be modified: ${disallowedKeys.join(', ')}`,
      });
    }

    const sanitizedUpdate: Record<string, string> = {};
    for (const field of ALLOWED_CLIENT_UPDATE_FIELDS) {
      if (body[field] !== undefined) {
        sanitizedUpdate[field] = typeof body[field] === 'string' ? body[field].trim() : String(body[field]);
      }
    }

    if (Object.keys(sanitizedUpdate).length === 0) {
      return res.status(400).json({ success: false, message: 'No valid editable client fields provided.' });
    }

    const client = await Client.findOneAndUpdate(
      { _id: req.params.id, agencyId: req.user?.agencyId },
      { $set: sanitizedUpdate },
      { returnDocument: 'after' }
    );
    if (!client) return res.status(404).json({ success: false, message: 'Client not found.' });

    res.json({ success: true, message: 'Client updated successfully.', client });
  } catch (err) {
    next(err);
  }
});

// 4. Requirement Slots Management
router.get('/slots', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const slots = await RequirementSlot.find({ agencyId: req.user?.agencyId })
      .populate('currentRequirementId')
      .sort({ createdAt: -1 });

    res.json({ success: true, slots });
  } catch (err) {
    next(err);
  }
});

router.post('/slots/purchase', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { quantity = 1, paymentMethod } = req.body;
    const qty = Math.floor(Number(quantity));
    if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
      return res.status(400).json({ success: false, message: 'Quantity must be an integer between 1 and 100.' });
    }

    if (paymentMethod !== 'wallet') {
      return res.status(402).json({
        success: false,
        message: 'Payment verification is required. Use /api/payments/create-order or specify paymentMethod: "wallet" with sufficient balance.',
      });
    }

    const result = await BillingService.purchaseRequirementSlots(
      req.user!.agencyId!,
      qty,
      req.user!.userId,
      { paymentMethod: 'wallet' }
    );

    res.json({
      success: true,
      message: `Successfully purchased ${qty} requirement slot(s) via agency wallet.`,
      ...result,
    });
  } catch (err: any) {
    if (err?.message?.includes('Insufficient wallet balance')) {
      return res.status(402).json({ success: false, message: err.message });
    }
    next(err);
  }
});

// Extend slot by 15 days upon confirmation client is still hiring
router.post('/slots/:slotId/extend', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const slot = await RequirementSlot.findOne({
      _id: req.params.slotId,
      agencyId: req.user?.agencyId,
    });

    if (!slot) return res.status(404).json({ success: false, message: 'Requirement slot not found.' });

    if (slot.extensionGranted) {
      return res.status(400).json({ success: false, message: 'This slot has already received its 15-day extension.' });
    }

    const pricing = await BillingService.getPricingSettings();
    const extDays = pricing.slotExtensionDays || 15;

    slot.extensionGranted = true;
    slot.extensionDays = extDays;
    if (slot.expiresDate) {
      slot.expiresDate = new Date(slot.expiresDate.getTime() + extDays * 24 * 60 * 60 * 1000);
    }
    await slot.save();

    if (slot.currentRequirementId) {
      await JobRequirement.findByIdAndUpdate(slot.currentRequirementId, {
        $inc: { extensionCount: 1 },
        lastExtendedAt: new Date(),
        expiresAt: slot.expiresDate,
      });
    }

    res.json({
      success: true,
      message: `Slot validity successfully extended by ${extDays} days.`,
      slot,
    });
  } catch (err) {
    next(err);
  }
});

// 5. Wallet Management
router.get('/wallet', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    // Expire overdue credit lots first
    await BillingService.expireOverdueCreditLots(req.user?.agencyId);

    const [agency, transactions] = await Promise.all([
      Agency.findById(req.user?.agencyId),
      WalletTransaction.find({ agencyId: req.user?.agencyId }).sort({ createdAt: -1 }),
    ]);

    res.json({
      success: true,
      balanceRupees: agency?.walletBalanceRupees || 0,
      transactions,
    });
  } catch (err) {
    next(err);
  }
});

// Super Admin only: Manual wallet adjustment with mandatory audit trail.
// Agency users (recruiter / agency_admin) and candidates are strictly forbidden from direct wallet crediting.
router.post('/wallet/add-funds', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { agencyId, amountRupees, reason } = req.body;
    const numericAmount = Number(amountRupees);
    if (!agencyId || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Valid agencyId and positive amountRupees are required.' });
    }
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ success: false, message: 'Administrative reason is required for wallet adjustment.' });
    }

    const agency = await Agency.findById(agencyId);
    if (!agency) {
      return res.status(404).json({ success: false, message: 'Target agency not found.' });
    }

    const result = await BillingService.creditWallet(
      agencyId,
      numericAmount,
      'admin_adjustment',
      `Super Admin wallet adjustment of ₹${numericAmount}: ${String(reason).trim()}`
    );

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_WALLET_CREDIT_ADJUSTMENT',
      entityType: 'Agency',
      entityId: agencyId,
      details: {
        amountRupees: numericAmount,
        reason: String(reason).trim(),
        newBalanceRupees: result.newBalance,
      },
    });

    res.json({
      success: true,
      message: `Successfully credited ₹${numericAmount} to agency wallet.`,
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

// Recruiter Notification Preferences (scoped strictly to the authenticated recruiter user)
router.get('/notification-preferences', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await User.findById(req.user?.userId).select('email fullName notificationPreferences').lean();
    if (!user) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }
    res.json({
      success: true,
      email: user.email,
      notificationPreferences: {
        applicationEmails: user.notificationPreferences?.applicationEmails || 'immediate',
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/notification-preferences', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const applicationEmails = req.body?.applicationEmails;
    const ALLOWED = ['immediate', 'daily_summary', 'disabled'];
    if (!applicationEmails || !ALLOWED.includes(applicationEmails)) {
      return res.status(400).json({
        success: false,
        message: `Invalid applicationEmails preference. Allowed values: ${ALLOWED.join(', ')}.`,
      });
    }

    const updated = await User.findByIdAndUpdate(
      req.user?.userId,
      { $set: { 'notificationPreferences.applicationEmails': applicationEmails } },
      { returnDocument: 'after' }
    ).select('email notificationPreferences');

    if (!updated) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    res.json({
      success: true,
      message: 'Notification preferences updated.',
      notificationPreferences: {
        applicationEmails: updated.notificationPreferences?.applicationEmails || 'immediate',
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
