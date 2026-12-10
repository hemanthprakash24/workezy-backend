import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../config/secrets.js';

export interface TokenPayload {
  userId: string;
  email: string;
  role: string;
  agencyId?: string;
  candidateId?: string;
  isDemo?: boolean;
  demoSessionId?: string;
  jti?: string;
  tokenVersion?: number;
  exp?: number;
  iat?: number;
}

export function generateToken(payload: TokenPayload): string {
  const defaultSuperAdminTtl = process.env.SUPER_ADMIN_JWT_EXPIRES_IN || '30m';
  const defaultDemoTtl = process.env.DEMO_JWT_EXPIRES_IN || '60m';
  const defaultStandardTtl = process.env.JWT_EXPIRES_IN || '7d';
  const expiresIn =
    payload.isDemo || payload.role === 'demo_recruiter'
      ? defaultDemoTtl
      : payload.role === 'super_admin'
      ? defaultSuperAdminTtl
      : defaultStandardTtl;

  const claims: TokenPayload = {
    ...payload,
    jti: payload.jti || crypto.randomUUID(),
    tokenVersion: typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0,
  };

  return jwt.sign(claims, getJwtSecret(), { expiresIn: expiresIn as any });
}

export function verifyToken(token: string): TokenPayload {
  return jwt.verify(token, getJwtSecret()) as TokenPayload;
}
