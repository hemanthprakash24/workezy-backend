import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { Agency } from '../models/Agency.js';
import { generateToken } from '../utils/jwt.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';

const router = Router();

// 1. Send OTP (Simulated secure OTP generation)
router.post('/send-otp', async (req, res, next) => {
  try {
    const { email, phone } = req.body;
    if (!email && !phone) {
      return res.status(400).json({ success: false, message: 'Email or mobile number is required.' });
    }

    // Generate 6-digit OTP (for testing/development, fixed deterministic or logged code)
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    const query = email ? { email: email.toLowerCase() } : { phone };
    await User.updateOne(
      query,
      { $set: { otpCode, otpExpiresAt } },
      { upsert: false }
    );

    console.log(`[AUTH] Generated OTP for ${email || phone}: ${otpCode}`);

    res.json({
      success: true,
      message: 'OTP sent successfully to your registered contact.',
      // Provide OTP in response during development/test mode for seamless verification
      otpCode: process.env.NODE_ENV !== 'production' ? otpCode : undefined,
    });
  } catch (err) {
    next(err);
  }
});

// 2. Register Candidate
router.post('/register', async (req, res, next) => {
  try {
    const { email, password, fullName, phone, role = ROLES.CANDIDATE } = req.body;

    if (!email || !fullName) {
      return res.status(400).json({ success: false, message: 'Email and full name are required.' });
    }

    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({ success: false, message: 'A user with this email already exists.' });
    }

    let passwordHash = undefined;
    if (password) {
      passwordHash = await bcrypt.hash(password, 10);
    }

    // Public registration strictly registers candidates only.
    // Agencies must register via /api/agency/register. Super Admin accounts cannot be created publicly.
    const user = await User.create({
      email: email.toLowerCase(),
      fullName,
      phone,
      passwordHash,
      role: ROLES.CANDIDATE,
      isVerified: true,
    });

    let candidateId = undefined;
    if (user.role === ROLES.CANDIDATE) {
      const cand = await Candidate.create({
        userId: user._id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone || '',
        totalExperienceYears: 0,
      });
      candidateId = cand._id.toString();
    }

    const token = generateToken({
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
      candidateId,
    });

    res.status(201).json({
      success: true,
      token,
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        candidateId,
      },
    });
  } catch (err) {
    next(err);
  }
});

// 3. Login
router.post('/login', async (req, res, next) => {
  try {
    const { email, password, otpCode } = req.body;

    if (!email) {
      return res.status(400).json({ success: false, message: 'Email is required.' });
    }

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      return res.status(404).json({ success: false, message: 'No account found with this email.' });
    }

    if (user.status === 'suspended') {
      return res.status(403).json({ success: false, message: 'This account has been suspended. Please contact support.' });
    }

    // Verify either Password or OTP
    if (password && user.passwordHash) {
      const matches = await bcrypt.compare(password, user.passwordHash);
      if (!matches) {
        return res.status(401).json({ success: false, message: 'Invalid credentials.' });
      }
    } else if (otpCode) {
      if (user.otpCode !== otpCode || !user.otpExpiresAt || user.otpExpiresAt < new Date()) {
        return res.status(401).json({ success: false, message: 'Invalid or expired OTP code.' });
      }
      user.otpCode = undefined;
      user.otpExpiresAt = undefined;
    } else {
      return res.status(400).json({ success: false, message: 'Valid password or OTP is required.' });
    }

    user.lastLoginAt = new Date();
    await user.save();

    let candidateId = undefined;
    if (user.role === ROLES.CANDIDATE) {
      const cand = await Candidate.findOne({ userId: user._id });
      candidateId = cand?._id.toString();
    }

    const token = generateToken({
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
      agencyId: user.agencyId?.toString(),
      candidateId,
    });

    res.json({
      success: true,
      token,
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        agencyId: user.agencyId,
        candidateId,
      },
    });
  } catch (err) {
    next(err);
  }
});

// 4. Current Authenticated User Profile
router.get('/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await User.findById(req.user?.userId).select('-passwordHash -otpCode');
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    let extra: any = {};
    if (user.role === ROLES.CANDIDATE) {
      extra.candidate = await Candidate.findOne({ userId: user._id });
    } else if (user.agencyId) {
      extra.agency = await Agency.findById(user.agencyId);
    }

    res.json({
      success: true,
      user,
      ...extra,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
