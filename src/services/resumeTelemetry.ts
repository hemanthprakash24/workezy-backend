import { AsyncLocalStorage } from 'node:async_hooks';
import type { Counters } from '../models/ResumeQuality.js';
import type { ExtractedResumeData } from './ai/ruleBasedFallback.js';

import { independentlyCount } from './resumeReview.js';
export const PARSER_VERSION = '4.0.0-llm-first';
export const AUDIT_VERSION = '2.0.0';
export const uploadScope = new AsyncLocalStorage<Counters>();
const callScope = new AsyncLocalStorage<Counters>();

export function increment(counts: Counters, key: string, amount = 1) {
  if (amount > 0 && Number.isSafeInteger(amount)) counts[key] = (counts[key] ?? 0) + amount;
}

// Read numeric vendor metadata only. Never retain response text, headers or prompts.
export function captureUsage(response: any) {
  const usage = callScope.getStore();
  if (!usage) return;
  const meta = response?.usageMetadata ?? response?.usage;
  const input =
    meta?.promptTokenCount ?? meta?.prompt_tokens ?? meta?.input_tokens ?? response?.prompt_eval_count;
  const output =
    meta?.candidatesTokenCount ?? meta?.completion_tokens ?? meta?.output_tokens ?? response?.eval_count;
  if (Number.isSafeInteger(input) && input >= 0) {
    usage.input = input;
    usage.hasInput = 1;
  }
  if (Number.isSafeInteger(output) && output >= 0) {
    usage.output = output;
    usage.hasOutput = 1;
  }
  const usd = meta?.cost_usd ?? response?.cost_usd;
  if (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 && usd < 1e6)
    usage.microUsd = Math.round(usd * 1e6);
}

export async function monitorProvider<T>(
  provider: string,
  model: string,
  phase: 'vision' | 'parse' | 'repair' | 'audit',
  fn: () => Promise<T>,
): Promise<T> {
  const counts = uploadScope.getStore();
  if (!counts) return fn();
  const name = ['gemini', 'groq', 'openai', 'ollama'].includes(provider) ? provider : 'other';
  const label = /^[a-z0-9][a-z0-9._:/-]{0,95}$/i.test(model) && !model.includes('://') ? model : 'unknown';
  const prefix = ['ai', name, Buffer.from(label).toString('hex'), phase, ''].join('_');
  const start = performance.now();
  const usage: Counters = {};
  try {
    const result = await callScope.run(usage, fn);
    if (result) {
      increment(counts, prefix + 'success');
      increment(counts, 'aiSuccess');
    } else increment(counts, 'pattern_emptyProviderResponse');
    return result;
  } catch (error: any) {
    const message = String(error?.message || '');
    const reason =
      error?.name === 'AbortError' || /timed? ?out/i.test(message)
        ? 'providerTimeout'
        : /quota|429/i.test(message)
          ? 'providerRateLimit'
          : error instanceof SyntaxError || /invalid skills payload/i.test(message)
            ? 'providerSchema'
            : 'providerError';
    increment(counts, 'pattern_' + reason);
    throw error;
  } finally {
    increment(counts, prefix + 'calls');
    increment(counts, 'aiCalls');
    if (usage.microUsd !== undefined) {
      increment(counts, 'pricedCalls');
      increment(counts, 'totalMicroUsd', usage.microUsd);
    }
    increment(counts, prefix + 'ms', Math.round(performance.now() - start));
    if (usage.input !== undefined || usage.output !== undefined) increment(counts, prefix + 'metered');
    if (usage.microUsd !== undefined) increment(counts, prefix + 'priced');
    for (const [k, v] of Object.entries(usage)) increment(counts, prefix + k, v);
  }
}

// These are consistency checks against the submitted document, never independent validation of truth.
export function auditExtraction(profile: ExtractedResumeData, raw: string, counts: Counters) {
  const normalized = raw.replace(/[\u200b\ufeff]/g,'').toLowerCase().replace(/\s+/g, ' ');
  const check = (field: string, value?: string | null) => {
    if (!value?.trim()) return;
    increment(counts, 'checked');
    if (!normalized.includes(value.trim().toLowerCase().replace(/\s+/g, ' '))) {
      increment(counts, 'unsupported');
      increment(counts, 'field_' + field);
    }
  };
  check('name', profile.fullName);
  check('email', profile.email);
  check('designation', profile.currentTitle);
  for (const row of profile.education ?? []) {
    check('institution', row.institution);
    check('degree', row.degree);
  }
  for (const project of profile.projects ?? []) check('project', project.projectName);
  for (const skill of profile.skills ?? []) {
    check('skill', skill.skillName);
    for (const quote of skill.responsibilityEvidence ?? []) check('skillEvidence', quote);
  }
  const intel = profile.intelligence;
  for (const entry of intel?.entries ?? []) {
    check('employer', entry.company);
    check('role', entry.role);
    check('startDate', entry.start);
    check('endDate', entry.end);
    if (entry.conflict) increment(counts, 'conflicts');
  }
  // Only machine-readable counts cross into monitoring. Review messages can contain personal data.
  const d = intel?.diagnostics;
  if (d) {
    increment(counts, 'field_employer', d.ambiguous);
    increment(counts, 'field_role', d.ambiguous);
    increment(counts, 'pattern_ambiguousAssignment', d.ambiguous);
    increment(counts, 'field_dates', intel!.entries.filter((e) => e.conflict || e.months === null).length);
    increment(counts, 'field_experience', d.experience);
    increment(counts, 'field_overlap', d.overlap);
    increment(counts, 'field_duplicate', d.duplicates);
    increment(counts, 'duplicateRemoved', d.duplicates);
    increment(counts, 'pattern_suspiciousInstructions', d.suspicious);
    increment(counts, 'pattern_unclassified', d.insufficient);
  }
  if (!profile.email) increment(counts, 'field_email');
  if (counts.conflicts) increment(counts, 'pattern_conflictingDates', counts.conflicts);
  if (counts.unsupported) increment(counts, 'pattern_unsupportedEvidence', counts.unsupported);
  increment(counts, 'audited');
  const review=intel?.review;
  const actionable=review?.filter(item=>item.severity!=='informational') || [];
  if(review && intel){
    increment(counts,'informational',review.length-actionable.length);
    increment(counts,'recommended',actionable.filter(q=>q.severity==='recommended').length);
    const verified=independentlyCount(intel.entries);
    if(verified!==intel.professionalMonths){
      review.push({field:'experience',severity:'critical',question:'Please check the total duration of your positions.'});
    }
    if(counts.unsupported)review.push({field:'source',severity:'critical',question:'Some details could not be verified. Please check the original document and upload a corrected copy.'});
    increment(counts,'repairAttempts',intel.repairs.length);
    if(!counts.unsupported && !counts.conflicts && verified===intel.professionalMonths)increment(counts,'verifiedRepairs',intel.repairs.length);
  }
  const unresolved = review ? review.filter(q=>q.severity==='critical').length :
    (counts.conflicts || 0) + (counts.unsupported || 0) + (counts.field_experience || 0);
  if (unresolved || (review ? actionable.length : intel?.issues.length)) {
    increment(counts, 'reviewNeeded');
    increment(counts, 'confirmationItems', review ? review.filter(q=>q.severity!=='informational').length : intel?.issues.length ?? 0);
  }
  if (unresolved) {
    increment(counts, 'critical');
    increment(counts, 'unresolvedCritical', unresolved);
  }
  increment(counts, counts.reviewNeeded ? 'auditFlagged' : 'auditPassed');
}
