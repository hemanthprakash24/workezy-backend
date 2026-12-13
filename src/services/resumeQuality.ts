import { createHmac, randomUUID } from 'node:crypto';
import mongoose, { type ClientSession } from 'mongoose';
import { getJwtSecret } from '../config/secrets.js';
import { ResumeReceipt, ResumeDaily, type QualityRow, type Counters } from '../models/ResumeQuality.js';
import { PARSER_VERSION, AUDIT_VERSION, increment } from './resumeTelemetry.js';

const DAY = 86400000;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);
function merge(target: Counters, counts: Counters) {
  for (const [key, n] of Object.entries(counts)) increment(target, key, n);
}

export type Outcome =
  | 'accepted'
  | 'invalidFile'
  | 'unreadable'
  | 'ocrBusy'
  | 'parserError'
  | 'insufficientEvidence'
  | 'identityMismatch'
  | 'storageError'
  | 'databaseError'
  | 'interrupted';
export interface Attempt {
  id: string;
  counts: Counters;
  start: number;
  failure: Outcome;
}

function digest(parts: string[]) {
  return createHmac('sha256', process.env.RESUME_METRICS_SECRET || getJwtSecret())
    .update(JSON.stringify(['resume-quality', ...parts]))
    .digest('hex');
}

export async function beginAttempt(owner: string, key?: string, now = new Date()): Promise<Attempt | null> {
  const id = digest(['upload', owner, key || randomUUID()]);
  try {
    await ResumeReceipt.create(
      [
        {
          _id: id,
          state: 'pending',
          started: now,
          day: utcDay(now),
          parser: PARSER_VERSION,
          audit: AUDIT_VERSION,
        },
      ],
      { w: 'majority' },
    );
    return { id, counts: {}, start: performance.now(), failure: 'invalidFile' };
  } catch (err: any) {
    if (err?.code === 11000) return null;
    throw err;
  }
}

export async function settleAttempt(attempt: Attempt, outcome: Outcome, session?: ClientSession) {
  const counts = {
    ...attempt.counts,
    attempts: 1,
    timed: 1,
    elapsedMs: Math.round(performance.now() - attempt.start),
  } as Counters;
  const extracted =
    ['accepted', 'identityMismatch', 'storageError', 'databaseError'].includes(outcome) && !!counts.parsed;
  increment(counts, extracted ? 'extracted' : 'extractionFailed');
  if (outcome === 'accepted') increment(counts, 'activated');
  else {
    increment(counts, 'uploadErrors');
    increment(counts, 'pattern_' + outcome);
    if (outcome === 'identityMismatch') {
      increment(counts, 'identityRejected');
      increment(counts, 'field_identity');
      counts.critical = 1;
      increment(counts, 'unresolvedCritical');
    }
    if (['parserError', 'insufficientEvidence', 'unreadable'].includes(outcome)) {
      counts.critical = 1;
      increment(counts, 'unresolvedCritical');
    }
  }
  const result = await ResumeReceipt.updateOne(
    { _id: attempt.id, state: 'pending' },
    { $set: { state: 'ready', counts } },
    session ? { session } : { writeConcern: { w: 'majority' } },
  );
  if (!result.matchedCount && outcome === 'accepted') throw Error('Upload monitoring reservation expired');
  return result.matchedCount === 1;
}

export async function recordCorrection(session: ClientSession, parser: string | undefined, event:'employment'|'confirmation'|'experience'|'skill'='employment') {
  const now = new Date();
  await ResumeReceipt.create(
    [
      {
        _id: randomUUID(),
        started: now,
        day: utcDay(now),
        state: 'ready',
        parser: parser && /^[\w.-]{1,48}$/.test(parser) ? parser : 'legacy',
        audit: AUDIT_VERSION,
        counts: event==='confirmation'?{candidateConfirmations:1}:{[event+'Corrections']:1,candidateCorrections:1},
      },
    ],
    { session },
  );
}

// One transaction per batch. Competing replicas contend on the receipt state,
// so only the winning transaction can credit a receipt. TTL starts after roll-up.
export async function compactQuality(now = new Date()) {
  await ResumeReceipt.updateMany(
    { state: 'pending', started: { $lt: new Date(+now - 2 * 3600000) } },
    {
      $set: {
        state: 'ready',
        counts: {
          attempts: 1,
          uploadErrors: 1,
          extractionFailed: 1,
          pattern_interrupted: 1,
          critical: 1,
          unresolvedCritical: 1,
        },
      },
    },
  );
  return mongoose.connection.transaction(
    async (session) => {
      const rows = await ResumeReceipt.find({ state: 'ready' })
        .sort({ started: 1 })
        .limit(500)
        .session(session)
        .lean();
      if (!rows.length) return 0;
      const grouped = new Map<string, QualityRow>();
      for (const { day, parser, audit, counts } of rows) {
        const id = [day, parser, audit].join('|');
        const bucket = grouped.get(id) ?? { _id: id, day, parser, audit, counts: {} };
        merge(bucket.counts, counts);
        grouped.set(id, bucket);
      }
      const result = await ResumeReceipt.updateMany(
        { _id: { $in: rows.map((r) => r._id) }, state: 'ready' },
        { $set: { state: 'rolled', expiresAt: new Date(+now + 30 * DAY) }, $unset: { counts: 1 } },
        { session },
      );
      if (result.modifiedCount !== rows.length) throw Error('Monitoring batch conflict');
      for (const { _id, parser, audit, day, counts } of grouped.values()) {
        const inc = Object.fromEntries(Object.entries(counts).map(([key, n]) => ['counts.' + key, n]));
        await ResumeDaily.updateOne(
          { _id },
          { $setOnInsert: { parser, audit, day }, $inc: inc },
          { upsert: true, session, setDefaultsOnInsert: false },
        );
      }
      return rows.length;
    },
    { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
  );
}

export function startQualityWorker() {
  let running = false;
  const tick = async () => {
    if (running || mongoose.connection.readyState !== 1) return;
    running = true;
    try {
      for (let batch = 0; batch < 10; batch++) if ((await compactQuality()) < 500) break;
    } catch {
      console.error('[ResumeQuality] Compaction deferred. Unprocessed receipts retained.');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, 60000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

function weekStart(day: string) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return utcDay(date);
}

// Immutable, independently labelled audit batches have their own stable row ID.
// This accepts only integer aggregates, never a resume, predicted text or reviewer identifiers.
const fields = [
  'name',
  'email',
  'employer',
  'role',
  'employmentType',
  'dates',
  'experience',
  'project',
  'skill',
  'skillEvidence',
  'education',
] as const;
export async function recordAccuracyAudit(batch: {
  id: string;
  day: string;
  parser: string;
  audit: string;
  fields: Record<string, { checked: number; correct: number }>;
  confusion?: {tp:number;fp:number;tn:number;fn:number};
}) {
  if (
    typeof batch.id !== 'string' ||
    typeof batch.day !== 'string' ||
    !batch.fields ||
    Object.keys(batch.fields).some((k) => !fields.includes(k as (typeof fields)[number])) ||
    !/^[a-zA-Z0-9_-]{8,96}$/.test(batch.id) ||
    !/^\d{4}-\d\d-\d\d$/.test(batch.day) ||
    utcDay(new Date(batch.day)) !== batch.day ||
    batch.day > utcDay(new Date()) ||
    ![batch.parser, batch.audit].every(
      (v) => typeof v === 'string' && v.length <= 48 && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v),
    )
  )
    throw Error('Invalid audit dimensions');
  const counts: Counters = { independentAudits: 1 };
  if(batch.confusion){
    for(const key of ['tp','fp','tn','fn'] as const){
      const n=batch.confusion[key];
      if(!Number.isSafeInteger(n)||n<0||n>1e9)throw Error('Invalid audit outcomes');
      increment(counts,'review_'+key,n);
    }
  }
  for (const field of fields) {
    const value = batch.fields[field];
    if (!value) continue;
    const { checked, correct } = value;
    if (
      !Number.isSafeInteger(checked) ||
      checked <= 0 ||
      checked > 1e9 ||
      !Number.isSafeInteger(correct) ||
      correct < 0 ||
      correct > checked
    )
      throw Error('Invalid audit counts');
    increment(counts, 'verifiedChecks', checked);
    increment(counts, 'verifiedCorrect', correct);
    increment(counts, 'verified_' + field, checked);
    increment(counts, 'incorrect_' + field, checked - correct);
  }
  if (!counts.verifiedChecks) throw Error('No audited fields');
  const id = 'audit|' + digest(['audit', batch.id]);
  const { parser, audit, day } = batch;
  try {
    await ResumeDaily.create([{ _id: id, day, parser, audit, counts }], { w: 'majority' });
    return true;
  } catch (err: any) {
    if (err.code === 11000) return false;
    throw err;
  }
}

export async function readQuality() {
  // A snapshot avoids double-counting when a compactor commits between the two reads.
  return mongoose.connection.transaction(
    async (session) => {
      const totals: Counters = {};
      const days = new Map<string, Counters>(),
        weeks = new Map<string, Counters>(),
        months = new Map<string, Counters>();
      const versions = new Map<string, Counters>();
      function include(row: QualityRow) {
        merge(totals, row.counts);
        const add = (map: Map<string, Counters>, key: string) => {
          const c = map.get(key) ?? {};
          merge(c, row.counts);
          map.set(key, c);
        };
        add(days, row.day);
        add(weeks, weekStart(row.day));
        add(months, row.day.slice(0, 7));
        add(versions, row.parser + '|' + row.audit);
      }
      for await (const row of ResumeDaily.find().session(session).lean().cursor()) include(row);
      for await (const row of ResumeReceipt.find({ state: { $in: ['ready', 'pending'] } })
        .session(session)
        .lean()
        .cursor()) {
        include(row.state === 'pending' ? { ...row, counts: { attempts: 1, pending: 1 } } : row);
      }
      const stats = (c: Counters) => ({
        attempts: c.attempts || 0,
        aiCalls: c.aiCalls || 0,
        aiFailures: (c.aiCalls || 0) - (c.aiSuccess || 0),
        pricedCalls: c.pricedCalls || 0,
        reportedUsd: c.pricedCalls ? (c.totalMicroUsd || 0) / 1e6 : null,
        pending: c.pending || 0,
        extracted: c.extracted || 0,
        extractionFailed: c.extractionFailed || 0,
        activated: c.activated || 0,
        parsed: c.parsed || 0,
        uploadErrors: c.uploadErrors || 0,
        identityRejected: c.identityRejected || 0,
        audited: c.audited || 0,
        auditPassed: c.auditPassed || 0,
        auditFlagged: c.auditFlagged || 0,
        checked: c.checked || 0,
        unsupported: c.unsupported || 0,
        reviewNeeded: c.reviewNeeded || 0,
        confirmationItems: c.confirmationItems || 0,
        critical: c.critical || 0,
        unresolvedCritical: c.unresolvedCritical || 0,
        conflicts: c.conflicts || 0,
        providerFallbacks: c.providerFallbacks || 0,
        employmentCorrections: c.employmentCorrections || 0,
        candidateConfirmations:c.candidateConfirmations||0,
        candidateCorrections:c.candidateCorrections||0,
        initialRepairFindings:c.repairAttempts||0,
        recheckedRepairs:c.verifiedRepairs||0,
        informational:c.informational||0,
        recommended:c.recommended||0,
        falsePositives:c.review_fp||0,
        falseNegatives:c.review_fn||0,
        trueNegatives:c.review_tn||0,
        truePositives:c.review_tp||0,
        autoCorrected: (c.duplicateRemoved || 0) + (c.skillsRecovered || 0) + (c.verifiedRepairs || 0),
        duplicateRemoved: c.duplicateRemoved || 0,
        skillsRecovered: c.skillsRecovered || 0,
        elapsedMs: c.elapsedMs || 0,
        meanMs: c.timed ? Math.round((c.elapsedMs || 0) / c.timed) : null,
        independentAudits: c.independentAudits || 0,
        verifiedChecks: c.verifiedChecks || 0,
        verifiedCorrect: c.verifiedCorrect || 0,
        accuracy: c.verifiedChecks ? (100 * (c.verifiedCorrect || 0)) / c.verifiedChecks : null,
      });
      function series(map: Map<string, Counters>) {
        return [...map]
          .sort(([a], [b]) => b.localeCompare(a))
          .map(([period, c]) => ({ period, ...stats(c) }));
      }
      const providers = new Map<string, Counters>();
      const category = (prefix: string) =>
        Object.fromEntries(
          Object.entries(totals)
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, n]) => [key.slice(prefix.length), n]),
        );
      for (const [key, n] of Object.entries(category('ai_'))) {
        const split = key.lastIndexOf('_'),
          id = key.slice(0, split);
        const c = providers.get(id) ?? {};
        c[key.slice(split + 1)] = n;
        providers.set(id, c);
      }
      return {
        ...stats(totals),
        currentParser: PARSER_VERSION,
        currentAudit: AUDIT_VERSION,
        discrepancies: category('field_'),
        patterns: category('pattern_'),
        verifiedFields: Object.entries(category('verified_'))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([field, checked]) => ({
            field,
            checked,
            incorrect: totals['incorrect_' + field] || 0,
          })),
        providers: [...providers]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, c]) => {
            const [provider, hex, phase] = id.split('_');
            return {
              provider,
              model: Buffer.from(hex, 'hex').toString(),
              phase,
              calls: c.calls,
              successful: c.success || 0,
              failures: c.calls - (c.success || 0),
              meanMs: Math.round((c.ms || 0) / c.calls),
              metered: c.metered || 0,
              input: c.hasInput ? c.input || 0 : null,
              output: c.hasOutput ? c.output || 0 : null,
              priced: c.priced || 0,
              costUsd: c.priced ? (c.microUsd || 0) / 1e6 : null,
            };
          }),
        versions: series(versions),
        daily: series(days),
        weekly: series(weeks),
        monthly: series(months),
      };
    },
    { readConcern: { level: 'snapshot' }, readPreference: 'primary' },
  );
}
