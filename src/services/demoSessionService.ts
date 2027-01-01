import crypto from 'crypto';
import mongoose from 'mongoose';
import { DemoSession, IDemoSkillConfig, IDemoCandidateDecision } from '../models/DemoSession.js';
import { DemoAnalyticsEvent } from '../models/DemoAnalyticsEvent.js';
import { DemoLead } from '../models/DemoLead.js';
import { DEMO_SAMPLE_JDS } from '../demo/demoSampleJds.js';
import { generateToken } from '../utils/jwt.js';

export const DEMO_ROLE = 'demo_recruiter' as const;
export const DEMO_SESSION_TTL_MS = 60 * 60 * 1000; // 60 minutes
export const MAX_AI_ANALYSES_PER_SESSION = 5;
export const MAX_MATCH_RUNS_PER_SESSION = 25;
export const MAX_SESSIONS_PER_IP_WINDOW = 10;

export interface DemoSessionRecord {
  sessionId: string;
  clientIpHash: string;
  expiresAt: Date;
  lastActivityAt: Date;
  aiAnalysesUsed: number;
  matchRunsUsed: number;
  walkthroughCompleted: boolean;
  activeRequirement: {
    title: string;
    description: string;
    location: string;
    openToRemote: boolean;
    minExperienceYears: number;
    maxExperienceYears: number;
    skills: IDemoSkillConfig[];
  };
  decisions: IDemoCandidateDecision[];
}

// In-memory store used when MongoDB is disconnected (e.g. unit/security tests)
const memorySessions = new Map<string, DemoSessionRecord>();
const memoryAnalytics: Array<{ demoSessionId: string; eventType: string; metadata?: any; createdAt: Date }> = [];
const memoryLeads: Array<any> = [];
const ipCreationWindows = new Map<string, { count: number; resetAt: number }>();

function isDbConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

export function hashClientIp(ip: string): string {
  return crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex').slice(0, 24);
}

function buildDefaultRequirement() {
  const defaultJd = DEMO_SAMPLE_JDS[0];
  return {
    title: defaultJd.title,
    description: defaultJd.description,
    location: defaultJd.location,
    openToRemote: defaultJd.openToRemote,
    minExperienceYears: defaultJd.minExperienceYears,
    maxExperienceYears: defaultJd.maxExperienceYears,
    skills: defaultJd.skills.map((s) => ({ ...s })),
  };
}

export class DemoSessionService {
  static async trackEvent(
    demoSessionId: string,
    eventType:
      | 'session_started'
      | 'session_reset'
      | 'jd_analyzed'
      | 'matching_run'
      | 'walkthrough_completed'
      | 'lead_submitted',
    metadata?: Record<string, any>
  ): Promise<void> {
    try {
      if (isDbConnected()) {
        await DemoAnalyticsEvent.create({ demoSessionId, eventType, metadata });
      } else {
        memoryAnalytics.push({ demoSessionId, eventType, metadata, createdAt: new Date() });
      }
    } catch {
      // Analytics must never break demo interactions
    }
  }

  static checkIpCreationQuota(clientIpHash: string): boolean {
    if (process.env.NODE_ENV === 'test') return true;
    const now = Date.now();
    const existing = ipCreationWindows.get(clientIpHash);
    if (!existing || existing.resetAt <= now) {
      ipCreationWindows.set(clientIpHash, { count: 1, resetAt: now + 15 * 60 * 1000 });
      return true;
    }
    if (existing.count >= MAX_SESSIONS_PER_IP_WINDOW) {
      return false;
    }
    existing.count += 1;
    return true;
  }

  static async createSession(clientIp: string): Promise<{
    demoToken: string;
    session: DemoSessionRecord;
  }> {
    const clientIpHash = hashClientIp(clientIp);
    if (!this.checkIpCreationQuota(clientIpHash)) {
      const err: any = new Error('Too many demo sessions created from this network. Please try again shortly.');
      err.statusCode = 429;
      throw err;
    }

    const sessionId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEMO_SESSION_TTL_MS);

    const record: DemoSessionRecord = {
      sessionId,
      clientIpHash,
      expiresAt,
      lastActivityAt: now,
      aiAnalysesUsed: 0,
      matchRunsUsed: 0,
      walkthroughCompleted: false,
      activeRequirement: buildDefaultRequirement(),
      decisions: [],
    };

    if (isDbConnected()) {
      await DemoSession.create(record);
    } else {
      memorySessions.set(sessionId, record);
    }

    const demoToken = generateToken({
      userId: `demo:${sessionId}`,
      email: 'demo@sample.workezzy.demo',
      role: DEMO_ROLE,
      isDemo: true,
      demoSessionId: sessionId,
    });

    await this.trackEvent(sessionId, 'session_started', { clientIpHash });
    return { demoToken, session: record };
  }

  static async getActiveSession(sessionId: string): Promise<DemoSessionRecord | null> {
    if (!sessionId) return null;

    let session: DemoSessionRecord | null = null;
    if (isDbConnected()) {
      const doc = await DemoSession.findOne({ sessionId }).lean();
      if (doc) {
        session = doc as unknown as DemoSessionRecord;
      }
    } else {
      session = memorySessions.get(sessionId) || null;
    }

    if (!session) return null;

    const now = new Date();
    if (new Date(session.expiresAt).getTime() <= now.getTime()) {
      await this.deleteSession(sessionId);
      return null;
    }

    // Slide expiry on active use
    const nextExpiry = new Date(now.getTime() + DEMO_SESSION_TTL_MS);
    session.lastActivityAt = now;
    session.expiresAt = nextExpiry;

    if (isDbConnected()) {
      await DemoSession.updateOne(
        { sessionId },
        { $set: { lastActivityAt: now, expiresAt: nextExpiry } }
      );
    }

    return session;
  }

  static async expireSessionForTest(sessionId: string): Promise<void> {
    const past = new Date(Date.now() - 60_000);
    if (isDbConnected()) {
      await DemoSession.updateOne({ sessionId }, { $set: { expiresAt: past } });
    } else {
      const s = memorySessions.get(sessionId);
      if (s) s.expiresAt = past;
    }
  }

  static async deleteSession(sessionId: string): Promise<void> {
    if (isDbConnected()) {
      await DemoSession.deleteOne({ sessionId });
    } else {
      memorySessions.delete(sessionId);
    }
  }

  static async resetSession(sessionId: string): Promise<DemoSessionRecord | null> {
    const defaultReq = buildDefaultRequirement();
    if (isDbConnected()) {
      const updated = await DemoSession.findOneAndUpdate(
        { sessionId },
        {
          $set: {
            activeRequirement: defaultReq,
            decisions: [],
            walkthroughCompleted: false,
            lastActivityAt: new Date(),
          },
        },
        { returnDocument: 'after' }
      ).lean();
      await this.trackEvent(sessionId, 'session_reset');
      return (updated as unknown as DemoSessionRecord) || null;
    }

    const mem = memorySessions.get(sessionId);
    if (!mem) return null;
    mem.activeRequirement = defaultReq;
    mem.decisions = [];
    mem.walkthroughCompleted = false;
    mem.lastActivityAt = new Date();
    await this.trackEvent(sessionId, 'session_reset');
    return mem;
  }

  static async updateRequirement(
    sessionId: string,
    requirement: DemoSessionRecord['activeRequirement'],
    incrementAiUsage = false
  ): Promise<DemoSessionRecord | null> {
    if (isDbConnected()) {
      const updateOp: any = {
        $set: {
          activeRequirement: requirement,
          lastActivityAt: new Date(),
        },
      };
      if (incrementAiUsage) {
        updateOp.$inc = { aiAnalysesUsed: 1 };
      }
      const updated = await DemoSession.findOneAndUpdate({ sessionId }, updateOp, {
        returnDocument: 'after',
      }).lean();
      return (updated as unknown as DemoSessionRecord) || null;
    }

    const mem = memorySessions.get(sessionId);
    if (!mem) return null;
    mem.activeRequirement = requirement;
    if (incrementAiUsage) mem.aiAnalysesUsed += 1;
    mem.lastActivityAt = new Date();
    return mem;
  }

  static async incrementMatchRuns(sessionId: string): Promise<number> {
    if (isDbConnected()) {
      const updated = await DemoSession.findOneAndUpdate(
        { sessionId },
        { $inc: { matchRunsUsed: 1 }, $set: { lastActivityAt: new Date() } },
        { returnDocument: 'after' }
      ).lean();
      return updated?.matchRunsUsed || 0;
    }

    const mem = memorySessions.get(sessionId);
    if (!mem) return 0;
    mem.matchRunsUsed += 1;
    return mem.matchRunsUsed;
  }

  static async setCandidateDecision(
    sessionId: string,
    candidateId: string,
    status: 'shortlisted' | 'rejected' | 'pending',
    note?: string
  ): Promise<DemoSessionRecord | null> {
    const now = new Date();
    const session = await this.getActiveSession(sessionId);
    if (!session) return null;

    const nextDecisions = (session.decisions || []).filter((d) => d.candidateId !== candidateId);
    if (status !== 'pending') {
      nextDecisions.push({ candidateId, status, note, updatedAt: now });
    }
    const newlyCompleted = !session.walkthroughCompleted && status !== 'pending';

    if (isDbConnected()) {
      const updated = await DemoSession.findOneAndUpdate(
        { sessionId },
        {
          $set: {
            decisions: nextDecisions,
            walkthroughCompleted: session.walkthroughCompleted || status !== 'pending',
            lastActivityAt: now,
          },
        },
        { returnDocument: 'after' }
      ).lean();
      if (newlyCompleted) {
        await this.trackEvent(sessionId, 'walkthrough_completed', { candidateId, status });
      }
      return (updated as unknown as DemoSessionRecord) || null;
    }

    session.decisions = nextDecisions;
    session.walkthroughCompleted = session.walkthroughCompleted || status !== 'pending';
    if (newlyCompleted) {
      await this.trackEvent(sessionId, 'walkthrough_completed', { candidateId, status });
    }
    return session;
  }

  static async submitLead(payload: {
    demoSessionId?: string;
    actionType: 'request_demo' | 'register_agency' | 'explore_pricing' | 'contact';
    name: string;
    email: string;
    companyName: string;
    phone?: string;
    message?: string;
    consentGiven: boolean;
  }): Promise<{ id: string }> {
    if (isDbConnected()) {
      const doc = await DemoLead.create({
        ...payload,
        consentTimestamp: new Date(),
      });
      if (payload.demoSessionId) {
        await this.trackEvent(payload.demoSessionId, 'lead_submitted', {
          actionType: payload.actionType,
        });
      }
      return { id: doc._id.toString() };
    }

    const id = `demo-lead-${memoryLeads.length + 1}`;
    memoryLeads.push({ _id: id, ...payload, consentTimestamp: new Date() });
    if (payload.demoSessionId) {
      await this.trackEvent(payload.demoSessionId, 'lead_submitted', {
        actionType: payload.actionType,
      });
    }
    return { id };
  }

  static serializeSessionSummary(session: DemoSessionRecord) {
    const decisions = session.decisions || [];
    const shortlistedCount = decisions.filter((d) => d.status === 'shortlisted').length;
    const rejectedCount = decisions.filter((d) => d.status === 'rejected').length;
    return {
      sessionId: session.sessionId,
      expiresAt: session.expiresAt,
      walkthroughCompleted: session.walkthroughCompleted,
      quotas: {
        aiAnalysesUsed: session.aiAnalysesUsed,
        aiAnalysesMax: MAX_AI_ANALYSES_PER_SESSION,
        aiAnalysesRemaining: Math.max(0, MAX_AI_ANALYSES_PER_SESSION - session.aiAnalysesUsed),
        matchRunsUsed: session.matchRunsUsed,
        matchRunsMax: MAX_MATCH_RUNS_PER_SESSION,
        matchRunsRemaining: Math.max(0, MAX_MATCH_RUNS_PER_SESSION - session.matchRunsUsed),
      },
      dashboardStats: {
        totalSampleCandidates: 30,
        shortlistedCount,
        rejectedCount,
        pendingReviewCount: Math.max(0, 30 - shortlistedCount - rejectedCount),
      },
      activeRequirement: session.activeRequirement,
      decisions,
    };
  }
}
