import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import mongoose, { Schema } from 'mongoose';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Organization } from '../models/Organization.js';
import { AiCeoEmployeeProfile } from '../models/AiCeo.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../config/constants.js';
import { NotificationDeliveryService } from './notificationDeliveryService.js';
import { financialTransaction } from './financialTransaction.js';

export interface IAiChiefsInvite {
  agencyId: mongoose.Types.ObjectId;
  email: string;
  fullName: string;
  roleTitle: string;
  department: string;
  teamRole: 'employee' | 'manager';
  tokenDigest: string;
  invitedBy: mongoose.Types.ObjectId;
  used: boolean;
  expiresAt: Date;
}

const aiChiefsInviteSchema = new Schema<IAiChiefsInvite>(
  {
    agencyId: { type: Schema.Types.ObjectId, ref: 'Agency', required: true, index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    fullName: { type: String, required: true, trim: true },
    roleTitle: { type: String, default: 'Team Member' },
    department: { type: String, default: 'Sales & Operations' },
    teamRole: { type: String, enum: ['employee', 'manager'], default: 'employee' },
    tokenDigest: { type: String, required: true, unique: true },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    used: { type: Boolean, default: false },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

export const AiChiefsInvite =
  mongoose.models.AiChiefsInvite ||
  mongoose.model<IAiChiefsInvite>('AiChiefsInvite', aiChiefsInviteSchema);

function digestToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const VALID_DEPARTMENTS = new Set([
  'recruitment',
  'bd_sales',
  'marketing',
  'finance_cfo',
  'tech_cto',
  'leadership',
  'operations',
]);

function normalizeDepartment(dept?: string): string {
  const v = (dept || '').trim().toLowerCase();
  if (VALID_DEPARTMENTS.has(v)) return v;
  if (v.includes('sale') || v.includes('bd')) return 'bd_sales';
  if (v.includes('market')) return 'marketing';
  if (v.includes('fin') || v.includes('cfo')) return 'finance_cfo';
  if (v.includes('tech') || v.includes('cto') || v.includes('eng')) return 'tech_cto';
  if (v.includes('lead') || v.includes('exec')) return 'leadership';
  if (v.includes('recruit') || v.includes('hr')) return 'recruitment';
  return 'operations';
}

export async function inviteAiChiefsMember(params: {
  agencyId: string;
  invitedByUserId: string;
  email: string;
  fullName: string;
  roleTitle?: string;
  department?: string;
  teamRole?: 'employee' | 'manager';
}) {
  const email = params.email.toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Object.assign(new Error('Valid work email is required.'), { statusCode: 400 });
  }
  const existingUser = await User.findOne({ email }).select('_id').lean();
  if (existingUser) {
    throw Object.assign(new Error('A user with this email already exists.'), { statusCode: 409 });
  }
  const pendingInvite = await AiChiefsInvite.findOne({
    agencyId: params.agencyId,
    email,
    used: false,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (pendingInvite) {
    throw Object.assign(new Error('An active invitation for this email already exists.'), { statusCode: 409 });
  }

  const rawToken = randomBytes(32).toString('hex');
  const invite = await AiChiefsInvite.create({
    agencyId: params.agencyId,
    email,
    fullName: params.fullName.trim(),
    roleTitle: (params.roleTitle || 'Team Member').trim(),
    department: normalizeDepartment(params.department),
    teamRole: params.teamRole === 'manager' ? 'manager' : 'employee',
    tokenDigest: digestToken(rawToken),
    invitedBy: params.invitedByUserId,
    used: false,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });

  await NotificationDeliveryService.sendEmail({
    to: email,
    subject: 'Workezzy AI Boardroom Team Invitation',
    text: `You have been invited to join your company's Workezzy AI Boardroom workspace. Use invitation token: ${rawToken}`,
  }).catch(() => undefined);

  return {
    invitationId: String(invite._id),
    email: invite.email,
    fullName: invite.fullName,
    teamRole: invite.teamRole,
    expiresAt: invite.expiresAt,
    inviteToken: process.env.NODE_ENV !== 'production' ? rawToken : undefined,
  };
}

export async function acceptAiChiefsInvite(params: {
  token: string;
  password: string;
  fullName?: string;
}) {
  if (!/^[a-f0-9]{64}$/.test(params.token)) {
    throw Object.assign(new Error('Invalid invitation token format.'), { statusCode: 400 });
  }
  if (typeof params.password !== 'string' || params.password.length < 8 || params.password.length > 128) {
    throw Object.assign(new Error('Password must be 8-128 characters.'), { statusCode: 400 });
  }

  const hash = digestToken(params.token);
  const passwordHash = await bcrypt.hash(params.password, 12);

  return financialTransaction(async () => {
    const invite = await AiChiefsInvite.findOneAndUpdate(
      { tokenDigest: hash, used: false, expiresAt: { $gt: new Date() } },
      { $set: { used: true } },
      { returnDocument: 'after' },
    );
    if (!invite) {
      throw Object.assign(new Error('Invitation is invalid or expired.'), { statusCode: 409 });
    }

    const agency = await Agency.findById(invite.agencyId).select('_id name productAccountType').lean();
    if (!agency) {
      throw Object.assign(new Error('Company workspace not found.'), { statusCode: 404 });
    }

    const existingUser = await User.findOne({ email: invite.email }).select('_id').lean();
    if (existingUser) {
      throw Object.assign(new Error('Account already registered.'), { statusCode: 409 });
    }

    const finalName = (params.fullName || invite.fullName).trim();
    const user = await User.create({
      email: invite.email,
      fullName: finalName,
      passwordHash,
      role: ROLES.RECRUITER,
      agencyId: invite.agencyId,
      isVerified: true,
      status: 'active',
    });

    const org = await Organization.findOne({ agencyId: invite.agencyId });
    if (org) {
      org.members.push({
        userId: user._id,
        role: invite.teamRole === 'manager' ? 'manager' : 'recruiter',
        active: true,
        spend: false,
      });
      await org.save();
    }

    await AiCeoEmployeeProfile.findOneAndUpdate(
      { agencyId: invite.agencyId, email: invite.email },
      {
        $set: {
          userId: user._id,
          fullName: finalName,
          roleTitle: invite.roleTitle,
          department: normalizeDepartment(invite.department),
          active: true,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );

    await AuditLog.create({
      agencyId: invite.agencyId,
      userId: user._id,
      entityType: 'AiChiefsInvite',
      action: 'ai_chiefs.invitation_accepted',
    });

    return {
      userId: String(user._id),
      email: user.email,
      fullName: user.fullName,
      agencyId: String(invite.agencyId),
      productAccountType: agency.productAccountType || 'ai_chiefs_only',
      teamRole: invite.teamRole,
    };
  });
}

export async function listAiChiefsTeam(agencyId: string) {
  const [members, pendingInvites] = await Promise.all([
    User.find({ agencyId, status: 'active' })
      .select('_id email fullName role createdAt')
      .lean(),
    AiChiefsInvite.find({ agencyId, used: false, expiresAt: { $gt: new Date() } })
      .select('_id email fullName roleTitle department teamRole expiresAt createdAt')
      .lean(),
  ]);
  return { members, pendingInvites };
}
