import { describe, it, expect } from 'vitest';
import {
  buildCsoSummary,
  inspectDocumentAndInvoice,
  inspectWebAndDomain,
  scanTextDlpAndSecrets,
} from '../services/cyberCapabilities.js';
import {
  anonymizeThreatIndicator,
  generateAndValidateCandidateRule,
  normalizeThreatAdvisories,
  trackDetectionEffectiveness,
} from '../services/cyberLearning.js';

describe('CyberShield Deep Capabilities & Adaptive Learning', () => {
  it('detects PAN, Aadhaar-like IDs, exposed API keys, and unsafe code sinks in DLP scan', () => {
    const res = scanTextDlpAndSecrets(
      'PAN ABCDE1234F, ID 2345 6789 0123, key AKIAIOSFODNN7EXAMPLE, code eval(userInput)'
    );
    expect(res.clean).toBe(false);
    const ids = res.findings.map((f) => f.id);
    expect(ids).toContain('DA-003');
    expect(ids).toContain('DA-005');
    expect(ids).toContain('CG-005');
    expect(ids).toContain('AG-013');
    expect(res.sha256).toHaveLength(64);
  });

  it('inspects malicious PDF/DOCX scripts, invalid GSTIN, invalid IRN, duplicate digest, and embedded IP URLs', () => {
    const pdfRes = inspectDocumentAndInvoice({
      fileName: 'salary_slip.pdf',
      contentSnippet: '/OpenAction /JavaScript http://192.168.1.50/payload',
      gstin: 'BADGST',
      irn: 'not-a-sha256',
      digest: 'abc',
      seenDigests: ['abc'],
    });
    expect(pdfRes.quarantineRecommended).toBe(true);
    const ids = pdfRes.findings.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['DG-001', 'DG-008', 'DG-009', 'DG-011', 'DG-014']));

    const docxRes = inspectDocumentAndInvoice({
      fileName: 'invoice.xlsm',
      contentSnippet: 'DDEAUTO cmd "/c calc"',
    });
    expect(docxRes.findings.some((f) => f.id === 'DG-002')).toBe(true);
  });

  it('detects lookalike homoglyph domains, SQLi, and XSS payloads', () => {
    const res = inspectWebAndDomain({
      candidateDomain: 'workezy.co.im',
      protectedBrandDomains: ['workezzy.co.in'],
      payloadText: "' OR '1'='1 <script>alert(1)</script>",
    });
    const ids = res.findings.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['IG-013', 'WG-002', 'WG-003']));
  });

  it('builds CSO incident correlation and coverage gap report', () => {
    const summary = buildCsoSummary(
      [
        { engine: 1, findings: ['a'], at: new Date() },
        { engine: 1, findings: ['b'], at: new Date() },
      ],
      [1, 2, 3, 4]
    );
    expect(summary.totalIncidents).toBe(2);
    expect(summary.coveragePercent).toBe(25);
    expect(summary.correlatedAlerts).toEqual([{ engine: 1, count: 2, priority: 'high' }]);
    expect(summary.gapEngines).toContain(16);
  });

  it('normalizes advisories, anonymizes PII, validates candidate rules against benign corpus, and tracks precision/recall', () => {
    const norm = normalizeThreatAdvisories([
      { id: '1', indicator: ' HTTPS://BAD.TEST ', category: 'phishing', severity: 'high' },
      { id: '2', indicator: 'https://bad.test', category: 'phishing', severity: 'high' },
    ]);
    expect(norm).toHaveLength(1);

    const anon = anonymizeThreatIndicator('Contact fraud@evil.test or +91 9876543210', 'tenant-123');
    expect(anon.scrubbed).not.toContain('fraud@evil.test');
    expect(anon.scrubbed).not.toContain('9876543210');
    expect(anon.tenantHash).toHaveLength(16);

    const badRule = generateAndValidateCandidateRule(['share otp urgent'], ['never share otp'], 'share otp');
    expect(badRule.valid).toBe(false);

    const goodRule = generateAndValidateCandidateRule(['digital arrest cbi'], ['hello world'], 'digital arrest');
    expect(goodRule.valid).toBe(true);
    expect(goodRule.truePositives).toBe(1);

    const eff = trackDetectionEffectiveness([
      { expectedThreat: true, detectedThreat: true },
      { expectedThreat: false, detectedThreat: false },
    ]);
    expect(eff.precision).toBe(1);
    expect(eff.recall).toBe(1);
  });
});
