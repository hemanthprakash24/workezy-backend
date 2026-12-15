import fs from 'node:fs';
import path from 'node:path';
import { GroqProvider } from '../services/ai/groqProvider.js';
import { extractCanonicalWithLlm } from '../services/llmResumeExtractor.js';
import { verifyAndGroundCanonicalProfile } from '../services/groundingVerifier.js';
import { assessAuditEscalation, runTargetedAutoCorrection } from '../services/independentResumeAuditor.js';

/**
 * Quota-aware checkpointed benchmark runner (Phase 5).
 * Persists completed case results to disk so 200-resume / 100-JD benchmarks
 * can resume across daily 100 RPD free-tier quota resets without re-running completed cases.
 */
export interface BenchmarkCase {
  id: string;
  category: string;
  rawText: string;
  expectedEmployers: string[];
  expectedSkills: string[];
}

export async function runCheckpointedResumeBenchmark(
  cases: BenchmarkCase[],
  checkpointFile: string,
  maxCallsThisRun = 10
) {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error('GROQ_API_KEY is not configured.');

  const checkpointDir = path.dirname(checkpointFile);
  if (!fs.existsSync(checkpointDir)) fs.mkdirSync(checkpointDir, { recursive: true });

  const completed: Record<string, any> = fs.existsSync(checkpointFile)
    ? JSON.parse(fs.readFileSync(checkpointFile, 'utf8'))
    : {};

  const provider = new GroqProvider(apiKey, process.env.GROQ_MODEL || 'openai/gpt-oss-20b');
  let callsUsed = 0;

  for (const item of cases) {
    if (completed[item.id]) continue;
    if (callsUsed >= maxCallsThisRun) break;

    const t0 = Date.now();
    try {
      const ext = await extractCanonicalWithLlm(
        item.rawText,
        (p, s) => provider.generateJSON(p, s),
        { provider: provider.name, model: provider.modelName, pageCount: 1 }
      );
      callsUsed++;
      if (!ext) {
        completed[item.id] = { id: item.id, status: 'empty_response', ms: Date.now() - t0 };
      } else {
        const grounded = verifyAndGroundCanonicalProfile(item.rawText, ext.profile);
        const esc = assessAuditEscalation(item.rawText, grounded);
        const audited = await runTargetedAutoCorrection(
          item.rawText,
          grounded,
          esc.runLlmAudit ? (p, s) => provider.generateJSON(p, s) : undefined
        );
        if (esc.runLlmAudit) callsUsed++;

        const extractedEmpNames = audited.profile.employment.map((e) => e.employerName.toLowerCase());
        const extractedSkillNames = audited.profile.skills.map((s) => s.canonicalName.toLowerCase());
        const empHits = item.expectedEmployers.filter((e) =>
          extractedEmpNames.some((x) => x.includes(e.toLowerCase()))
        ).length;
        const skillHits = item.expectedSkills.filter((s) =>
          extractedSkillNames.some((x) => x.includes(s.toLowerCase()) || s.toLowerCase().includes(x))
        ).length;

        completed[item.id] = {
          id: item.id,
          category: item.category,
          status: audited.profile.extractionStatus,
          ms: Date.now() - t0,
          tokens: ext.metadata.estimatedInputTokens + ext.metadata.estimatedOutputTokens,
          auditLevel: esc.level,
          empRecall: item.expectedEmployers.length ? empHits / item.expectedEmployers.length : 1,
          skillRecall: item.expectedSkills.length ? skillHits / item.expectedSkills.length : 1,
        };
      }
    } catch (err: any) {
      completed[item.id] = { id: item.id, status: 'error', error: err?.message, ms: Date.now() - t0 };
      if (String(err?.message || '').includes('429')) break;
    }

    fs.writeFileSync(checkpointFile, JSON.stringify(completed, null, 2));
  }

  return {
    totalCases: cases.length,
    completedCount: Object.keys(completed).length,
    remainingCount: cases.length - Object.keys(completed).length,
    callsUsedThisRun: callsUsed,
    results: completed,
  };
}
