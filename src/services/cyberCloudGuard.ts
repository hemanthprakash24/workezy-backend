export interface CloudPostureFinding {
  controlId: string;
  area: 'environment' | 'database' | 'storage' | 'cache' | 'cost_guardrail' | 'identity';
  severity: 'low' | 'medium' | 'high' | 'critical';
  message: string;
}

export interface CloudPostureReport {
  postureScore: number;
  status: 'healthy' | 'needs_attention' | 'critical';
  checks: {
    nodeEnv: string;
    isProduction: boolean;
    mongodbConfigured: boolean;
    mongodbTlsEnforced: boolean;
    storageProvider: string;
    storageEncryptionEnabled: boolean;
    redisConfigured: boolean;
    redisTlsEnforced: boolean;
    freeTierOnly: boolean;
    adminMfaEnforced: boolean;
  };
  findings: CloudPostureFinding[];
  evaluatedAt: string;
}

/**
 * CG-001, CG-002, CG-004, CG-006, CG-007, CG-008, CG-009, CG-011, CG-012:
 * Evaluates configured cloud/database/storage posture without exposing any secret values.
 */
export function evaluateCloudPosture(
  env: Record<string, string | undefined> = process.env,
): CloudPostureReport {
  const findings: CloudPostureFinding[] = [];

  const nodeEnv = (env.NODE_ENV || 'unset').trim().toLowerCase();
  const isProduction = nodeEnv === 'production';

  if (!isProduction) {
    findings.push({
      controlId: 'CG-001',
      area: 'environment',
      severity: 'medium',
      message: `NODE_ENV is "${nodeEnv}" rather than "production"; production hardening may not be active.`,
    });
  }

  // MongoDB URI TLS / non-SRV check (never log or return the URI itself)
  const mongoUri = (env.MONGODB_URI || '').trim();
  const mongodbConfigured = mongoUri.length > 0;
  let mongodbTlsEnforced = false;

  if (!mongodbConfigured) {
    findings.push({
      controlId: 'CG-002',
      area: 'database',
      severity: 'high',
      message: 'MONGODB_URI is not configured.',
    });
  } else {
    const lowerMongo = mongoUri.toLowerCase();
    const isSrv = lowerMongo.startsWith('mongodb+srv://');
    const explicitTlsTrue = /[?&](tls|ssl)=true\b/.test(lowerMongo);
    const explicitTlsFalse = /[?&](tls|ssl)=false\b/.test(lowerMongo);
    const invalidCertsAllowed = /[?&](tlsallowinvalidcertificates|ssl_cert_reqs=none)=true\b/.test(lowerMongo);

    if (explicitTlsFalse) {
      findings.push({
        controlId: 'CG-004',
        area: 'database',
        severity: 'critical',
        message: 'MONGODB_URI explicitly disables TLS/SSL.',
      });
    } else if (!isSrv && !explicitTlsTrue) {
      findings.push({
        controlId: 'CG-004',
        area: 'database',
        severity: 'high',
        message: 'Non-SRV MONGODB_URI does not enforce TLS (missing tls=true or ssl=true).',
      });
    } else if (invalidCertsAllowed) {
      findings.push({
        controlId: 'CG-004',
        area: 'database',
        severity: 'high',
        message: 'MONGODB_URI allows invalid TLS certificates.',
      });
    } else {
      mongodbTlsEnforced = true;
    }
  }

  // Storage provider & B2 encryption check (never expose bucket keys)
  const storageProvider = (env.STORAGE_PROVIDER || 'unset').trim().toLowerCase();
  const b2EncryptionFlag = (
    env.B2_ENCRYPTION_ENABLED ||
    env.STORAGE_ENCRYPTION ||
    env.B2_SSE_ENABLED ||
    ''
  )
    .trim()
    .toLowerCase();
  const storageEncryptionEnabled =
    b2EncryptionFlag === 'true' ||
    b2EncryptionFlag === 'aes256' ||
    b2EncryptionFlag === 'sse-b2' ||
    b2EncryptionFlag === 'kms';

  if (storageProvider === 'unset' || (isProduction && storageProvider === 'local')) {
    findings.push({
      controlId: 'CG-006',
      area: 'storage',
      severity: 'medium',
      message: `STORAGE_PROVIDER is "${storageProvider}"; encrypted object storage (e.g. Backblaze B2) is recommended.`,
    });
  } else if ((storageProvider === 'b2' || storageProvider === 'backblaze') && !storageEncryptionEnabled) {
    findings.push({
      controlId: 'CG-007',
      area: 'storage',
      severity: 'high',
      message: 'Backblaze B2 storage is configured without server-side encryption enabled.',
    });
  }

  // Redis URL TLS check (never expose connection string or password)
  const redisUrl = (env.REDIS_URL || '').trim();
  const redisConfigured = redisUrl.length > 0;
  let redisTlsEnforced = false;

  if (!redisConfigured) {
    findings.push({
      controlId: 'CG-008',
      area: 'cache',
      severity: 'low',
      message: 'REDIS_URL is not configured.',
    });
  } else {
    const lowerRedis = redisUrl.toLowerCase();
    if (lowerRedis.startsWith('rediss://') || /[?&]tls=true\b/.test(lowerRedis)) {
      redisTlsEnforced = true;
    } else {
      findings.push({
        controlId: 'CG-009',
        area: 'cache',
        severity: isProduction ? 'high' : 'medium',
        message: 'REDIS_URL does not use TLS (expected rediss:// or tls=true).',
      });
    }
  }

  // FREE_TIER_ONLY guardrail check
  const freeTierRaw = (env.FREE_TIER_ONLY || '').trim().toLowerCase();
  const freeTierOnly = freeTierRaw === 'true';
  if (freeTierRaw === '') {
    findings.push({
      controlId: 'CG-011',
      area: 'cost_guardrail',
      severity: 'low',
      message: 'FREE_TIER_ONLY flag is unset; cloud spend/tier guardrail is not explicitly declared.',
    });
  }

  // Admin MFA flag check
  const adminMfaEnforced =
    (env.ADMIN_MFA_ENABLED || '').trim().toLowerCase() === 'true' ||
    (env.REQUIRE_ADMIN_MFA || '').trim().toLowerCase() === 'true' ||
    (env.CYBER_ADMIN_MFA_REQUIRED || '').trim().toLowerCase() === 'true';

  if (!adminMfaEnforced) {
    findings.push({
      controlId: 'CG-012',
      area: 'identity',
      severity: 'critical',
      message: 'Admin MFA enforcement flag is disabled or unset.',
    });
  }

  let penalty = 0;
  for (const f of findings) {
    if (f.severity === 'critical') penalty += 30;
    else if (f.severity === 'high') penalty += 20;
    else if (f.severity === 'medium') penalty += 10;
    else penalty += 5;
  }
  const postureScore = Math.max(0, 100 - penalty);
  const status: CloudPostureReport['status'] =
    findings.some((f) => f.severity === 'critical') || postureScore < 50
      ? 'critical'
      : findings.length > 0
        ? 'needs_attention'
        : 'healthy';

  return {
    postureScore,
    status,
    checks: {
      nodeEnv,
      isProduction,
      mongodbConfigured,
      mongodbTlsEnforced,
      storageProvider,
      storageEncryptionEnabled,
      redisConfigured,
      redisTlsEnforced,
      freeTierOnly,
      adminMfaEnforced,
    },
    findings,
    evaluatedAt: new Date().toISOString(),
  };
}
