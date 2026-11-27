import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Client } from '../models/Client.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { JobRequirement } from '../models/JobRequirement.js';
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

    const existingAgency = await Agency.findOne({ officialEmail: officialEmail.toLowerCase() });
    if (existingAgency) {
      return res.status(400).json({ success: false, message: 'An agency with this official email already exists.' });
    }

    const agency = await Agency.create({
      name,
      officialEmail: officialEmail.toLowerCase(),
      phone,
      city,
      address,
      gstNumber,
      verificationStatus: 'verified', // Verified on onboarding
      availableSlots: 1, // 1 Complimentary trial slot to test immediate requirement creation!
      totalSlotsPurchased: 1,
    });

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      email: officialEmail.toLowerCase(),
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
    if (!clientName) return res.status(400).json({ success: false, message: 'Client name is required.' });

    const client = await Client.create({
      agencyId: req.user?.agencyId,
      clientName,
      industry,
      contactPerson,
      contactEmail,
      contactPhone,
      city,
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

router.put('/clients/:id', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const client = await Client.findOneAndUpdate(
      { _id: req.params.id, agencyId: req.user?.agencyId },
      { $set: req.body },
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
    const { quantity = 1 } = req.body;
    if (quantity < 1) return res.status(400).json({ success: false, message: 'Quantity must be at least 1.' });

    const result = await BillingService.purchaseRequirementSlots(
      req.user!.agencyId!,
      quantity,
      req.user!.userId
    );

    res.json({
      success: true,
      message: `Successfully purchased ${quantity} requirement slot(s).`,
      ...result,
    });
  } catch (err) {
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

router.post('/wallet/add-funds', requireAuth, enforceAgencyIsolation, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { amountRupees } = req.body;
    if (!amountRupees || amountRupees <= 0) {
      return res.status(400).json({ success: false, message: 'Please specify a valid amount in rupees.' });
    }

    const result = await BillingService.creditWallet(
      req.user!.agencyId!,
      amountRupees,
      'direct_topup',
      `Manual wallet balance recharge of ₹${amountRupees}`
    );

    res.json({
      success: true,
      message: `Successfully credited ₹${amountRupees} to agency wallet.`,
      ...result,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
