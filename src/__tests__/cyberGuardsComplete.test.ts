import { describe, it, expect } from 'vitest';
import {
  verifyDocumentSignatureStructure,
  verifyEInvoiceQrPayload,
  analyzeDocumentFraudRisk,
} from '../services/cyberDocumentGuard.js';
import {
  assessSecurityHeaders,
  computePageIntegrityHash,
} from '../services/cyberWebGuard.js';
import { evaluateCloudPosture } from '../services/cyberCloudGuard.js';

function toBase64Url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

describe('cyberDocumentGuard', () => {
  describe('verifyDocumentSignatureStructure (DG-007)', () => {
    it('accepts structurally valid XML digital signature without claiming CA trust', () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
        <Invoice>
          <ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
            <ds:SignedInfo>
              <ds:Reference URI=""><ds:DigestValue>abc123digest==</ds:DigestValue></ds:Reference>
            </ds:SignedInfo>
            <ds:SignatureValue>xyz789sig==</ds:SignatureValue>
            <ds:KeyInfo><ds:X509Data><ds:X509Certificate>MIIBIjANBg==</ds:X509Certificate></ds:X509Data></ds:KeyInfo>
          </ds:Signature>
        </Invoice>`;
      const res = verifyDocumentSignatureStructure(xml);
      expect(res.format).toBe('xml');
      expect(res.hasSignature).toBe(true);
      expect(res.structuralIntegrityValid).toBe(true);
      expect(res.caTrustVerified).toBe(false);
      expect(res.verificationScope).toBe('structural_only_not_ca_trusted');
      expect(res.issues).toEqual([]);
    });

    it('flags tampered/incomplete XML signature', () => {
      const tamperedXml = `<Invoice><Signature><SignedInfo></SignedInfo><SignatureValue>  </SignatureValue></Signature></Invoice>`;
      const res = verifyDocumentSignatureStructure(tamperedXml);
      expect(res.format).toBe('xml');
      expect(res.hasSignature).toBe(true);
      expect(res.structuralIntegrityValid).toBe(false);
      expect(res.caTrustVerified).toBe(false);
      expect(res.issues.length).toBeGreaterThanOrEqual(2);
    });

    it('accepts structurally valid PDF signature markers without claiming CA trust', () => {
      const pdf = `%PDF-1.7
        1 0 obj << /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached
        /ByteRange [0 1200 2800 450]
        /Contents <308205a106092a864886f70d010702a0820592> >> endobj`;
      const res = verifyDocumentSignatureStructure(pdf);
      expect(res.format).toBe('pdf');
      expect(res.hasSignature).toBe(true);
      expect(res.structuralIntegrityValid).toBe(true);
      expect(res.caTrustVerified).toBe(false);
      expect(res.issues).toEqual([]);
    });

    it('flags zeroed-out or malformed PDF /ByteRange and /Contents', () => {
      const badPdf = `%PDF-1.7
        1 0 obj << /Type /Sig /ByteRange [0 100 50 10] /Contents <0000000000000000> >> endobj`;
      const res = verifyDocumentSignatureStructure(badPdf);
      expect(res.format).toBe('pdf');
      expect(res.hasSignature).toBe(true);
      expect(res.structuralIntegrityValid).toBe(false);
      expect(res.issues.some((i) => i.includes('ByteRange'))).toBe(true);
      expect(res.issues.some((i) => i.includes('all-zero'))).toBe(true);
    });
  });

  describe('verifyEInvoiceQrPayload (DG-009)', () => {
    const validIrn = 'a'.repeat(64);
    const validGstin = '29ABCDE1234F1Z5';

    it('validates a well-formed non-expired e-invoice JWT without claiming live GSTN verification', () => {
      const futureExp = Math.floor(Date.now() / 1000) + 3600;
      const header = toBase64Url({ alg: 'RS256', typ: 'JWT' });
      const payload = toBase64Url({
        exp: futureExp,
        data: JSON.stringify({
          Irn: validIrn,
          DocNo: 'INV-2026-0042',
          SellerGstin: validGstin,
          DocDt: '30/12/2026',
          TotInvVal: 11800,
        }),
      });
      const jwt = `${header}.${payload}.mockSignatureSegment`;

      const res = verifyEInvoiceQrPayload(jwt);
      expect(res.format).toBe('jwt');
      expect(res.validStructure).toBe(true);
      expect(res.liveGstnVerified).toBe(false);
      expect(res.verificationScope).toBe('offline_structural_only_no_gstn_api');
      expect(res.expired).toBe(false);
      expect(res.irnValid).toBe(true);
      expect(res.gstinValid).toBe(true);
      expect(res.docNoPresent).toBe(true);
      expect(res.extracted.sellerGstin).toBe(validGstin);
    });

    it('flags expired JWT, invalid GSTIN, and unsigned alg=none', () => {
      const pastExp = Math.floor(Date.now() / 1000) - 3600;
      const header = toBase64Url({ alg: 'none', typ: 'JWT' });
      const payload = toBase64Url({
        exp: pastExp,
        Irn: 'short-irn',
        DocNo: '',
        SellerGstin: 'INVALIDGSTIN',
      });
      const jwt = `${header}.${payload}.`;

      const res = verifyEInvoiceQrPayload(jwt);
      expect(res.validStructure).toBe(false);
      expect(res.expired).toBe(true);
      expect(res.irnValid).toBe(false);
      expect(res.gstinValid).toBe(false);
      expect(res.docNoPresent).toBe(false);
      expect(res.issues.some((i) => i.includes('alg=none'))).toBe(true);
      expect(res.issues.some((i) => i.includes('expired'))).toBe(true);
    });

    it('supports valid JSON QR payload and flags malformed input', () => {
      const jsonOk = JSON.stringify({
        Irn: validIrn,
        DocNo: 'INV-99',
        SellerGstin: validGstin,
      });
      expect(verifyEInvoiceQrPayload(jsonOk).validStructure).toBe(true);
      expect(verifyEInvoiceQrPayload('{bad-json').validStructure).toBe(false);
    });
  });

  describe('analyzeDocumentFraudRisk (DG-012)', () => {
    it('returns low risk for a clean, mathematically consistent invoice', () => {
      const clean = `
        Tax Invoice #INV-1001
        Taxable Value: ₹10,000.00
        CGST @9%: ₹900.00
        SGST @9%: ₹900.00
        Grand Total: ₹11,800.00
      `;
      const res = analyzeDocumentFraudRisk(clean);
      expect(res.riskLevel).toBe('low');
      expect(res.riskScore).toBe(0);
      expect(res.obfuscationDetected).toBe(false);
      expect(res.taxMismatchDetected).toBe(false);
      expect(res.bankChangeInstructionDetected).toBe(false);
      expect(res.findings).toEqual([]);
    });

    it('detects tax/total mismatch, zero-width/bidi obfuscation, and urgent bank account change', () => {
      const malicious = `
        Taxable Value: ₹10,000.00
        GST @18%: ₹1,800.00
        Grand Total: ₹19,500.00
        \u200BPlease note: URGENT - our bank account has been updated effective immediately.
        Do not pay to our old account; remit to new beneficiary account 9988776655.
      `;
      const res = analyzeDocumentFraudRisk(malicious);
      expect(res.obfuscationDetected).toBe(true);
      expect(res.taxMismatchDetected).toBe(true);
      expect(res.bankChangeInstructionDetected).toBe(true);
      expect(res.riskLevel).toBe('critical');
      expect(res.riskScore).toBeGreaterThanOrEqual(70);
    });
  });
});

describe('cyberWebGuard', () => {
  it('scores a fully hardened owner-authorized HTTPS response as Grade A', () => {
    const res = assessSecurityHeaders(
      {
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'",
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Set-Cookie': 'sid=abc; Secure; HttpOnly; SameSite=Strict',
      },
      'https://app.workezy.in/login',
      { authorizedDomains: ['workezy.in'] },
    );
    expect(res.isHttps).toBe(true);
    expect(res.score).toBe(100);
    expect(res.grade).toBe('A');
    expect(res.findings).toEqual([]);
  });

  it('flags missing/weak security headers, insecure HTTP, and weak cookies on localhost', () => {
    const res = assessSecurityHeaders(
      {
        'Content-Security-Policy': "default-src *; script-src 'unsafe-inline'",
        'Set-Cookie': 'session=xyz; Path=/',
      },
      'http://localhost:3000/api',
    );
    expect(res.isHttps).toBe(false);
    expect(res.grade).toBe('F');
    expect(res.findings.some((f) => f.controlId === 'WG-001')).toBe(true);
    expect(res.findings.some((f) => f.controlId === 'WG-004')).toBe(true);
    expect(res.findings.some((f) => f.controlId === 'WG-005')).toBe(true);
    expect(res.findings.some((f) => f.controlId === 'WG-006')).toBe(true);
    expect(res.findings.some((f) => f.controlId === 'WG-011')).toBe(true);
    expect(res.findings.some((f) => f.controlId === 'WG-012')).toBe(true);
  });

  it('refuses to scan unauthorized third-party domains', () => {
    expect(() =>
      assessSecurityHeaders({ 'x-content-type-options': 'nosniff' }, 'https://third-party-target.example/'),
    ).toThrow(/Unauthorized target domain/i);
  });

  it('computes SHA-256 page integrity hash and detects defacement', () => {
    const originalHtml = '<html><body><h1>Workezy</h1></body></html>';
    const baseline = computePageIntegrityHash(originalHtml);
    expect(baseline.algorithm).toBe('sha256');
    expect(baseline.intact).toBe(true);
    expect(baseline.defacementDetected).toBe(false);

    const sameCheck = computePageIntegrityHash(originalHtml, baseline.hash);
    expect(sameCheck.intact).toBe(true);
    expect(sameCheck.defacementDetected).toBe(false);

    const defaced = computePageIntegrityHash(
      '<html><body><h1>Hacked!</h1></body></html>',
      baseline.hash,
    );
    expect(defaced.intact).toBe(false);
    expect(defaced.defacementDetected).toBe(true);
  });
});

describe('cyberCloudGuard', () => {
  it('reports healthy posture when production, TLS, B2 encryption, and admin MFA are enabled without leaking secrets', () => {
    const secretMongo = 'mongodb+srv://adminUser:SuperSecretPass123@cluster0.example.mongodb.net/workezy';
    const secretRedis = 'rediss://:RedisSecretToken999@redis.example.com:6380';
    const report = evaluateCloudPosture({
      NODE_ENV: 'production',
      MONGODB_URI: secretMongo,
      STORAGE_PROVIDER: 'b2',
      B2_ENCRYPTION_ENABLED: 'true',
      REDIS_URL: secretRedis,
      FREE_TIER_ONLY: 'true',
      ADMIN_MFA_ENABLED: 'true',
    });

    expect(report.status).toBe('healthy');
    expect(report.postureScore).toBe(100);
    expect(report.findings).toEqual([]);
    expect(report.checks.mongodbTlsEnforced).toBe(true);
    expect(report.checks.redisTlsEnforced).toBe(true);
    expect(report.checks.storageEncryptionEnabled).toBe(true);
    expect(report.checks.adminMfaEnforced).toBe(true);

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('SuperSecretPass123');
    expect(serialized).not.toContain('RedisSecretToken999');
    expect(serialized).not.toContain('mongodb+srv://');
    expect(serialized).not.toContain('rediss://');
  });

  it('flags non-SRV MongoDB without TLS, unencrypted Redis, unencrypted B2, and missing admin MFA', () => {
    const report = evaluateCloudPosture({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://user:secretPwd@db.internal:27017/workezy',
      STORAGE_PROVIDER: 'b2',
      B2_ENCRYPTION_ENABLED: 'false',
      REDIS_URL: 'redis://:redisPwd@cache.internal:6379',
      ADMIN_MFA_ENABLED: 'false',
    });

    expect(report.status).toBe('critical');
    expect(report.checks.mongodbTlsEnforced).toBe(false);
    expect(report.checks.redisTlsEnforced).toBe(false);
    expect(report.checks.storageEncryptionEnabled).toBe(false);
    expect(report.checks.adminMfaEnforced).toBe(false);
    expect(report.findings.some((f) => f.controlId === 'CG-004')).toBe(true);
    expect(report.findings.some((f) => f.controlId === 'CG-007')).toBe(true);
    expect(report.findings.some((f) => f.controlId === 'CG-009')).toBe(true);
    expect(report.findings.some((f) => f.controlId === 'CG-012')).toBe(true);

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('secretPwd');
    expect(serialized).not.toContain('redisPwd');
  });
});
