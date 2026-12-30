import { createHash } from 'node:crypto';

export interface SecurityHeaderFinding {
  controlId: string;
  header: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  issue: string;
  recommendation: string;
}

export interface SecurityHeaderAssessment {
  url: string;
  hostname: string;
  isHttps: boolean;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  passedChecks: string[];
  findings: SecurityHeaderFinding[];
  evaluatedAt: string;
}

export interface SecurityAssessmentOptions {
  ownerAuthorized?: boolean;
  authorizedDomains?: string[];
}

export interface PageIntegrityResult {
  algorithm: 'sha256';
  hash: string;
  byteLength: number;
  intact: boolean;
  defacementDetected: boolean;
  computedAt: string;
}

const DEFAULT_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function isOwnerAuthorizedHost(hostname: string, options?: SecurityAssessmentOptions): boolean {
  if (options?.ownerAuthorized === true) return true;

  const normalized = hostname.toLowerCase();
  if (DEFAULT_LOCAL_HOSTS.has(normalized) || normalized.endsWith('.local')) {
    return true;
  }

  const envDomains = (process.env.CYBER_AUTHORIZED_DOMAINS || '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);

  const allowed = new Set([...envDomains, ...(options?.authorizedDomains || []).map((d) => d.trim().toLowerCase())]);
  for (const domain of allowed) {
    if (normalized === domain || normalized.endsWith(`.${domain}`)) {
      return true;
    }
  }

  return false;
}

function normalizeHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (v !== undefined) {
      out[k.toLowerCase()] = v;
    }
  }
  return out;
}

function getHeaderString(normalized: Record<string, string | string[]>, key: string): string | undefined {
  const val = normalized[key];
  if (val === undefined) return undefined;
  return Array.isArray(val) ? val.join('; ') : val;
}

/**
 * WG-001, WG-004, WG-005, WG-006, WG-011, WG-012, WG-013:
 * Owner-authorized HTTP response security header & TLS evaluator.
 * Never scans unauthorized third-party domains.
 */
export function assessSecurityHeaders(
  headers: Record<string, string | string[] | undefined>,
  url: string,
  options?: SecurityAssessmentOptions,
): SecurityHeaderAssessment {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid target URL for security header assessment');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Unsupported protocol: only http and https URLs are supported');
  }

  if (!isOwnerAuthorizedHost(parsed.hostname, options)) {
    throw new Error(
      `Unauthorized target domain "${parsed.hostname}": WebGuard only evaluates owner-authorized domains`,
    );
  }

  const norm = normalizeHeaders(headers);
  const findings: SecurityHeaderFinding[] = [];
  const passedChecks: string[] = [];
  const isHttps = parsed.protocol === 'https:';

  // WG-001: HTTPS / TLS transport
  if (!isHttps) {
    findings.push({
      controlId: 'WG-001',
      header: 'transport',
      severity: 'critical',
      issue: 'Target URL uses unencrypted HTTP instead of HTTPS/TLS.',
      recommendation: 'Enforce HTTPS with TLS 1.2+ and redirect all HTTP traffic to HTTPS.',
    });
  } else {
    passedChecks.push('HTTPS transport enabled');
  }

  // WG-004: Strict-Transport-Security (HSTS)
  const hsts = getHeaderString(norm, 'strict-transport-security');
  if (!hsts) {
    findings.push({
      controlId: 'WG-004',
      header: 'strict-transport-security',
      severity: isHttps ? 'high' : 'medium',
      issue: 'Missing Strict-Transport-Security (HSTS) header.',
      recommendation: 'Set Strict-Transport-Security: max-age=31536000; includeSubDomains.',
    });
  } else {
    const maxAgeMatch = hsts.match(/max-age\s*=\s*(\d+)/i);
    const maxAge = maxAgeMatch ? Number(maxAgeMatch[1]) : 0;
    if (maxAge < 15552000) {
      findings.push({
        controlId: 'WG-004',
        header: 'strict-transport-security',
        severity: 'medium',
        issue: `Weak HSTS max-age (${maxAge}s; recommended >= 15552000s / 180 days).`,
        recommendation: 'Increase HSTS max-age to at least 31536000 (1 year).',
      });
    } else {
      passedChecks.push('HSTS configured with strong max-age');
    }
  }

  // WG-005: Content-Security-Policy (CSP)
  const csp = getHeaderString(norm, 'content-security-policy');
  if (!csp || !csp.trim()) {
    findings.push({
      controlId: 'WG-005',
      header: 'content-security-policy',
      severity: 'high',
      issue: 'Missing Content-Security-Policy (CSP) header.',
      recommendation: "Define a strict Content-Security-Policy restricting script-src and default-src to 'self'.",
    });
  } else {
    const weakDirectives: string[] = [];
    if (/'unsafe-inline'/i.test(csp)) weakDirectives.push("'unsafe-inline'");
    if (/'unsafe-eval'/i.test(csp)) weakDirectives.push("'unsafe-eval'");
    if (/(?:default-src|script-src)[^;]*\*/i.test(csp)) weakDirectives.push('wildcard (*)');

    if (weakDirectives.length > 0) {
      findings.push({
        controlId: 'WG-005',
        header: 'content-security-policy',
        severity: 'medium',
        issue: `Content-Security-Policy contains unsafe directives: ${weakDirectives.join(', ')}.`,
        recommendation: 'Remove unsafe-inline, unsafe-eval, and wildcard sources from CSP.',
      });
    } else {
      passedChecks.push('Content-Security-Policy configured without unsafe directives');
    }
  }

  // WG-006: X-Frame-Options
  const xfo = getHeaderString(norm, 'x-frame-options');
  if (!xfo) {
    findings.push({
      controlId: 'WG-006',
      header: 'x-frame-options',
      severity: 'medium',
      issue: 'Missing X-Frame-Options header (clickjacking risk).',
      recommendation: 'Set X-Frame-Options: DENY or SAMEORIGIN.',
    });
  } else if (!/^(deny|sameorigin)$/i.test(xfo.trim())) {
    findings.push({
      controlId: 'WG-006',
      header: 'x-frame-options',
      severity: 'medium',
      issue: `Invalid or weak X-Frame-Options value "${xfo.trim()}".`,
      recommendation: 'Set X-Frame-Options to DENY or SAMEORIGIN.',
    });
  } else {
    passedChecks.push(`X-Frame-Options set to ${xfo.trim().toUpperCase()}`);
  }

  // WG-011: X-Content-Type-Options
  const xcto = getHeaderString(norm, 'x-content-type-options');
  if (!xcto || xcto.trim().toLowerCase() !== 'nosniff') {
    findings.push({
      controlId: 'WG-011',
      header: 'x-content-type-options',
      severity: 'medium',
      issue: 'Missing or invalid X-Content-Type-Options header (expected "nosniff").',
      recommendation: 'Set X-Content-Type-Options: nosniff.',
    });
  } else {
    passedChecks.push('X-Content-Type-Options set to nosniff');
  }

  // WG-012 / WG-013: Set-Cookie security flags (Secure, HttpOnly, SameSite)
  const rawSetCookie = norm['set-cookie'];
  if (rawSetCookie !== undefined) {
    const cookies = Array.isArray(rawSetCookie) ? rawSetCookie : [rawSetCookie];
    let allCookiesSecure = true;
    cookies.forEach((cookieStr, idx) => {
      const cookieName = cookieStr.split('=')[0]?.trim() || `cookie#${idx + 1}`;
      const missingFlags: string[] = [];
      if (!/;\s*secure\b/i.test(cookieStr)) missingFlags.push('Secure');
      if (!/;\s*httponly\b/i.test(cookieStr)) missingFlags.push('HttpOnly');
      if (!/;\s*samesite\s*=\s*(strict|lax|none)\b/i.test(cookieStr)) missingFlags.push('SameSite');

      if (missingFlags.length > 0) {
        allCookiesSecure = false;
        findings.push({
          controlId: 'WG-012',
          header: 'set-cookie',
          severity: missingFlags.includes('Secure') || missingFlags.includes('HttpOnly') ? 'high' : 'medium',
          issue: `Cookie "${cookieName}" is missing security flag(s): ${missingFlags.join(', ')}.`,
          recommendation: 'Set Secure, HttpOnly, and SameSite=Lax (or Strict) on session/auth cookies.',
        });
      }
    });
    if (allCookiesSecure && cookies.length > 0) {
      passedChecks.push('Set-Cookie flags (Secure, HttpOnly, SameSite) present');
    }
  }

  let penalty = 0;
  for (const f of findings) {
    if (f.severity === 'critical') penalty += 35;
    else if (f.severity === 'high') penalty += 20;
    else if (f.severity === 'medium') penalty += 10;
    else penalty += 5;
  }
  const score = Math.max(0, 100 - penalty);
  const grade: SecurityHeaderAssessment['grade'] =
    score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';

  return {
    url: parsed.toString(),
    hostname: parsed.hostname,
    isHttps,
    score,
    grade,
    passedChecks,
    findings,
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * WG-014: Computes SHA-256 page integrity hash for defacement monitoring.
 * If baselineHash is provided, compares against it to detect tampering/defacement.
 */
export function computePageIntegrityHash(html: string, baselineHash?: string): PageIntegrityResult {
  const content = typeof html === 'string' ? html : '';
  const buf = Buffer.from(content, 'utf8');
  const hash = createHash('sha256').update(buf).digest('hex');

  const intact = baselineHash ? hash === baselineHash.trim().toLowerCase() : true;
  return {
    algorithm: 'sha256',
    hash,
    byteLength: buf.byteLength,
    intact,
    defacementDetected: !intact,
    computedAt: new Date().toISOString(),
  };
}

/**
 * WG-007, WG-008, WG-009: Zero-cost Cloudflare Free edge protection policy & header verifier.
 * Generates Bot Fight Mode, rate-limiting, and WAF posture recommendations at ₹0 licensing cost.
 */
export function generateCloudflareFreeEdgePolicy(input: {
  domain: string;
  proxiedThroughCloudflare?: boolean;
  headers?: Record<string, string | undefined>;
  authorizedDomains?: string[];
}) {
  const cleanDomain = (input.domain || '').trim().toLowerCase();
  const normalizedHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers || {})) {
    if (typeof v === 'string') normalizedHeaders[k.toLowerCase()] = v;
  }

  const cfRayDetected = Boolean(normalizedHeaders['cf-ray'] || input.proxiedThroughCloudflare);
  const securityHeaders = assessSecurityHeaders(normalizedHeaders, `https://${cleanDomain}`, {
    authorizedDomains: input.authorizedDomains,
  });

  return {
    controlIds: ['WG-007', 'WG-008', 'WG-009'] as const,
    domain: cleanDomain,
    cloudflareFreeEligible: true,
    edgeProxyActive: cfRayDetected,
    recommendedFreeControls: [
      { id: 'WG-007', feature: 'Cloudflare Bot Fight Mode (Free)', action: 'Enable under Security → Bots' },
      { id: 'WG-008', feature: 'Cloudflare Unmetered L3/L4/L7 DDoS Protection (Free)', action: 'Proxy DNS (Orange Cloud)' },
      { id: 'WG-009', feature: 'Cloudflare Free WAF Managed Ruleset + 1 Free Rate-Limiting Rule', action: 'Enable under Security → WAF' },
    ],
    originHeaderScore: securityHeaders.score,
    limitation: cfRayDetected
      ? 'Edge proxy detected; verify Bot Fight Mode and WAF rules in Cloudflare dashboard.'
      : 'Edge DDoS/WAF scrubbing requires proxying domain DNS through Cloudflare Free (Orange Cloud).',
  };
}
