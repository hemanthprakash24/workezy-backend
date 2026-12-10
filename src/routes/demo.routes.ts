import { Router, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import mammoth from 'mammoth';
import pdfParse from 'pdf-parse';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { verifyToken } from '../utils/jwt.js';
import { UpstashRateLimitStore } from '../services/upstashRedisService.js';
import {
  DemoSessionService,
  DemoSessionRecord,
  DEMO_ROLE,
  MAX_AI_ANALYSES_PER_SESSION,
  MAX_MATCH_RUNS_PER_SESSION,
} from '../services/demoSessionService.js';
import { DEMO_CANDIDATES, getDemoCandidateById } from '../demo/demoCandidatesData.js';
import { DEMO_SAMPLE_JDS } from '../demo/demoSampleJds.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { MATCH_RULES } from '../config/constants.js';

interface DemoRequest extends AuthenticatedRequest {
  demoSession?: DemoSessionRecord;
  demoSessionId?: string;
}

const router = Router();

const demoSessionCreateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  store: new UpstashRateLimitStore('rl:demo:session') as any,
  message: { success: false, message: 'Too many demo session requests. Please try again in a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const DEMO_DISCLOSURE =
  'SAMPLE DATA — Illustrative demo environment using fictional candidate profiles and sample job descriptions. No real candidate or recruiter data is accessed.';

async function requireDemoSession(req: DemoRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Demo session token required. Start a demo session first.',
      });
    }

    const token = authHeader.split(' ')[1];
    const payload = verifyToken(token);

    if (!payload.isDemo || payload.role !== DEMO_ROLE || !payload.demoSessionId) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Only isolated demo tokens may access demo endpoints.',
      });
    }

    const session = await DemoSessionService.getActiveSession(payload.demoSessionId);
    if (!session) {
      return res.status(401).json({
        success: false,
        message: 'Demo session has expired or does not exist. Please start a new demo session.',
      });
    }

    req.user = payload;
    req.demoSession = session;
    req.demoSessionId = session.sessionId;
    next();
  } catch {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired demo session token.',
    });
  }
}

// 1. Start an isolated demo session
router.post('/session', demoSessionCreateLimiter, async (req, res, next) => {
  try {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const { demoToken, session } = await DemoSessionService.createSession(clientIp);
    res.status(201).json({
      success: true,
      isDemo: true,
      disclosure: DEMO_DISCLOSURE,
      demoToken,
      session: DemoSessionService.serializeSessionSummary(session),
      sampleJds: DEMO_SAMPLE_JDS,
    });
  } catch (err) {
    next(err);
  }
});

// 2. Get current demo session state & dashboard KPIs
router.get('/session', requireDemoSession, async (req: DemoRequest, res) => {
  res.json({
    success: true,
    isDemo: true,
    disclosure: DEMO_DISCLOSURE,
    session: DemoSessionService.serializeSessionSummary(req.demoSession!),
    sampleJds: DEMO_SAMPLE_JDS,
  });
});

// 3. Reset current demo session state
router.post('/session/reset', requireDemoSession, async (req: DemoRequest, res) => {
  const updated = await DemoSessionService.resetSession(req.demoSessionId!);
  if (!updated) {
    return res.status(404).json({ success: false, message: 'Demo session not found.' });
  }
  res.json({
    success: true,
    message: 'Demo workspace reset to clean sample state.',
    session: DemoSessionService.serializeSessionSummary(updated),
  });
});

// 4. Browse 30 fictional sample candidates (never queries production Candidate collection)
router.get('/candidates', requireDemoSession, async (req: DemoRequest, res) => {
  const stackFilter = String(req.query.stack || '').trim().toLowerCase();
  const search = String(req.query.search || '').trim().toLowerCase();
  const decisionsMap = new Map(
    (req.demoSession?.decisions || []).map((d) => [d.candidateId, d])
  );

  const filtered = DEMO_CANDIDATES.filter((c) => {
    if (stackFilter && stackFilter !== 'all' && c.stack.toLowerCase() !== stackFilter) {
      return false;
    }
    if (search) {
      const hay = `${c.fullName} ${c.currentTitle} ${c.currentCity} ${c.skills.map((s) => s.skillName).join(' ')}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  }).map((c) => {
    const decision = decisionsMap.get(c._id);
    return {
      ...c,
      demoStatus: decision?.status || 'pending',
      demoNote: decision?.note || '',
    };
  });

  res.json({
    success: true,
    isSampleData: true,
    disclosure: DEMO_DISCLOSURE,
    total: filtered.length,
    candidates: filtered,
  });
});

// 5. Generate fictional Sample CV preview (never accesses production CV storage)
router.get('/candidates/:id/sample-cv', requireDemoSession, async (req: DemoRequest, res) => {
  const candidate = getDemoCandidateById(String(req.params.id));
  if (!candidate) {
    return res.status(404).json({ success: false, message: 'Sample candidate not found.' });
  }

  res.json({
    success: true,
    isSampleData: true,
    watermark: 'SAMPLE DATA — FICTIONAL DEMO PROFILE (NOT A REAL CANDIDATE CV)',
    cvDocument: {
      header: {
        fullName: candidate.fullName,
        title: candidate.currentTitle,
        location: candidate.currentCity,
        email: candidate.maskedEmail,
        phone: candidate.maskedPhone,
        noticePeriod:
          candidate.noticePeriodDays === 0 ? 'Immediate' : `${candidate.noticePeriodDays} days`,
      },
      summary: candidate.summary,
      experience: candidate.projects.map((p) => ({
        company: p.companyName,
        role: p.role,
        project: p.projectName,
        isCurrent: p.isCurrent,
        durationMonths: p.durationMonths,
        responsibilities: p.responsibilities,
        technologies: p.technologiesUsed,
      })),
      education: candidate.education,
      certifications: candidate.certifications,
      skillsByCategory: {
        currentProject: candidate.skills.filter((s) => s.category === 'current_project'),
        previousProject: candidate.skills.filter((s) => s.category === 'previous_project'),
        general: candidate.skills.filter((s) => s.category === 'general'),
      },
    },
  });
});

// 6. Load a sample JD or parse an uploaded/pasted sample JD (capped AI quota per session)
router.post('/analyze-jd', requireDemoSession, upload.single('file'), async (req: DemoRequest, res, next) => {
  try {
    const session = req.demoSession!;
    const sampleJdId = req.body?.sampleJdId ? String(req.body.sampleJdId).trim() : '';

    if (sampleJdId) {
      const preset = DEMO_SAMPLE_JDS.find((j) => j.id === sampleJdId);
      if (!preset) {
        return res.status(404).json({ success: false, message: 'Sample JD preset not found.' });
      }
      const updated = await DemoSessionService.updateRequirement(
        session.sessionId,
        {
          title: preset.title,
          description: preset.description,
          location: preset.location,
          openToRemote: preset.openToRemote,
          minExperienceYears: preset.minExperienceYears,
          maxExperienceYears: preset.maxExperienceYears,
          skills: preset.skills.map((s) => ({ ...s })),
        },
        false
      );
      return res.json({
        success: true,
        isSampleData: true,
        session: DemoSessionService.serializeSessionSummary(updated!),
      });
    }

    if (session.aiAnalysesUsed >= MAX_AI_ANALYSES_PER_SESSION) {
      return res.status(429).json({
        success: false,
        message: `Demo AI JD analysis limit (${MAX_AI_ANALYSES_PER_SESSION} per session) reached. You can still configure skills manually or reset the demo.`,
      });
    }

    let jdText = String(req.body?.description || '').trim();
    const title = String(req.body?.title || '').trim() || 'Sample Engineering Role';

    if (req.file) {
      const name = req.file.originalname.toLowerCase();
      if (name.endsWith('.pdf')) {
        const parsed = await pdfParse(req.file.buffer);
        jdText = String(parsed?.text || '').trim();
      } else if (name.endsWith('.docx')) {
        const parsed = await mammoth.extractRawText({ buffer: req.file.buffer });
        jdText = String(parsed?.value || '').trim();
      } else {
        jdText = req.file.buffer.toString('utf8').trim();
      }
    }

    if (jdText.length < 20) {
      return res.status(400).json({
        success: false,
        message: 'Please provide at least 20 characters of sample job description text.',
      });
    }

    const extracted = await JDIntelligenceService.analyzeJobDescription(title, jdText.slice(0, 6000), {
      preserveManualTitle: Boolean(req.body?.title),
    });

    const skills = (extracted.extractedSkills || []).slice(0, 12).map((s) => ({
      skillName: s.skillName,
      matchRule: s.matchRule || MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
      minYearsExperience: typeof s.minYearsExperience === 'number' ? s.minYearsExperience : 1,
      weight: typeof s.weight === 'number' ? s.weight : 7,
    }));

    const updated = await DemoSessionService.updateRequirement(
      session.sessionId,
      {
        title: extracted.title || title,
        description: jdText.slice(0, 2500),
        location: extracted.location || 'Bengaluru',
        openToRemote: extracted.openToRemote ?? true,
        minExperienceYears: extracted.minExperienceYears ?? 2,
        maxExperienceYears: extracted.maxExperienceYears ?? 8,
        skills,
      },
      true
    );

    await DemoSessionService.trackEvent(session.sessionId, 'jd_analyzed', {
      title: updated?.activeRequirement.title,
      skillsCount: skills.length,
    });

    res.json({
      success: true,
      isSampleData: true,
      disclosure: DEMO_DISCLOSURE,
      session: DemoSessionService.serializeSessionSummary(updated!),
    });
  } catch (err) {
    next(err);
  }
});

// 7. Configure demo requirement & 3-tier skill rules
router.put('/requirement', requireDemoSession, async (req: DemoRequest, res) => {
  const session = req.demoSession!;
  const body = req.body || {};

  const allowedRules = new Set(Object.values(MATCH_RULES));
  const rawSkills = Array.isArray(body.skills) ? body.skills : session.activeRequirement.skills;
  const skills = rawSkills
    .filter((s: any) => s && String(s.skillName || '').trim().length > 0)
    .slice(0, 20)
    .map((s: any) => ({
      skillName: String(s.skillName).trim(),
      matchRule: allowedRules.has(s.matchRule) ? s.matchRule : MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
      minYearsExperience: Math.max(0, Math.min(20, Number(s.minYearsExperience ?? 1))),
      weight: Math.max(1, Math.min(10, Number(s.weight ?? 7))),
    }));

  const updated = await DemoSessionService.updateRequirement(
    session.sessionId,
    {
      title: String(body.title || session.activeRequirement.title).trim(),
      description: String(body.description ?? session.activeRequirement.description).slice(0, 2500),
      location: String(body.location || session.activeRequirement.location || 'Bengaluru').trim(),
      openToRemote: body.openToRemote !== undefined ? Boolean(body.openToRemote) : session.activeRequirement.openToRemote,
      minExperienceYears: Math.max(0, Number(body.minExperienceYears ?? session.activeRequirement.minExperienceYears)),
      maxExperienceYears: Math.max(1, Number(body.maxExperienceYears ?? session.activeRequirement.maxExperienceYears)),
      skills,
    },
    false
  );

  res.json({
    success: true,
    session: DemoSessionService.serializeSessionSummary(updated!),
  });
});

// 8. Run genuine Workezzy MatchingEngine against the 30 fictional demo candidates
router.post('/match', requireDemoSession, async (req: DemoRequest, res) => {
  const session = req.demoSession!;
  if (session.matchRunsUsed >= MAX_MATCH_RUNS_PER_SESSION) {
    return res.status(429).json({
      success: false,
      message: `Demo matching quota (${MAX_MATCH_RUNS_PER_SESSION} runs per session) reached. Reset or start a new demo session.`,
    });
  }

  const reqCfg = session.activeRequirement;
  const reqSkills = (reqCfg.skills || []).map((s) => ({
    skillName: s.skillName,
    normalizedSkillName: s.skillName.toLowerCase(),
    matchRule: s.matchRule,
    minYearsExperience: s.minYearsExperience ?? 1,
    weight: s.weight ?? 7,
  }));

  const decisionsMap = new Map(
    (session.decisions || []).map((d) => [d.candidateId, d])
  );

  const results = DEMO_CANDIDATES.map((cand) => {
    const evaluation = MatchingEngine.evaluateCandidateInMemory(
      {
        title: reqCfg.title,
        location: reqCfg.location,
        openToRemote: reqCfg.openToRemote,
        minExperienceYears: reqCfg.minExperienceYears,
        maxExperienceYears: reqCfg.maxExperienceYears,
      },
      cand,
      reqSkills,
      cand.skills,
      cand.projects
    );
    const decision = decisionsMap.get(cand._id);

    return {
      candidate: {
        ...cand,
        demoStatus: decision?.status || 'pending',
        demoNote: decision?.note || '',
      },
      ...evaluation,
      isSampleData: true,
    };
  }).sort((a, b) => {
    if (a.mandatoryPassed !== b.mandatoryPassed) return a.mandatoryPassed ? -1 : 1;
    return b.overallScore - a.overallScore;
  });

  const matchRunsUsed = await DemoSessionService.incrementMatchRuns(session.sessionId);
  await DemoSessionService.trackEvent(session.sessionId, 'matching_run', {
    title: reqCfg.title,
    skillsCount: reqSkills.length,
    topScore: results[0]?.overallScore ?? 0,
  });

  res.json({
    success: true,
    isSampleData: true,
    isIllustrative: true,
    disclosure:
      'ILLUSTRATIVE SAMPLE RESULTS — Powered by Workezzy MatchingEngine on 30 fictional sample candidate profiles.',
    requirement: reqCfg,
    matchRunsUsed,
    matchRunsRemaining: Math.max(0, MAX_MATCH_RUNS_PER_SESSION - matchRunsUsed),
    matches: results,
  });
});

// 9. Shortlist / reject / reset decision for a demo candidate (isolated per session)
router.patch('/candidates/:id/decision', requireDemoSession, async (req: DemoRequest, res) => {
  const candidate = getDemoCandidateById(String(req.params.id));
  if (!candidate) {
    return res.status(404).json({ success: false, message: 'Sample candidate not found.' });
  }

  const status = req.body?.status;
  if (!['shortlisted', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({
      success: false,
      message: "Invalid decision status. Allowed values: 'shortlisted', 'rejected', 'pending'.",
    });
  }

  const note = req.body?.note ? String(req.body.note).slice(0, 300) : undefined;
  const updated = await DemoSessionService.setCandidateDecision(
    req.demoSessionId!,
    candidate._id,
    status,
    note
  );

  res.json({
    success: true,
    candidateId: candidate._id,
    status,
    session: updated ? DemoSessionService.serializeSessionSummary(updated) : undefined,
  });
});

// 10. Capture conversion lead with explicit consent
router.post('/leads', async (req: DemoRequest, res, next) => {
  try {
    const { actionType, name, email, companyName, phone, message, consentGiven } = req.body || {};
    const allowedActions = ['request_demo', 'register_agency', 'explore_pricing', 'contact'];

    if (!allowedActions.includes(actionType)) {
      return res.status(400).json({ success: false, message: 'Invalid conversion action type.' });
    }
    if (!name || !email || !companyName) {
      return res.status(400).json({
        success: false,
        message: 'Name, work email, and company/agency name are required.',
      });
    }
    if (consentGiven !== true) {
      return res.status(400).json({
        success: false,
        message: 'Explicit consent is required to submit your enquiry.',
      });
    }

    let demoSessionId: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      try {
        const payload = verifyToken(authHeader.split(' ')[1]);
        if (payload.isDemo && payload.demoSessionId) {
          demoSessionId = payload.demoSessionId;
        }
      } catch {
        // Optional session link
      }
    }

    const result = await DemoSessionService.submitLead({
      demoSessionId,
      actionType,
      name: String(name).trim(),
      email: String(email).trim().toLowerCase(),
      companyName: String(companyName).trim(),
      phone: phone ? String(phone).trim() : undefined,
      message: message ? String(message).trim() : undefined,
      consentGiven: true,
    });

    res.status(201).json({
      success: true,
      leadId: result.id,
      message: 'Thank you! Our Workezzy team has received your enquiry.',
    });
  } catch (err) {
    next(err);
  }
});

// 11. Explicitly block restricted production-only operations inside demo namespace
router.all(
  ['/reveal*', '/payments*', '/wallet*', '/publish-job*', '/message-candidate*'],
  requireDemoSession,
  (_req, res) => {
    res.status(403).json({
      success: false,
      message:
        'Disabled in Demo Mode: Candidate contact reveals, real CV downloads, payments, wallet transactions, and job publishing are restricted.',
    });
  }
);

export default router;
