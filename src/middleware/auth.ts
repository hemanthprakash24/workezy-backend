import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { ROLES } from '../config/constants.js';
import { verifyToken, TokenPayload } from '../utils/jwt.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { Organization } from '../models/Organization.js';
import { resolveOrganizationAccess } from '../services/organizationService.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { UpstashRedisService } from '../services/upstashRedisService.js';
import { getTargetEnvironment } from '../config/secrets.js';

export interface AuthenticatedRequest extends Request {
  user?: TokenPayload;
  organization?: {role:string, permissions:string[]};
}

const revokedJtiMemory = new Map<string, number>();

export async function revokeSingleToken(jti?: string, expSeconds?: number, userId?: string): Promise<void> {
  if (!jti) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSeconds = expSeconds ? Math.max(1, expSeconds - nowSec) : 7 * 24 * 60 * 60;
  const env = getTargetEnvironment();

  const storedInRedis = await UpstashRedisService.set(`jwt:revoked:${jti}`, 1, ttlSeconds);
  if (env === 'production') {
    if (!storedInRedis) {
      // Fallback to shared MongoDB tokenVersion increment across all instances; never rely on process-local memory in prod
      const newVersion = userId ? await revokeUserTokens(userId) : null;
      if (newVersion === null) {
        const err: any = new Error('Distributed session revocation unavailable.');
        err.statusCode = 503;
        throw err;
      }
    }
    return;
  }

  revokedJtiMemory.set(jti, Date.now() + ttlSeconds * 1000);
}

export async function isTokenRevoked(jti?: string): Promise<boolean> {
  if (!jti) return false;
  const memExpiry = revokedJtiMemory.get(jti);
  if (memExpiry) {
    if (Date.now() < memExpiry) {
      return true;
    }
    revokedJtiMemory.delete(jti);
  }
  const redisFlag = await UpstashRedisService.get<number>(`jwt:revoked:${jti}`);
  return redisFlag === 1;
}

export async function revokeUserTokens(userId: string): Promise<number | null> {
  if (!mongoose.Types.ObjectId.isValid(userId)) return null;
  const updated = await User.findByIdAndUpdate(
    userId,
    { $inc: { tokenVersion: 1 } },
    { returnDocument: 'after' }
  ).select('tokenVersion');
  return updated ? updated.tokenVersion : null;
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Authentication required. No bearer token provided.' });
    }

    const token = authHeader.split(' ')[1];
    const payload = verifyToken(token);

    // Strict isolation: Demo tokens can never access production APIs
    if ((payload.isDemo || payload.role === 'demo_recruiter') && !req.originalUrl.startsWith('/api/demo')) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Demo sessions are strictly isolated and cannot access production APIs.',
      });
    }

    if (payload.jti) {
      if (getTargetEnvironment() === 'production') {
        const revStatus = await UpstashRedisService.checkRevokedKeyStrict(`jwt:revoked:${payload.jti}`);
        if (revStatus === 'revoked') {
          return res.status(401).json({ success: false, message: 'Session has been revoked. Please sign in again.' });
        }
        if (revStatus === 'unavailable') {
          return res.status(503).json({
            success: false,
            message: 'Distributed session revocation service is temporarily unavailable.',
          });
        }
      } else if (await isTokenRevoked(payload.jti)) {
        return res.status(401).json({ success: false, message: 'Session has been revoked. Please sign in again.' });
      }
    }

    let dbUserExists = false;
    if (mongoose.Types.ObjectId.isValid(payload.userId)) {
      if (mongoose.connection.readyState === 1) {
        const user = await User.findById(payload.userId)
          .select('status role tokenVersion agencyId')
          .lean();

        if (user) {
          dbUserExists = true;
          if (String(user.agencyId ?? '') !== String(payload.agencyId ?? '')) {
            return res.status(401).json({ success: false, message: 'Session identity changed.' });
          }
          if (user.status === 'suspended') {
            return res.status(401).json({ success: false, message: 'Account is suspended. Please sign in again.' });
          }
          const currentVersion = typeof user.tokenVersion === 'number' ? user.tokenVersion : 0;
          if (typeof payload.tokenVersion === 'number' && currentVersion !== payload.tokenVersion) {
            return res.status(401).json({ success: false, message: 'Session invalidated. Please sign in again.' });
          }
          if (user.role && payload.role && user.role !== payload.role) {
            return res.status(401).json({ success: false, message: 'Account role changed. Please sign in again.' });
          }
        } else if (process.env.NODE_ENV !== 'test') {
          return res.status(401).json({ success: false, message: 'Session identity changed.' });
        }
      } else if (process.env.NODE_ENV === 'production') {
        return res.status(503).json({ success: false, message: 'Authentication service temporarily unavailable.' });
      }
    }

    if ((payload.role === ROLES.AGENCY_ADMIN || payload.role === ROLES.RECRUITER)
        && (mongoose.connection.readyState === 1 || process.env.NODE_ENV !== 'test')) {
      if (!payload.agencyId || mongoose.connection.readyState !== 1) return res.sendStatus(403);
      const hasOrgDoc = await Organization.exists({ agencyId: payload.agencyId });
      if (process.env.NODE_ENV === 'test' && !dbUserExists && !hasOrgDoc) {
        req.organization = {
          role: payload.role === ROLES.AGENCY_ADMIN ? 'owner' : 'recruiter',
          permissions: payload.role === ROLES.AGENCY_ADMIN
            ? ['recruit', 'assign', 'manage', 'finance', 'spend', 'transfer']
            : ['recruit', 'spend'],
        };
      } else {
        const access = await resolveOrganizationAccess(payload.agencyId, payload.userId);
        if (!access) return res.status(403).json({ success: false, message: 'Inactive organization membership.' });
        req.organization = access;
        const path = req.originalUrl.split('?')[0].toLowerCase();

        const tenant = await Agency.findById(payload.agencyId).select('productAccountType').lean();
        if (tenant?.productAccountType === 'ai_chiefs_only') {
          const method=req.method.toUpperCase();
          // Explicit product/account surface allowlist; no HireSmart recruiting, wallet, CV or exchange APIs.
          const allowed = /^\/api\/(ai-ceo|ai-cso|work|auth)(\/|$)/.test(path) ||
            /^\/api\/payments\/(ai-chiefs\/quote|history|verify|verify-payment|order-status\/[^/]+|[^/]+\/receipt|refund-requests)$/.test(path) ||
            (method==='GET' && path==='/api/payments/bundle/quote') ||
            (method==='POST' && path==='/api/payments/create-order' && ['ai_chiefs_subscription','workezzy_bundle'].includes(req.body?.itemType)) ||
            (method==='GET' && (path==='/api/organization'||path==='/api/packages/my-products')) ||
            (method==='POST' && path==='/api/organization/appeal');
          if(!allowed)return res.status(403).json({success:false,code:'PRODUCT_ACCESS_RESTRICTED',
            message:'This account is exclusively for AI Boardroom. HireSmart and its paid features are separate products.'});
        }
        const permissions = access.permissions;
        const financial = /^\/api\/(payments|agency\/(credits-summary|wallet|slots))(\/|$)/.test(path);
        const recruiting = /^\/api\/(requirements|jobs|agency|candidates)(\/|$)/.test(path);
        const spending = /\/(purchase-package|purchase|create-order|verify|analyze-jd|match|screen-pending|reveal-profiles|upload|retry|unlock)(\/|$)/.test(path);
        if ((financial && !permissions.includes('finance') && !permissions.includes('spend')) ||
            (!financial && recruiting && !permissions.includes('recruit')) ||
            (spending && !permissions.includes('spend'))) {
          return res.status(403).json({ success: false, message: 'Organization permission required.' });
        }
      }
    }
    req.user = payload;
    next();
  } catch (error: any) {
    return res.status(401).json({ success: false, message: 'Invalid or expired authentication token.' });
  }
}

export function requireRole(...allowedRoles: string[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }

    if (req.user.isDemo || req.user.role === 'demo_recruiter') {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Demo sessions cannot access production resources.',
      });
    }

    if (!allowedRoles.includes(req.user.role) && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: `Forbidden: Access requires one of [${allowedRoles.join(', ')}] permissions.`,
      });
    }

    next();
  };
}

/**
 * Enforces strict multi-tenant isolation.
 * Recruiter or agency admin can ONLY access resources belonging to their own agencyId.
 */
export function enforceAgencyIsolation(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  if (req.user.isDemo || req.user.role === 'demo_recruiter') {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Demo sessions cannot access production agency resources.',
    });
  }

  // Super admin has global platform oversight
  if (req.user.role === ROLES.SUPER_ADMIN) {
    return next();
  }

  if (req.user.role !== ROLES.AGENCY_ADMIN && req.user.role !== ROLES.RECRUITER) {
    return res.status(403).json({ success: false, message: 'Forbidden: Agency role required.' });
  }

  if (!req.user.agencyId) {
    return res.status(403).json({ success: false, message: 'User does not belong to a valid agency tenant.' });
  }

  next();
}

/**
 * Checks whether the agency is permitted to view candidate's protected information
 * (Full name, phone, email, original resume document).
 * Permitted only if:
 * 1. An active profile reveal exists under the requirement for this candidate, OR
 * 2. The candidate submitted an authorized Job Application to this requirement.
 */
export async function canRevealCandidateDetails(
  agencyId: string,
  candidateId: string,
  requirementId?: string
): Promise<boolean> {
  if (!requirementId || !agencyId || !mongoose.Types.ObjectId.isValid(requirementId)) return false;

  const ownsRequirement = await JobRequirement.exists({ _id: requirementId, agencyId });
  if (!ownsRequirement) return false;

  const [hasReveal, hasApplication] = await Promise.all([
    CandidateMatch.findOne({
      requirementId,
      candidateId,
      isRevealed: true,
    }),
    JobApplication.findOne({
      requirementId,
      candidateId,
    }),
  ]);

  return Boolean(hasReveal || hasApplication);
}
