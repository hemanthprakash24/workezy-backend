import {createHash,sign,verify,type KeyObject} from 'node:crypto';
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
      { upsert: true, new: true }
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
