import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,sign,verify,type KeyObject} from 'node:crypto';
import {model,Schema} from 'mongoose';
import {z} from 'zod';

const domain=z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const source=z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const feedback=z.array(z.strictObject({source,domain,falsePositive:z.boolean()})).max(10000);
const rules=z.strictObject({version:z.int().positive(),domains:z.array(domain).min(1).max(5000),reviewer:source});
type Bundle=z.infer<typeof rules>;
const bytes=(bundle:Bundle)=>Buffer.from('CyberShield/domain-review/v1\n'+JSON.stringify(rules.parse(bundle)));

export const CyberLearningState = model('CyberLearningState', new Schema({
  key: { type: String, required: true, unique: true },
  highestVersion: { type: Number, default: 0 },
  activeDomains: { type: [String], default: [] },
  pendingDomains: { type: [String], default: [] },
  hasPending: { type: Boolean, default: false },
  lastAction: { type: String, default: 'INIT' },
}, { timestamps: true }));

// The caller authenticates source identities. Never accept source IDs from an untrusted submission.
export function candidates(events:unknown, permitted:ReadonlySet<string>){
  const positives=new Map<string,Set<string>>(), exclusions=new Set<string>();
  for(const row of feedback.parse(events)){
    if(!permitted.has(row.source)) continue;
    if(row.falsePositive){exclusions.add(row.domain);continue}
    const votes=positives.get(row.domain)??new Set<string>();
    votes.add(row.source);positives.set(row.domain,votes);
  }
  return [...positives].filter(([d,v])=>v.size>=2&&!exclusions.has(d)).map(([d])=>d).sort();
}

// Offline operator step. The signing key must remain outside the runtime.
export function signReview(bundle:Bundle, benign:string[], key:KeyObject){
  if(key.asymmetricKeyType!=='ed25519'||key.type!=='private') throw Error('Invalid signing key');
  const reviewed=rules.parse(bundle);
  const exclusions=new Set(z.array(domain).min(1).parse(benign));
  if(reviewed.domains.some(d=>exclusions.has(d))) throw Error('Failed benign benchmark');
  return {bundle:reviewed,signature:sign(null,bytes(reviewed),key).toString('base64')};
}

export class DomainCanary {
  private active=new Set<string>();
  private pending?:Set<string>;
  private highest=0;
  constructor(private readonly trusted:KeyObject){
    if(trusted.type!=='public'||trusted.asymmetricKeyType!=='ed25519') throw Error('Invalid trust anchor');
  }
  stage(update:ReturnType<typeof signReview>){
    const bundle=rules.parse(update.bundle);
    if(this.pending||bundle.version<=this.highest||!verify(null,bytes(bundle),this.trusted,Buffer.from(update.signature,'base64')))
      throw Error('Rejected update');
    this.highest=bundle.version;
    this.pending=new Set(bundle.domains);
  }
  flagged(host:string,canary=false){
    return ((canary&&this.pending)||this.active).has(domain.parse(host));
  }
  monitor(samples:number,falsePositives:number){
    if(!this.pending || !Number.isSafeInteger(samples)||samples<1||!Number.isSafeInteger(falsePositives)||falsePositives<0||falsePositives>samples)
      throw Error('Invalid canary evidence');
    if(falsePositives){this.pending=undefined;return 'ROLLED_BACK'}
    if(samples<100) return 'CONTINUE';
    this.active=this.pending;this.pending=undefined;return 'PROMOTED';
  }
  async persistState(key='default'){
    return CyberLearningState.findOneAndUpdate(
      { key },
      {
        $set: {
          highestVersion: this.highest,
          activeDomains: [...this.active],
          pendingDomains: this.pending ? [...this.pending] : [],
          hasPending: Boolean(this.pending),
          lastAction: this.pending ? 'STAGED' : 'SYNCED',
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }
  async loadState(key='default'){
    const doc = await CyberLearningState.findOne({ key }).lean();
    if (!doc) return;
    this.highest = doc.highestVersion || 0;
    this.active = new Set(doc.activeDomains || []);
    this.pending = doc.hasPending ? new Set(doc.pendingDomains || []) : undefined;
  }
}

export function normalizeThreatAdvisories(
  items: Array<{ id: string; indicator: string; category: string; severity: string }>
) {
  const seen = new Set<string>();
  const normalized: Array<{ id: string; indicator: string; category: string; severity: string }> = [];
  for (const item of items) {
    const cleanInd = item.indicator.trim().toLowerCase();
    const key = `${item.category.toLowerCase()}::${cleanInd}`;
    if (!cleanInd || seen.has(key)) continue;
    seen.add(key);
    normalized.push({ ...item, indicator: cleanInd });
  }
  return normalized;
}

export function anonymizeThreatIndicator(rawText: string, tenantId: string) {
  const scrubbed = rawText
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted-email]')
    .replace(/(\+?\d[\d\s\-()]{7,}\d)/g, '[redacted-phone]');
  const tenantHash = createHash('sha256').update(tenantId).digest('hex').slice(0, 16);
  return { scrubbed, tenantHash };
}

export function generateAndValidateCandidateRule(
  maliciousSamples: string[],
  benignSamples: string[],
  phrase: string
) {
  const cleanPhrase = phrase.trim().toLowerCase();
  if (cleanPhrase.length < 4) throw Error('Candidate phrase too short');
  const falsePositives = benignSamples.filter((b) => b.toLowerCase().includes(cleanPhrase));
  if (falsePositives.length > 0) {
    return { valid: false as const, reason: 'Matched benign sample(s)', falsePositivesCount: falsePositives.length };
  }
  const truePositives = maliciousSamples.filter((m) => m.toLowerCase().includes(cleanPhrase)).length;
  return {
    valid: true as const,
    phrase: cleanPhrase,
    truePositives,
    falsePositivesCount: 0,
  };
}

export function trackDetectionEffectiveness(
  outcomes: Array<{ expectedThreat: boolean; detectedThreat: boolean }>
) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const o of outcomes) {
    if (o.expectedThreat && o.detectedThreat) tp++;
    else if (!o.expectedThreat && o.detectedThreat) fp++;
    else if (o.expectedThreat && !o.detectedThreat) fn++;
    else tn++;
  }
  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : 1;
  const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 1;
  return { tp, fp, fn, tn, precision, recall };
}

let cachedRuleSigningKeys: { publicKey: KeyObject; privateKey: KeyObject } | null = null;

function getRuleSigningKeys(): { publicKey: KeyObject; privateKey: KeyObject } {
  if (cachedRuleSigningKeys) return cachedRuleSigningKeys;
  const envPem = process.env.CYBERSHIELD_RULE_SIGNING_PRIVATE_KEY_PEM;
  if (envPem && envPem.includes('BEGIN PRIVATE KEY')) {
    const privateKey = createPrivateKey(envPem);
    const publicKey = createPublicKey(privateKey);
    cachedRuleSigningKeys = { publicKey, privateKey };
    return cachedRuleSigningKeys;
  }
  const pair = generateKeyPairSync('ed25519');
  cachedRuleSigningKeys = pair;
  return pair;
}

export function getRuleSigningPublicKeySpkiBase64(): string {
  const { publicKey } = getRuleSigningKeys();
  return (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
}

export interface SignedRuleBundle {
  payload: {
    version: number;
    issuedAt: string;
    expiresAt: string;
    activeDomains: string[];
    activeIps: string[];
  };
  canonicalPayload: string;
  signatureBase64: string;
  publicKeySpkiBase64: string;
  algorithm: 'Ed25519';
}

export function signRuleDistributionBundle(input: {
  version: number;
  activeDomains: string[];
  activeIps?: string[];
  ttlSeconds?: number;
}): SignedRuleBundle {
  const { privateKey, publicKey } = getRuleSigningKeys();
  const now = Date.now();
  const ttlMs = Math.max(60, input.ttlSeconds ?? 86400) * 1000;
  const payload = {
    version: input.version,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
    activeDomains: [...input.activeDomains].map((d) => d.trim().toLowerCase()).filter(Boolean).sort(),
    activeIps: [...(input.activeIps ?? [])].map((ip) => ip.trim()).filter(Boolean).sort(),
  };
  const canonicalPayload = `CyberShield/rule-bundle/v1\n${JSON.stringify(payload)}`;
  const signatureBase64 = sign(null, Buffer.from(canonicalPayload, 'utf8'), privateKey).toString('base64');
  const publicKeySpkiBase64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
  return {
    payload,
    canonicalPayload,
    signatureBase64,
    publicKeySpkiBase64,
    algorithm: 'Ed25519',
  };
}

export function verifyRuleDistributionBundle(
  bundle: Pick<SignedRuleBundle, 'payload' | 'signatureBase64'>,
  trustedPublicKeySpkiBase64: string,
  minAcceptedVersion = 0,
  now = new Date(),
): { valid: boolean; reason?: string } {
  if (bundle.payload.version <= minAcceptedVersion) {
    return { valid: false, reason: 'REPLAY_OR_STALE_VERSION' };
  }
  const expiresMs = Date.parse(bundle.payload.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
    return { valid: false, reason: 'EXPIRED_BUNDLE' };
  }
  try {
    const pubKey = createPublicKey({
      key: Buffer.from(trustedPublicKeySpkiBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const canonical = `CyberShield/rule-bundle/v1\n${JSON.stringify(bundle.payload)}`;
    const ok = verify(null, Buffer.from(canonical, 'utf8'), pubKey, Buffer.from(bundle.signatureBase64, 'base64'));
    return ok ? { valid: true } : { valid: false, reason: 'INVALID_SIGNATURE' };
  } catch {
    return { valid: false, reason: 'MALFORMED_KEY_OR_SIGNATURE' };
  }
}

export const CyberLearningScheduler = model(
  'CyberLearningScheduler',
  new Schema(
    {
      key: { type: String, required: true, unique: true },
      enabled: { type: Boolean, default: true },
      intervalMinutes: { type: Number, default: 60 },
      lastRunAt: { type: Date },
      nextRunAt: { type: Date },
      consecutiveFailures: { type: Number, default: 0 },
      lastError: { type: String, default: '' },
      totalRuns: { type: Number, default: 0 },
    },
    { timestamps: true },
  ),
);

export async function runPersistentLearningCycle(input: {
  key?: string;
  feedSource: string;
  commerciallyPermitted: boolean;
  simulateFeedFailure?: boolean;
  feedItems: Array<{ id?: string; indicator: string; category?: string; severity?: string }>;
  benignDataset: string[];
  maliciousValidationDataset?: string[];
}) {
  const key = input.key || 'default';
  if (!input.commerciallyPermitted) {
    return {
      ok: false as const,
      reason: 'FEED_NOT_COMMERCIALLY_PERMITTED',
      preserved: true,
      rolledBack: false,
      activeDomains: [] as string[],
    };
  }

  const existing = await CyberLearningState.findOne({ key }).lean();
  const previousVersion = existing?.highestVersion || 0;
  const previousDomains = existing?.activeDomains || [];

  if (input.simulateFeedFailure) {
    await CyberLearningScheduler.findOneAndUpdate(
      { key },
      {
        $set: { lastRunAt: new Date(), lastError: 'Upstream threat feed unavailable' },
        $inc: { consecutiveFailures: 1, totalRuns: 1 },
      },
      { upsert: true, returnDocument: 'after' },
    );
    await CyberLearningState.findOneAndUpdate(
      { key },
      { $set: { lastAction: 'FEED_FAILED_PRESERVED' } },
      { upsert: true },
    );
    return {
      ok: false as const,
      reason: 'FEED_UNAVAILABLE',
      preserved: true,
      rolledBack: false,
      version: previousVersion,
      activeDomains: previousDomains,
    };
  }

  const normalized = normalizeThreatAdvisories(
    input.feedItems.map((item, idx) => ({
      id: item.id || `adv-${idx + 1}`,
      indicator: item.indicator,
      category: item.category || 'phishing',
      severity: item.severity || 'high',
    })),
  );

  const accepted: string[] = [];
  const rejected: string[] = [];
  const maliciousSamples = input.maliciousValidationDataset?.length
    ? input.maliciousValidationDataset
    : normalized.map((n) => n.indicator);

  for (const item of normalized) {
    const check = generateAndValidateCandidateRule(maliciousSamples, input.benignDataset, item.indicator);
    if (check.valid) accepted.push(item.indicator);
    else rejected.push(item.indicator);
  }

  const mergedDomains = [...new Set([...previousDomains, ...accepted])].sort();
  const outcomes = [
    ...input.benignDataset.map((b) => ({
      expectedThreat: false,
      detectedThreat: mergedDomains.some((d) => b.toLowerCase().includes(d)),
    })),
    ...maliciousSamples.map((m) => ({
      expectedThreat: true,
      detectedThreat: mergedDomains.some((d) => m.toLowerCase().includes(d)),
    })),
  ];
  const effectiveness = trackDetectionEffectiveness(outcomes);

  if (effectiveness.fp > 0) {
    await CyberLearningState.findOneAndUpdate(
      { key },
      { $set: { activeDomains: previousDomains, highestVersion: previousVersion, lastAction: 'ROLLED_BACK' } },
      { upsert: true },
    );
    return {
      ok: false as const,
      reason: 'FALSE_POSITIVE_ROLLBACK',
      preserved: true,
      rolledBack: true,
      version: previousVersion,
      activeDomains: previousDomains,
      accepted,
      rejected,
      effectiveness,
    };
  }

  const nextVersion = previousVersion + 1;
  await CyberLearningState.findOneAndUpdate(
    { key },
    {
      $set: {
        highestVersion: nextVersion,
        activeDomains: mergedDomains,
        pendingDomains: [],
        hasPending: false,
        lastAction: 'PERSISTENT_CYCLE_PROMOTED',
      },
    },
    { upsert: true, returnDocument: 'after' },
  );
  await CyberLearningScheduler.findOneAndUpdate(
    { key },
    {
      $set: {
        lastRunAt: new Date(),
        consecutiveFailures: 0,
        lastError: '',
      },
      $inc: { totalRuns: 1 },
    },
    { upsert: true, returnDocument: 'after' },
  );

  const signedBundle = signRuleDistributionBundle({ version: nextVersion, activeDomains: mergedDomains });
  return {
    ok: true as const,
    preserved: false,
    rolledBack: false,
    version: nextVersion,
    previousVersion,
    accepted,
    rejected,
    activeDomains: mergedDomains,
    effectiveness,
    signedBundle,
  };
}

export async function startCyberLearningScheduler(options: {
  key?: string;
  intervalMs?: number;
  onCycle?: () => Promise<unknown>;
}) {
  const key = options.key || 'default';
  const intervalMs = Math.max(1000, options.intervalMs ?? 3600000);
  await CyberLearningScheduler.findOneAndUpdate(
    { key },
    {
      $set: {
        enabled: true,
        intervalMinutes: Math.max(1, Math.round(intervalMs / 60000)),
        nextRunAt: new Date(Date.now() + intervalMs),
      },
    },
    { upsert: true, returnDocument: 'after' },
  );
  const timer = setInterval(() => {
    if (options.onCycle) {
      void options.onCycle().catch(() => undefined);
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    key,
    intervalMs,
    stop: () => clearInterval(timer),
  };
}
