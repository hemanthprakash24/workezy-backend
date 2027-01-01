import mongoose from 'mongoose';
import { Candidate } from '../models/Candidate.js';
import { JobApplication } from '../models/JobApplication.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { hasAgencySharingConsent, hasApplicationSharingConsent } from './candidateSharingConsent.js';
import { AvailabilityConfirmation, NotificationOutbox } from '../models/CandidatePassport.js';

export const CONFIRMATION_PROMPT_MESSAGE =
  'Your profile has been shortlisted for a relevant job opportunity. Are you actively looking for a job?';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Triggers an atomic candidate-global availability confirmation ONLY on a genuine
 * shortlist action. Never triggers on automatic matching, search, profile view,
 * CV unlock, or private agency candidates without explicit authorization.
 */
export async function triggerShortlistConfirmation(params: {
  candidateId: string;
  agencyId: string;
  requirementId: string;
  sourceType?: 'talent_search' | 'job_application' | 'private_cv';
  authorizedPrivateContact?: boolean;
}) {
  const { candidateId, sourceType = 'talent_search', authorizedPrivateContact = false } = params;

  if (sourceType === 'private_cv' && !authorizedPrivateContact) {
    return { triggered: false, reason: 'private_candidate_not_contacted' as const };
  }

  if (!mongoose.isValidObjectId(candidateId)) {
    return { triggered: false, reason: 'invalid_candidate' as const };
  }

  const cand = await Candidate.findById(candidateId).select('consent preferences').lean<any>();
  if (!cand) return { triggered: false, reason: 'candidate_not_found' as const };

  if (sourceType === 'job_application') {
    if (!mongoose.isValidObjectId(params.requirementId) || !mongoose.isValidObjectId(params.agencyId) ||
        !await JobRequirement.exists({ _id: params.requirementId, agencyId: params.agencyId })) {
      return { triggered: false, reason: 'privacy_restricted' as const };
    }
    const application = await JobApplication.findOne({ requirementId: params.requirementId, candidateId,
      source: { $in: ['candidate_manual', 'job_assist_auto'] } }).select('applicationConsentScope').lean<any>();
    if (!hasApplicationSharingConsent(cand, application?.applicationConsentScope)) {
      return { triggered: false, reason: 'privacy_restricted' as const };
    }
  } else if (!hasAgencySharingConsent(cand)) {
    return { triggered: false, reason: 'privacy_restricted' as const };
  }

  const now = new Date();
  const validUntil = new Date(now.getTime() + SEVEN_DAYS_MS);
  const windowBucket = Math.floor(now.getTime() / SEVEN_DAYS_MS);
  const outboxKey = `shortlist_confirm:${candidateId}:${windowBucket}`;

  // Atomic check-and-set: only one shortlist across ALL agencies wins the 7-day confirmation slot.
  const updated = await AvailabilityConfirmation.findOneAndUpdate(
    {
      candidateId,
      $or: [{ validUntil: { $lte: now } }, { validUntil: { $exists: false } }, { validUntil: null }],
    },
    {
      $set: {
        status: 'pending',
        lastPromptedAt: now,
        validUntil,
        lastPromptMessage: CONFIRMATION_PROMPT_MESSAGE,
        lastOutboxKey: outboxKey,
      },
      $setOnInsert: { candidateId },
    },
    { upsert: true, returnDocument: 'after' }
  ).catch((err: any) => {
    if (err?.code === 11000) return null; // Concurrent shortlist won the atomic upsert
    throw err;
  });

  if (!updated || updated.lastOutboxKey !== outboxKey) {
    return { triggered: false, reason: 'active_confirmation_window_exists' as const };
  }

  try {
    await NotificationOutbox.create({
      eventKey: outboxKey,
      candidateId,
      channel: 'in_app',
      message: CONFIRMATION_PROMPT_MESSAGE,
      status: 'delivered',
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      return { triggered: false, reason: 'duplicate_outbox_suppressed' as const };
    }
    throw err;
  }

  return {
    triggered: true,
    message: CONFIRMATION_PROMPT_MESSAGE,
    validUntil,
  };
}

export async function respondToAvailabilityConfirmation(
  candidateId: string,
  response: 'active_looking' | 'not_looking'
) {
  const now = new Date();
  const validUntil = new Date(now.getTime() + SEVEN_DAYS_MS);

  const record = await AvailabilityConfirmation.findOneAndUpdate(
    { candidateId },
    {
      $set: {
        status: response,
        confirmedAt: now,
        validUntil,
      },
      $setOnInsert: { candidateId },
    },
    { upsert: true, returnDocument: 'after' }
  );

  await Candidate.findByIdAndUpdate(candidateId, {
    $set: {
      'preferences.availabilityStatus': response === 'active_looking' ? 'active' : 'unavailable',
      'preferences.intentUpdatedAt': now,
      'preferences.intentFieldTimestamps.availabilityStatus': now,
      lastActiveAt: now,
    },
  });

  return {
    status: record.status,
    confirmedAt: record.confirmedAt,
    validUntil: record.validUntil,
    isValid: true,
  };
}

export async function getAvailabilityConfirmationStatus(candidateId: string) {
  const record = await AvailabilityConfirmation.findOne({ candidateId }).lean<any>();
  if (!record) {
    return {
      status: 'unknown' as const,
      confirmedAt: null,
      validUntil: null,
      isValid: false,
      isExpired: false,
    };
  }
  const now = Date.now();
  const validUntilMs = record.validUntil ? new Date(record.validUntil).getTime() : 0;
  const isValid = validUntilMs > now;
  return {
    status: record.status,
    confirmedAt: record.confirmedAt || null,
    validUntil: record.validUntil || null,
    isValid,
    isExpired: Boolean(record.validUntil && !isValid),
    lastPromptMessage: record.lastPromptMessage || null,
  };
}
