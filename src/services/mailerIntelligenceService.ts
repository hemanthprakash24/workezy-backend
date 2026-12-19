import crypto from 'crypto';
import mongoose from 'mongoose';
import { getJwtSecret } from '../config/secrets.js';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { InboundMessage, InboundAttachment, SourceRecord } from '../models/SourcingAndFeasibility.js';
import { ScreeningCreditService } from './screeningCreditService.js';
import { computeSha256 } from './extractionCacheService.js';
import { validateFileContent } from '../utils/fileValidation.js';
import { ResumeParserService } from './resumeParser.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ATTACHMENTS_PER_MAIL = Number(process.env.MAILER_MAX_ATTACHMENTS ?? 10);
const MAX_ATTACHMENT_BYTES = Number(process.env.MAILER_MAX_ATTACHMENT_BYTES ?? 5 * 1024 * 1024);

export const isMailerIngressEnabled = () => process.env.MAILER_INGRESS_ENABLED === 'true';

export function signForwardingToken(agencyId: string, requirementId: string): string {
  const sig = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${agencyId}:${requirementId}`)
    .digest('hex')
    .slice(0, 16);
  return `req-${requirementId}-${sig}`;
}

export function generateForwardingReference(agencyId: string, requirementId: string) {
  const token = signForwardingToken(agencyId, requirementId);
  const domain = process.env.MAILER_FORWARDING_DOMAIN || 'inbound.workezzy.co.in';
  return {
    token,
    forwardingAddress: `${token}@${domain}`,
    retentionDays: 7,
    ingressEnabled: isMailerIngressEnabled(),
  };
}

export async function ingestForwardedEmail(params: {
  providerDeliveryId: string;
  senderEmail: string;
  forwardingToken: string;
  subject?: string;
  attachments: Array<{ fileName: string; mimeType: string; buffer: Buffer }>;
  allowIsolatedTest?: boolean;
}) {
  if (!isMailerIngressEnabled() && !params.allowIsolatedTest) {
    throw Object.assign(new Error('Live mailer ingress is disabled pending transport verification.'), {
      statusCode: 503,
      code: 'MAILER_INGRESS_DISABLED',
    });
  }

  const now = new Date();
  const quarantineUntil = new Date(now.getTime() + SEVEN_DAYS_MS);
  const sender = String(params.senderEmail || '').toLowerCase().trim();
  const tokenParts = String(params.forwardingToken || '').split('-');
  const reqId = tokenParts.length >= 3 ? tokenParts[1] : '';
  const msgDigest = computeSha256(
    Buffer.from(`${sender}|${params.forwardingToken}|${params.subject || ''}|${params.attachments.length}`)
  );

  // Duplicate delivery check
  const existingDelivery = await InboundMessage.findOne({ providerDeliveryId: params.providerDeliveryId }).lean();
  if (existingDelivery) {
    return { status: 'duplicate', messageId: String(existingDelivery._id), results: [] };
  }

  if (!mongoose.isValidObjectId(reqId)) {
    const quarantined = await InboundMessage.create({
      senderEmail: sender || 'unknown',
      providerDeliveryId: params.providerDeliveryId,
      messageDigest: msgDigest,
      forwardingRef: params.forwardingToken,
      status: 'quarantined',
      quarantineReason: 'INVALID_REQUIREMENT_REFERENCE',
      quarantineUntil,
      attachmentCount: params.attachments.length,
    });
    return { status: 'quarantined', reason: 'INVALID_REQUIREMENT_REFERENCE', messageId: String(quarantined._id), results: [] };
  }

  const requirement = await JobRequirement.findById(reqId).lean<any>();
  if (!requirement) {
    const quarantined = await InboundMessage.create({
      senderEmail: sender || 'unknown',
      providerDeliveryId: params.providerDeliveryId,
      messageDigest: msgDigest,
      forwardingRef: params.forwardingToken,
      status: 'quarantined',
      quarantineReason: 'REQUIREMENT_NOT_FOUND',
      quarantineUntil,
      attachmentCount: params.attachments.length,
    });
    return { status: 'quarantined', reason: 'REQUIREMENT_NOT_FOUND', messageId: String(quarantined._id), results: [] };
  }

  const agencyId = String(requirement.agencyId);
  const expectedToken = signForwardingToken(agencyId, reqId);
  if (params.forwardingToken !== expectedToken) {
    const quarantined = await InboundMessage.create({
      agencyId,
      requirementId: reqId,
      senderEmail: sender || 'unknown',
      providerDeliveryId: params.providerDeliveryId,
      messageDigest: msgDigest,
      forwardingRef: params.forwardingToken,
      status: 'quarantined',
      quarantineReason: 'SPOOFED_OR_INVALID_TOKEN',
      quarantineUntil,
      attachmentCount: params.attachments.length,
    });
    return { status: 'quarantined', reason: 'SPOOFED_OR_INVALID_TOKEN', messageId: String(quarantined._id), results: [] };
  }

  // Verify sender belongs to organization
  const [agency, authorizedUser] = await Promise.all([
    Agency.findById(agencyId).select('officialEmail').lean<any>(),
    User.findOne({ email: sender, agencyId, status: 'active' }).select('_id').lean<any>(),
  ]);
  const senderAllowed = Boolean(authorizedUser) || String(agency?.officialEmail || '').toLowerCase().trim() === sender;
  if (!senderAllowed) {
    const quarantined = await InboundMessage.create({
      agencyId,
      requirementId: reqId,
      senderEmail: sender || 'unknown',
      providerDeliveryId: params.providerDeliveryId,
      messageDigest: msgDigest,
      forwardingRef: params.forwardingToken,
      status: 'quarantined',
      quarantineReason: 'UNAUTHORIZED_SENDER',
      quarantineUntil,
      attachmentCount: params.attachments.length,
    });
    return { status: 'quarantined', reason: 'UNAUTHORIZED_SENDER', messageId: String(quarantined._id), results: [] };
  }

  if (!params.attachments || params.attachments.length === 0) {
    const rejected = await InboundMessage.create({
      agencyId,
      requirementId: reqId,
      senderEmail: sender,
      providerDeliveryId: params.providerDeliveryId,
      messageDigest: msgDigest,
      forwardingRef: params.forwardingToken,
      status: 'rejected',
      quarantineReason: 'MISSING_ATTACHMENTS',
      quarantineUntil,
      attachmentCount: 0,
    });
    return { status: 'rejected', reason: 'MISSING_ATTACHMENTS', messageId: String(rejected._id), results: [] };
  }

  const msg = await InboundMessage.create({
    agencyId,
    requirementId: reqId,
    senderEmail: sender,
    providerDeliveryId: params.providerDeliveryId,
    messageDigest: msgDigest,
    forwardingRef: params.forwardingToken,
    status: 'accepted',
    quarantineUntil,
    attachmentCount: params.attachments.length,
  });

  const results: Array<{ fileName: string; status: string; candidateId?: string; creditConsumed: boolean }> = [];
  let pausedForCredits = false;

  for (const att of params.attachments.slice(0, MAX_ATTACHMENTS_PER_MAIL)) {
    const attDigest = computeSha256(att.buffer);
    if (att.buffer.length > MAX_ATTACHMENT_BYTES) {
      await InboundAttachment.create({
        messageId: msg._id,
        attachmentDigest: attDigest,
        fileName: att.fileName,
        mimeType: att.mimeType,
        fileSizeBytes: att.buffer.length,
        status: 'unsafe_rejected',
        errorMessage: 'Attachment exceeds maximum allowed size.',
      }).catch(() => {});
      results.push({ fileName: att.fileName, status: 'unsafe_rejected', creditConsumed: false });
      continue;
    }

    const validation = await validateFileContent(att.buffer, att.fileName, att.mimeType);
    if (!validation.isValid) {
      await InboundAttachment.create({
        messageId: msg._id,
        attachmentDigest: attDigest,
        fileName: att.fileName,
        mimeType: att.mimeType,
        fileSizeBytes: att.buffer.length,
        status: 'unsafe_rejected',
        errorMessage: validation.error || 'Unsafe or unsupported attachment.',
      }).catch(() => {});
      results.push({ fileName: att.fileName, status: 'unsafe_rejected', creditConsumed: false });
      continue;
    }

    // Reuse existing verified private extraction within the same organization (0 credits)
    const existingPrivate = await PrivateAgencyCandidate.findOne({ agencyId, sourceFileHash: attDigest }).lean<any>();
    if (existingPrivate && existingPrivate.extractionStatus !== 'failed') {
      await InboundAttachment.create({
        messageId: msg._id,
        attachmentDigest: attDigest,
        fileName: att.fileName,
        mimeType: att.mimeType,
        fileSizeBytes: att.buffer.length,
        status: 'duplicate',
        privateCandidateId: existingPrivate._id,
      }).catch(() => {});
      results.push({
        fileName: att.fileName,
        status: 'duplicate',
        candidateId: String(existingPrivate._id),
        creditConsumed: false,
      });
      continue;
    }

    const idempotencyKey = `mailer:${agencyId}:${reqId}:${attDigest}`;
    try {
      await ScreeningCreditService.reserveCredit(agencyId, idempotencyKey, 'inbound_email', attDigest, {
        requirementId: reqId,
        requirementVersion: requirement.intelligenceVersion ?? 1,
      });
    } catch {
      pausedForCredits = true;
      results.push({ fileName: att.fileName, status: 'insufficient_credits', creditConsumed: false });
      continue;
    }

    try {
      const rawText = await ResumeParserService.extractRawText(att.buffer, att.mimeType, att.fileName);
      const parsed = await ResumeParserService.parseResumeIntelligence(rawText, {
        tenantScope: `agency:${agencyId}`,
        fileHash: attDigest,
      });

      const saved = await PrivateAgencyCandidate.create({
        agencyId,
        uploadedByUserId: authorizedUser?._id || new mongoose.Types.ObjectId(),
        fullName: parsed.fullName || att.fileName.replace(/\.[^.]+$/, ''),
        email: parsed.email,
        phone: parsed.phone,
        currentTitle: parsed.currentTitle,
        totalExperienceYears: Number(parsed.totalExperienceYears ?? 0),
        currentCity: parsed.currentCity,
        summary: parsed.summary,
        skills: (parsed.skills || []).map((s: any) => ({
          skillName: String(s.skillName || '').trim(),
          category: s.category || 'general',
          evidenceStrength: s.evidenceStrength || 'partial',
          yearsExperience: s.yearsExperience,
        })).filter((s: any) => s.skillName),
        projects: [],
        sourceFileHash: attDigest,
        originalFileName: att.fileName,
        mimeType: att.mimeType,
        internalStoragePath: `mailer-quarantine/${agencyId}/${attDigest}`,
        storageType: 'local',
        fileSizeBytes: att.buffer.length,
        extractionStatus: (parsed as any)?.extractionStatus || 'verified',
      });

      await ScreeningCreditService.consumeReservation(idempotencyKey, String(saved._id));
      await SourceRecord.create({
        agencyId,
        requirementId: reqId,
        sourceType: 'mailer_attachment',
        subjectId: String(saved._id),
        sourceFileHash: attDigest,
        isPublicPoolEligible: false,
        consentStatus: 'agency_private',
        provenance: { messageId: String(msg._id), senderEmail: sender },
      });
      await InboundAttachment.create({
        messageId: msg._id,
        attachmentDigest: attDigest,
        fileName: att.fileName,
        mimeType: att.mimeType,
        fileSizeBytes: att.buffer.length,
        status: 'extracted',
        privateCandidateId: saved._id,
      }).catch(() => {});

      results.push({
        fileName: att.fileName,
        status: 'extracted',
        candidateId: String(saved._id),
        creditConsumed: true,
      });
    } catch {
      await ScreeningCreditService.releaseReservation(idempotencyKey);
      results.push({ fileName: att.fileName, status: 'failed', creditConsumed: false });
    }
  }

  msg.status = pausedForCredits ? 'paused_insufficient_credits' : 'processed';
  await msg.save();

  return { status: msg.status, messageId: String(msg._id), results };
}
