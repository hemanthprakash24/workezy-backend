import crypto from 'crypto';
import mongoose from 'mongoose';
import { ExtractionCache } from '../models/ExtractionCache.js';
import { AIGatewayService, type AiFeatureLane } from './ai/aiGateway.js';

export function computeSha256(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function normalizeTextForHash(text: string): string {
  return String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
}

export function buildScopedCacheKey(params: {
  tenantScope: string;
  documentType: 'resume' | 'jd';
  contentHash: string;
  promptVersion: string;
  schemaVersion: string;
}): string {
  return computeSha256(
    `${params.tenantScope}|${params.documentType}|${params.contentHash}|${params.promptVersion}|${params.schemaVersion}`
  );
}

export class ExtractionCacheService {
  static async getVerifiedCache<T = Record<string, any>>(params: {
    tenantScope: string;
    documentType: 'resume' | 'jd';
    contentHash: string;
    promptVersion: string;
    schemaVersion: string;
  }): Promise<{ payload: T; provider: string; modelName: string } | null> {
    if (mongoose.connection.readyState !== 1) return null;

    const cacheKey = buildScopedCacheKey(params);
    const doc = await ExtractionCache.findOne({
      cacheKey,
      tenantScope: params.tenantScope,
      verificationStatus: 'verified',
    });

    if (!doc) return null;

    doc.hitCount += 1;
    doc.lastHitAt = new Date();
    await doc.save().catch(() => undefined);

    const lane: AiFeatureLane = params.documentType === 'jd' ? 'agency_jd' : 'candidate_resume';
    await AIGatewayService.recordCacheHit(lane, doc.provider, doc.modelName).catch(() => undefined);

    return {
      payload: doc.extractedPayload as T,
      provider: doc.provider,
      modelName: doc.modelName,
    };
  }

  static async storeVerifiedCache(params: {
    tenantScope: string;
    documentType: 'resume' | 'jd';
    contentHash: string;
    fileHash?: string;
    promptVersion: string;
    schemaVersion: string;
    provider: string;
    modelName: string;
    verificationStatus: 'verified' | 'needs_review';
    extractedPayload: Record<string, any>;
  }): Promise<void> {
    if (mongoose.connection.readyState !== 1) return;
    // Never cache unverified/degraded extractions as verified
    if (params.verificationStatus !== 'verified') return;

    const cacheKey = buildScopedCacheKey(params);
    await ExtractionCache.updateOne(
      { cacheKey },
      {
        $set: {
          tenantScope: params.tenantScope,
          documentType: params.documentType,
          contentHash: params.contentHash,
          fileHash: params.fileHash,
          promptVersion: params.promptVersion,
          schemaVersion: params.schemaVersion,
          provider: params.provider,
          modelName: params.modelName,
          verificationStatus: 'verified',
          extractedPayload: params.extractedPayload,
          expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        },
      },
      { upsert: true }
    );
  }

  static async invalidateTenantCache(tenantScope: string, documentType?: 'resume' | 'jd'): Promise<number> {
    if (mongoose.connection.readyState !== 1) return 0;
    const query: Record<string, any> = { tenantScope };
    if (documentType) query.documentType = documentType;
    const res = await ExtractionCache.deleteMany(query);
    return res.deletedCount || 0;
  }
}
