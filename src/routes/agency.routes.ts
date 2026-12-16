import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Client } from '../models/Client.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { AuditLog } from '../models/AuditLog.js';
import { requireAuth, AuthenticatedRequest, enforceAgencyIsolation, requireRole } from '../middleware/auth.js';
import { BillingService } from '../services/billingService.js';
import { generateToken } from '../utils/jwt.js';
import { ROLES } from '../config/constants.js';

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
        verificationStatus: 'verified', // Verified on onboarding
        availableSlots: 1, // 1 Complimentary trial slot to test immediate requirement creation!
        totalSlotsPurchased: 1,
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
      isVerified: true,
    });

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

// 2. Get Agency Dashboard Details & Stats
router.get('/dashboard-stats', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const agencyId = req.user?.agencyId;
    const agency = await Agency.findById(agencyId);
    if (!agency) return res.status(404).json({ success: false, message: 'Agency not found.' });

    const [activeRequirements, totalClients, occupiedSlots, walletTxs] = await Promise.all([
      JobRequirement.countDocuments({ agencyId, status: 'active' }),
      Client.countDocuments({ agencyId }),
      RequirementSlot.countDocuments({ agencyId, status: 'occupied' }),
      WalletTransaction.find({ agencyId }).sort({ createdAt: -1 }).limit(5),
    ]);

    res.json({
      success: true,
      agency,
      stats: {
        availableSlots: agency.availableSlots,
        totalSlotsPurchased: agency.totalSlotsPurchased,
        occupiedSlots,
        activeRequirements,
        totalClients,
        walletBalanceRupees: agency.walletBalanceRupees,
      },
      recentTransactions: walletTxs,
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
      { new: true }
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
      { new: true }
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
