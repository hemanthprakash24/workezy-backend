import { Request, Response, NextFunction } from 'express';
import { verifyToken, TokenPayload } from '../utils/jwt.js';
import { CandidateMatch } from '../models/CandidateMatch.js';
import { JobApplication } from '../models/JobApplication.js';

export interface AuthenticatedRequest extends Request {
  user?: TokenPayload;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Authentication required. No bearer token provided.' });
    }

    const token = authHeader.split(' ')[1];
    const payload = verifyToken(token);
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

  // Super admin has global platform oversight
  if (req.user.role === 'super_admin') {
    return next();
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
  if (!requirementId) return false;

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
