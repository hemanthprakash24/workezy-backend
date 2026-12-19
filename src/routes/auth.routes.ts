import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Candidate } from '../models/Candidate.js';
import { Agency } from '../models/Agency.js';
import { generateToken } from '../utils/jwt.js';
import { getJwtSecret } from '../config/secrets.js';
import {
  requireAuth,
  AuthenticatedRequest,
  revokeSingleToken,
  revokeUserTokens,
} from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { NotificationDeliveryService, DeliveryProviderError } from '../services/notificationDeliveryService.js';
import { UpstashRedisService } from '../services/upstashRedisService.js';

const router = Router();
const inFlightMfaUsers = new Set<string>();

const MAX_OTP_ATTEMPTS = 5;
const MAX_FAILED_PASSWORD_ATTEMPTS = 5;
const PASSWORD_LOCK_MS = 15 * 60 * 1000; // 15 minutes progressive cooldown
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const getResendCooldownMs = () => Number(process.env.OTP_RESEND_COOLDOWN_MS ?? 60_000);

async function isAccountLoginLocked(user: any): Promise<number | null> {
  const now = Date.now();
  if (user.loginLockUntil && user.loginLockUntil.getTime() > now) {
    return Math.max(1, Math.ceil((user.loginLockUntil.getTime() - now) / 1000));
  }
  const redisLock = await UpstashRedisService.get<number>(`auth:login_lock:${user._id.toString()}`);
  if (redisLock === 1) {
    return Math.ceil(PASSWORD_LOCK_MS / 1000);
  }
  return null;
}

async function recordFailedPasswordAttempt(user: any): Promise<boolean> {
  const userKey = user._id.toString();
  user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
  const redisCount = await UpstashRedisService.incr(`auth:login_fail:${userKey}`, Math.ceil(PASSWORD_LOCK_MS / 1000));
  const attempts = Math.max(user.failedLoginAttempts, redisCount || 0);
  let lockedNow = false;
  if (attempts >= MAX_FAILED_PASSWORD_ATTEMPTS) {
    user.loginLockUntil = new Date(Date.now() + PASSWORD_LOCK_MS);
    await UpstashRedisService.set(`auth:login_lock:${userKey}`, 1, Math.ceil(PASSWORD_LOCK_MS / 1000));
    lockedNow = true;
  }
  await user.save();
  return lockedNow;
}

async function clearFailedPasswordAttempts(user: any): Promise<void> {
  const userKey = user._id.toString();
  user.failedLoginAttempts = 0;
  user.loginLockUntil = undefined;
  await UpstashRedisService.del(`auth:login_fail:${userKey}`, `auth:login_lock:${userKey}`);
}

function generateSecureOtp(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashOtp(code: string): string {
  return crypto.createHmac('sha256', getJwtSecret()).update(code.trim()).digest('hex');
}

function verifyOtpHash(candidateCode: string, storedHash?: string): boolean {
  if (!candidateCode || !storedHash) return false;
  const candidateHash = hashOtp(candidateCode);
  const expectedBuf = Buffer.from(storedHash, 'utf8');
  const actualBuf = Buffer.from(candidateHash, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

// 1. Send OTP (Production-grade hashed storage, throttling, anti-enumeration, real delivery)
router.post('/send-otp', async (req, res, next) => {
  try {
    const { email, phone } = req.body;
    if (!email && !phone) {
      return res.status(400).json({ success: false, message: 'Email or mobile number is required.' });
    }

    const cleanEmail = email ? String(email).trim().toLowerCase() : undefined;
    const cleanPhone = phone ? String(phone).trim() : undefined;
    const query = cleanEmail ? { email: cleanEmail } : { phone: cleanPhone };
    const user = await User.findOne(query);

    // Anti-enumeration: identical generic response if account does not exist or is Super Admin (Super Admin uses MFA on /login)
    if (!user || user.role === ROLES.SUPER_ADMIN) {
      return res.json({
        success: true,
        message: 'If an account exists for this contact, a verification code has been sent.',
      });
    }

    // Resend throttling (Upstash distributed check + MongoDB durable fallback)
    const cooldownMs = getResendCooldownMs();
    const otpCooldownKey = `auth:cooldown:otp:${UpstashRedisService.hashKeyPart(cleanEmail || cleanPhone || user._id.toString())}`;
    const redisCooldownActive = await UpstashRedisService.get<number>(otpCooldownKey);
    if (redisCooldownActive || (user.otpLastSentAt && Date.now() - user.otpLastSentAt.getTime() < cooldownMs)) {
      return res.status(429).json({
        success: false,
        message: 'Please wait before requesting another verification code.',
      });
    }

    const otpCode = generateSecureOtp();
    const otpHash = hashOtp(otpCode);
    const otpExpiresAt = new Date(Date.now() + OTP_TTL_MS);

    try {
      await NotificationDeliveryService.sendOtp({
        email: cleanEmail || user.email,
        phone: cleanPhone || user.phone,
        code: otpCode,
        purpose: 'login',
        expiresMinutes: 10,
      });
    } catch (deliveryErr: any) {
      if (deliveryErr instanceof DeliveryProviderError) {
        return res.status(deliveryErr.statusCode).json({
          success: false,
          message: 'Unable to deliver verification code right now. Please try again later.',
        });
      }
      throw deliveryErr;
    }

    user.otpCode = otpHash;
    user.otpExpiresAt = otpExpiresAt;
    user.otpAttempts = 0;
    user.otpLastSentAt = new Date();
    await user.save();
    await UpstashRedisService.set(otpCooldownKey, 1, Math.max(1, Math.ceil(cooldownMs / 1000)));

    if (process.env.NODE_ENV !== 'production') {
      console.log(`[AUTH] OTP dispatched for ${cleanEmail || cleanPhone}`);
    }

    res.json({
      success: true,
      message: 'If an account exists for this contact, a verification code has been sent.',
      // Never return OTP in production API responses
      otpCode: process.env.NODE_ENV !== 'production' ? otpCode : undefined,
    });
  } catch (err) {
    next(err);
  }
});

// 1b. Forgot Password (Generate hashed reset OTP with throttling, anti-enumeration, real delivery)
router.post('/forgot-password', async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email || !String(email).trim()) {
      return res.status(400).json({ success: false, message: 'Email address is required.' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: cleanEmail });

    // Anti-enumeration: identical generic response if account does not exist
    if (!user) {
      return res.json({
        success: true,
        message: 'If an account exists for this email, a password reset code has been sent.',
      });
    }

    // Resend throttling
    const cooldownMs = getResendCooldownMs();
    if (user.resetLastSentAt && Date.now() - user.resetLastSentAt.getTime() < cooldownMs) {
      return res.status(429).json({
        success: false,
        message: 'Please wait before requesting another password reset code.',
      });
    }

    const otpCode = generateSecureOtp();
    const resetHash = hashOtp(otpCode);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    try {
      await NotificationDeliveryService.sendOtp({
        email: cleanEmail,
        code: otpCode,
        purpose: 'password_reset',
        expiresMinutes: 10,
      });
    } catch (deliveryErr: any) {
      if (deliveryErr instanceof DeliveryProviderError) {
        return res.status(deliveryErr.statusCode).json({
          success: false,
          message: 'Unable to deliver password reset code right now. Please try again later.',
        });
      }
      throw deliveryErr;
    }

    user.resetTokenHash = resetHash;
    user.resetTokenExpiresAt = expiresAt;
    user.resetTokenAttempts = 0;
    user.resetLastSentAt = new Date();
    await user.save();

    if (process.env.NODE_ENV !== 'production') {
      console.log(`[AUTH] Password reset code dispatched for ${cleanEmail}`);
    }

    res.json({
      success: true,
      message: 'If an account exists for this email, a password reset code has been sent.',
      otpCode: process.env.NODE_ENV !== 'production' ? otpCode : undefined,
    });
  } catch (err) {
    next(err);
  }
});

// 1c. Reset Password using OTP code (max attempts, expiry, single-use invalidation)
router.post('/reset-password', async (req, res, next) => {
  try {
    const { email, otpCode, newPassword } = req.body;
    if (!email || !otpCode || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Email, reset code, and new password are required.',
      });
    }
    if (String(newPassword).length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.',
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: cleanEmail });
    if (!user || !user.resetTokenHash) {
      return res.status(400).json({ success: false, message: 'Invalid or expired reset code.' });
    }

    if (user.resetTokenExpiresAt && user.resetTokenExpiresAt < new Date()) {
      user.resetTokenHash = undefined;
      user.resetTokenExpiresAt = undefined;
      user.resetTokenAttempts = 0;
      await user.save();
      return res.status(400).json({ success: false, message: 'Reset code has expired. Please request a new one.' });
    }

    if ((user.resetTokenAttempts || 0) >= MAX_OTP_ATTEMPTS) {
      user.resetTokenHash = undefined;
      user.resetTokenExpiresAt = undefined;
      await user.save();
      return res.status(429).json({
        success: false,
        message: 'Too many invalid reset attempts. Please request a new reset code.',
      });
    }

    if (!verifyOtpHash(String(otpCode), user.resetTokenHash)) {
      user.resetTokenAttempts = (user.resetTokenAttempts || 0) + 1;
      if (user.resetTokenAttempts >= MAX_OTP_ATTEMPTS) {
        user.resetTokenHash = undefined;
        user.resetTokenExpiresAt = undefined;
      }
      await user.save();
      return res.status(400).json({ success: false, message: 'Invalid reset code.' });
    }

    user.passwordHash = await bcrypt.hash(String(newPassword), 10);
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.failedLoginAttempts = 0;
    user.loginLockUntil = undefined;
    // Invalidate reset token immediately after use
    user.resetTokenHash = undefined;
    user.resetTokenExpiresAt = undefined;
    user.resetTokenAttempts = 0;
    user.otpCode = undefined;
    user.otpExpiresAt = undefined;
    user.otpAttempts = 0;
    await user.save();

    res.json({
      success: true,
      message: 'Password reset successfully. You can now sign in with your new password.',
    });
  } catch (err) {
    next(err);
  }
});

// 2. Register Candidate
router.post('/register', async (req, res, next) => {
  try {
    const { email, password, fullName, phone, role = ROLES.CANDIDATE } = req.body;

    if (!email || typeof email !== 'string' || !fullName || typeof fullName !== 'string') {
      return res.status(400).json({ success: false, message: 'Email and full name are required.' });
    }

    if (!phone || typeof phone !== 'string' || phone.replace(/\D/g, '').length < 10) {
      return res.status(400).json({
        success: false,
        message: 'A valid contact number (at least 10 digits) is required.',
      });
    }

    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({ success: false, message: 'A user with this email already exists.' });
    }

    let passwordHash = undefined;
    if (password) {
      passwordHash = await bcrypt.hash(password, 8);
    }

    const otpCode = generateSecureOtp();
    const otpHash = hashOtp(otpCode);
    const otpExpiresAt = new Date(Date.now() + OTP_TTL_MS);

    try {
      await NotificationDeliveryService.sendOtp({
        email: email.toLowerCase(),
        phone,
        code: otpCode,
        purpose: 'login',
        expiresMinutes: 10,
      });
    } catch (deliveryErr: any) {
      if (deliveryErr instanceof DeliveryProviderError) {
        return res.status(deliveryErr.statusCode).json({
          success: false,
          message: 'Unable to deliver verification code right now. Please try again later.',
        });
      }
      throw deliveryErr;
    }

    // Public registration strictly registers candidates only and requires OTP verification before login.
    // Agencies must register via /api/agency/register. Super Admin accounts cannot be created publicly.
    const user = await User.create({
      email: email.toLowerCase(),
      fullName,
      phone,
      passwordHash,
      role: ROLES.CANDIDATE,
      isVerified: false,
      otpCode: otpHash,
      otpExpiresAt,
      otpAttempts: 0,
      otpLastSentAt: new Date(),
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

    res.status(201).json({
      success: true,
      requiresOtpVerification: true,
      message: 'Account created. Please enter the verification code sent to your email to activate and sign in.',
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        candidateId,
        isVerified: false,
      },
      otpCode: process.env.NODE_ENV !== 'production' ? otpCode : undefined,
    });
  } catch (err) {
    next(err);
  }
});

// 3. Login
router.post('/login', async (req, res, next) => {
  try {
    const { email, password, otpCode, mfaCode } = req.body;

    if (!email || typeof email !== 'string') {
      return res.status(400).json({ success: false, message: 'Email is required.' });
    }

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });
    }

    if (user.status === 'suspended') {
      return res.status(403).json({ success: false, message: 'This account has been suspended. Please contact support.' });
    }

    const lockRemainingSec = await isAccountLoginLocked(user);
    if (lockRemainingSec !== null) {
      res.setHeader('Retry-After', String(lockRemainingSec));
      return res.status(429).json({
        success: false,
        message: 'Too many failed login attempts. Please try again later.',
        retryAfterSeconds: lockRemainingSec,
      });
    }

    // Super Admin requires password + MFA step-up in production (or when SUPER_ADMIN_MFA_REQUIRED=true)
    const requireAdminMfa =
      user.role === ROLES.SUPER_ADMIN &&
      (process.env.NODE_ENV === 'production' || process.env.SUPER_ADMIN_MFA_REQUIRED === 'true');

    if (requireAdminMfa) {
      if (!password || !user.passwordHash) {
        return res.status(400).json({ success: false, message: 'Password is required for Super Admin sign-in.' });
      }
      const passwordMatches = await bcrypt.compare(password, user.passwordHash);
      if (!passwordMatches) {
        const lockedNow = await recordFailedPasswordAttempt(user);
        if (lockedNow) {
          res.setHeader('Retry-After', String(Math.ceil(PASSWORD_LOCK_MS / 1000)));
          return res.status(429).json({
            success: false,
            message: 'Too many failed login attempts. Please try again later.',
          });
        }
        return res.status(401).json({ success: false, message: 'Invalid credentials.' });
      }

      const providedMfa = mfaCode || otpCode;
      if (!providedMfa) {
        const cooldownMs = getResendCooldownMs();
        const mfaCooldownKey = `auth:cooldown:mfa:${user._id.toString()}`;
        const redisMfaCooldown = await UpstashRedisService.get<number>(mfaCooldownKey);
        if (redisMfaCooldown || (user.otpLastSentAt && Date.now() - user.otpLastSentAt.getTime() < cooldownMs)) {
          return res.status(429).json({
            success: false,
            message: 'Please wait before requesting another MFA verification code.',
          });
        }

        const generatedMfa = generateSecureOtp();
        try {
          await NotificationDeliveryService.sendOtp({
            email: user.email,
            code: generatedMfa,
            purpose: 'login',
            expiresMinutes: 5,
          });
        } catch (deliveryErr: any) {
          if (deliveryErr instanceof DeliveryProviderError) {
            return res.status(deliveryErr.statusCode).json({
              success: false,
              message: 'Unable to deliver Super Admin MFA code right now. Please try again later.',
            });
          }
          throw deliveryErr;
        }

        user.otpCode = hashOtp(generatedMfa);
        user.otpExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
        user.otpAttempts = 0;
        user.otpLastSentAt = new Date();
        await user.save();
        await UpstashRedisService.set(mfaCooldownKey, 1, Math.max(1, Math.ceil(cooldownMs / 1000)));

        return res.status(200).json({
          success: false,
          mfaRequired: true,
          message: 'MFA verification code sent to your administrative email.',
        });
      }

      const userKey = user._id.toString();
      if (inFlightMfaUsers.has(userKey)) {
        return res.status(401).json({ success: false, message: 'Invalid or expired MFA code.' });
      }
      inFlightMfaUsers.add(userKey);
      try {
        if (!user.otpCode || !user.otpExpiresAt || user.otpExpiresAt < new Date()) {
          user.otpCode = undefined;
          user.otpExpiresAt = undefined;
          user.otpAttempts = 0;
          await user.save();
          return res.status(401).json({ success: false, message: 'Invalid or expired MFA code.' });
        }
        if ((user.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
          user.otpCode = undefined;
          user.otpExpiresAt = undefined;
          await user.save();
          return res.status(429).json({ success: false, message: 'Too many invalid MFA attempts. Please sign in again.' });
        }
        if (!verifyOtpHash(String(providedMfa), user.otpCode)) {
          user.otpAttempts = (user.otpAttempts || 0) + 1;
          if (user.otpAttempts >= MAX_OTP_ATTEMPTS) {
            user.otpCode = undefined;
            user.otpExpiresAt = undefined;
          }
          await user.save();
          return res.status(401).json({ success: false, message: 'Invalid or expired MFA code.' });
        }

        // Atomic single-use consumption
        if (mongoose.connection.readyState === 1) {
          const consumed = await User.findOneAndUpdate(
            {
              _id: user._id,
              role: ROLES.SUPER_ADMIN,
              otpCode: hashOtp(String(providedMfa)),
              otpExpiresAt: { $gt: new Date() },
            },
            {
              $unset: { otpCode: 1, otpExpiresAt: 1 },
              $set: { otpAttempts: 0, lastLoginAt: new Date() },
            },
            { new: true }
          );
          if (!consumed) {
            return res.status(401).json({ success: false, message: 'Invalid or expired MFA code.' });
          }
        } else {
          user.otpCode = undefined;
          user.otpExpiresAt = undefined;
          user.otpAttempts = 0;
          await user.save();
        }
      } finally {
        inFlightMfaUsers.delete(userKey);
      }
    } else if (password && user.passwordHash) {
      const matches = await bcrypt.compare(password, user.passwordHash);
      if (!matches) {
        const lockedNow = await recordFailedPasswordAttempt(user);
        if (lockedNow) {
          res.setHeader('Retry-After', String(Math.ceil(PASSWORD_LOCK_MS / 1000)));
          return res.status(429).json({
            success: false,
            message: 'Too many failed login attempts. Please try again later.',
          });
        }
        return res.status(401).json({ success: false, message: 'Invalid credentials.' });
      }
      await clearFailedPasswordAttempts(user);
      if (user.isVerified === false && user.role === ROLES.CANDIDATE) {
        return res.status(403).json({
          success: false,
          code: 'OTP_VERIFICATION_REQUIRED',
          requiresOtpVerification: true,
          message: 'Please verify your email with the OTP code before signing in.',
        });
      }
    } else if (otpCode && user.role !== ROLES.SUPER_ADMIN) {
      if (!user.otpCode || !user.otpExpiresAt || user.otpExpiresAt < new Date()) {
        user.otpCode = undefined;
        user.otpExpiresAt = undefined;
        user.otpAttempts = 0;
        await user.save();
        return res.status(401).json({ success: false, message: 'Invalid or expired OTP code.' });
      }
      if ((user.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        user.otpCode = undefined;
        user.otpExpiresAt = undefined;
        await user.save();
        return res.status(429).json({
          success: false,
          message: 'Too many invalid OTP attempts. Please request a new code.',
        });
      }
      if (!verifyOtpHash(String(otpCode), user.otpCode)) {
        user.otpAttempts = (user.otpAttempts || 0) + 1;
        if (user.otpAttempts >= MAX_OTP_ATTEMPTS) {
          user.otpCode = undefined;
          user.otpExpiresAt = undefined;
        }
        await user.save();
        return res.status(401).json({ success: false, message: 'Invalid or expired OTP code.' });
      }
      user.otpCode = undefined;
      user.otpExpiresAt = undefined;
      user.otpAttempts = 0;
      user.isVerified = true;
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
      tokenVersion: user.tokenVersion ?? 0,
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
    const user = await User.findById(req.user?.userId).select('-passwordHash -otpCode -resetTokenHash');
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    let extra: any = {};
    if (user.role === ROLES.CANDIDATE) {
      extra.candidate = await Candidate.findOne({ userId: user._id });
    } else if (user.agencyId) {
      extra.agency = await Agency.findById(user.agencyId).select(
        req.organization?.permissions.includes('finance') ? '' : 'name city verificationStatus'
      );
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

// 5. Logout current session (revokes token jti)
router.post('/logout', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    await revokeSingleToken(req.user?.jti, req.user?.exp, req.user?.userId);
    res.json({ success: true, message: 'Signed out successfully.' });
  } catch (err) {
    next(err);
  }
});

// 6. Logout all sessions (increments user tokenVersion + revokes current jti)
router.post('/logout-all', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.user?.userId) {
      await revokeUserTokens(req.user.userId);
    }
    await revokeSingleToken(req.user?.jti, req.user?.exp, req.user?.userId);
    res.json({ success: true, message: 'All active sessions have been signed out.' });
  } catch (err) {
    next(err);
  }
});

export default router;
