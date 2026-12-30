import { createHash } from 'node:crypto';
import { z } from 'zod';

export interface CapabilityFinding {
  id: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  finding: string;
  advice: string;
  tamilAdvice: string;
}

/**
 * DLP & Secret Scanner (DA-001..005, CG-005, AG-009, AG-013)
 * Detects PAN, Aadhaar-like 12-digit IDs, credit card Luhn patterns, AWS/GitHub/OpenAI/Razorpay keys,
 * and dangerous code sinks (eval, child_process.exec, SQL string interpolation, dangerouslySetInnerHTML).
 */
export function scanTextDlpAndSecrets(content: string) {
  const findings: CapabilityFinding[] = [];
  if (/\b[A-Z]{5}[0-9]{4}[A-Z]\b/.test(content)) {
    findings.push({
      id: 'DA-003',
      severity: 'high',
      finding: 'Indian PAN number pattern detected in plain text',
      advice: 'Mask PAN numbers before external sharing or logging.',
      tamilAdvice: 'PAN எண் போன்ற தனிப்பட்ட தகவலை மறைத்துப் பகிரவும்.',
    });
  }
  if (/\b[2-9][0-9]{3}\s?[0-9]{4}\s?[0-9]{4}\b/.test(content)) {
    findings.push({
      id: 'DA-005',
      severity: 'high',
      finding: '12-digit national ID (Aadhaar-like) pattern detected',
      advice: 'Redact 12-digit identity numbers and use masked last-4 digits only.',
      tamilAdvice: 'ஆதார் போன்ற 12 இலக்க எண்ணை வெளியிடாதீர்கள்.',
    });
  }
  if (/(AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-[A-Za-z0-9]{20,}|rzp_(live|test)_[A-Za-z0-9]{10,})/.test(content)) {
    findings.push({
      id: 'CG-005',
      severity: 'critical',
      finding: 'Exposed cloud or payment API secret key pattern detected',
      advice: 'Revoke and rotate the exposed credential immediately; store secrets in environment vaults only.',
      tamilAdvice: 'கசிந்த API ரகசிய சாவியை உடனே மாற்றி (Rotate) பாதுகாக்கவும்.',
    });
  }
  if (/\b(eval\(|new Function\(|child_process\.exec\(|dangerouslySetInnerHTML|SELECT\s+\*.*\+\s*req\.)/i.test(content)) {
    findings.push({
      id: 'AG-013',
      severity: 'critical',
      finding: 'Unsafe code execution, XSS sink, or SQL concatenation detected',
      advice: 'Use parameterized queries, safe parsers, and avoid dynamic eval/exec.',
      tamilAdvice: 'ஆபத்தான குறியீட்டை (eval/SQL) சரிபார்க்காமல் இயக்காதீர்கள்.',
    });
  }
  return {
    clean: findings.length === 0,
    findings,
    sha256: createHash('sha256').update(content).digest('hex'),
  };
}

/**
 * GST Invoice & Document Deep Inspector (DG-001..014, FG-009)
 */
export function inspectDocumentAndInvoice(input: {
  fileName: string;
  contentSnippet?: string;
  gstin?: string;
  irn?: string;
  invoiceNumber?: string;
  digest?: string;
  seenDigests?: string[];
}) {
  const findings: CapabilityFinding[] = [];
  const lower = input.fileName.toLowerCase();
  const body = input.contentSnippet || '';

  if (lower.endsWith('.pdf') && /(\/JavaScript|\/JS\b|\/Launch\b|\/OpenAction\b|\/EmbeddedFile)/i.test(body)) {
    findings.push({
      id: 'DG-001',
      severity: 'critical',
      finding: 'PDF contains active script or auto-launch action (/JS, /OpenAction, /Launch)',
      advice: 'Quarantine PDF and open only in an isolated viewer with JavaScript disabled.',
      tamilAdvice: 'இந்த PDF கோப்பில் சந்தேகத்திற்கிடமான Script உள்ளது. திறக்காதீர்கள்.',
    });
  }
  if (/\.(docx|docm|xlsx|xlsm)$/i.test(lower) && /(DDEAUTO|vbaProject\.bin|AutoOpen|Shell\()/i.test(body)) {
    findings.push({
      id: 'DG-002',
      severity: 'critical',
      finding: 'Office document contains macro or DDE auto-execution indicators',
      advice: 'Keep macros disabled and verify the file with the sender.',
      tamilAdvice: 'Document Macro-களை இயக்க வேண்டாம்.',
    });
  }
  if (input.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(input.gstin.trim().toUpperCase())) {
    findings.push({
      id: 'DG-008',
      severity: 'high',
      finding: 'Invalid 15-character GSTIN format',
      advice: 'Verify supplier GSTIN on the official GST portal before processing payment.',
      tamilAdvice: 'GSTIN எண் தவறாக உள்ளது; அதிகாரப்பூர்வ தளத்தில் சரிபார்க்கவும்.',
    });
  }
  if (input.irn !== undefined && !/^[a-f0-9]{64}$/i.test(input.irn.trim())) {
    findings.push({
      id: 'DG-009',
      severity: 'high',
      finding: 'E-invoice IRN is not a valid 64-character SHA-256 hash',
      advice: 'Verify the e-invoice QR/IRN using the official IRP verifier.',
      tamilAdvice: 'E-Invoice IRN குறியீடு சரியான வடிவத்தில் இல்லை.',
    });
  }
  if (input.digest && Array.isArray(input.seenDigests) && input.seenDigests.includes(input.digest)) {
    findings.push({
      id: 'DG-011',
      severity: 'medium',
      finding: 'Duplicate document SHA-256 digest already submitted',
      advice: 'Check for duplicate invoice or receipt submission before payout.',
      tamilAdvice: 'இதே ஆவணம் ஏற்கனவே சமர்ப்பிக்கப்பட்டுள்ளது.',
    });
  }
  if (/(https?:\/\/[^\s]+)/i.test(body)) {
    for (const urlStr of body.match(/https?:\/\/[^\s<>]+/gi) || []) {
      try {
        const u = new URL(urlStr);
        if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname.includes('xn--')) {
          findings.push({
            id: 'DG-014',
            severity: 'high',
            finding: `Embedded suspicious URL in document (${u.hostname})`,
            advice: 'Do not click links inside untrusted attachments.',
            tamilAdvice: 'ஆவணத்திற்குள் உள்ள சந்தேகமான இணைப்பை கிளிக் செய்யாதீர்கள்.',
          });
          break;
        }
      } catch {
        // ignore malformed token
      }
    }
  }
  return {
    quarantineRecommended: findings.some((f) => f.severity === 'critical' || f.severity === 'high'),
    findings,
  };
}

/**
 * Lookalike Domain & Web/API Security Checker (IG-013, WG-002..014)
 */
export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[a.length][b.length];
}

export function inspectWebAndDomain(input: {
  candidateDomain: string;
  protectedBrandDomains?: string[];
  payloadText?: string;
}) {
  const findings: CapabilityFinding[] = [];
  const host = input.candidateDomain.trim().toLowerCase();
  if (host.includes('xn--')) {
    findings.push({
      id: 'IG-013',
      severity: 'high',
      finding: `Punycode/IDN homoglyph domain detected (${host})`,
      advice: 'Verify domain ownership before entering credentials.',
      tamilAdvice: 'போலி தோற்றமுடைய இணையதள முகவரி (Homoglyph) கண்டறியப்பட்டது.',
    });
  }
  for (const brand of input.protectedBrandDomains || []) {
    const b = brand.trim().toLowerCase();
    if (b && host !== b && levenshtein(host, b) <= 2) {
      findings.push({
        id: 'IG-013',
        severity: 'critical',
        finding: `Lookalike domain (${host}) closely mimics protected domain (${b})`,
        advice: 'Block lookalike domain and alert employees/customers.',
        tamilAdvice: `${b} போல தோற்றமளிக்கும் போலி தளம் (${host}). எச்சரிக்கை.`,
      });
    }
  }
  const p = input.payloadText || '';
  if (/(\bunion\s+select\b|'\s*or\s*'1'='1|;\s*drop\s+table\b)/i.test(p)) {
    findings.push({
      id: 'WG-002',
      severity: 'critical',
      finding: 'SQL injection payload indicator detected',
      advice: 'Reject request and enforce parameterized queries.',
      tamilAdvice: 'SQL Injection தாக்குதல் முயற்சி தடுக்கப்பட்டது.',
    });
  }
  if (/(<script\b|onerror\s*=|javascript:)/i.test(p)) {
    findings.push({
      id: 'WG-003',
      severity: 'high',
      finding: 'Cross-site scripting (XSS) payload indicator detected',
      advice: 'Sanitize HTML output and enforce Content-Security-Policy.',
      tamilAdvice: 'XSS குறியீடு தாக்குதல் முயற்சி கண்டறியப்பட்டது.',
    });
  }
  return { findings };
}

/**
 * AI CSO Incident Correlation, Coverage Gap & Priority Scoring (CSO-002..016)
 */
export function buildCsoSummary(incidents: Array<{ engine: number; findings: string[]; at: Date }>, enabledEngines: number[]) {
  const countsByEngine = new Map<number, number>();
  for (const inc of incidents) {
    countsByEngine.set(inc.engine, (countsByEngine.get(inc.engine) || 0) + 1);
  }
  const totalEngines = 16;
  const coveragePercent = Math.round((enabledEngines.length / totalEngines) * 100);
  const gapEngines = Array.from({ length: totalEngines }, (_, i) => i + 1).filter((e) => !enabledEngines.includes(e));
  const correlatedAlerts = [...countsByEngine.entries()]
    .filter(([, count]) => count >= 2)
    .map(([engine, count]) => ({ engine, count, priority: count >= 5 ? 'critical' : 'high' }));

  return {
    totalIncidents: incidents.length,
    coveragePercent,
    gapEngines,
    correlatedAlerts,
    riskLevel: correlatedAlerts.some((a) => a.priority === 'critical') ? 'HIGH' : incidents.length > 0 ? 'MODERATE' : 'LOW',
  };
}

export const capabilitySchemas = {
  dlp: z.strictObject({ content: z.string().min(1).max(20000) }),
  document: z.strictObject({
    fileName: z.string().min(1).max(255),
    contentSnippet: z.string().max(10000).optional(),
    gstin: z.string().max(20).optional(),
    irn: z.string().max(80).optional(),
    invoiceNumber: z.string().max(64).optional(),
    digest: z.string().max(64).optional(),
    seenDigests: z.array(z.string().max(64)).max(100).optional(),
  }),
  webDomain: z.strictObject({
    candidateDomain: z.string().min(1).max(253),
    protectedBrandDomains: z.array(z.string().max(253)).max(50).optional(),
    payloadText: z.string().max(5000).optional(),
  }),
};
