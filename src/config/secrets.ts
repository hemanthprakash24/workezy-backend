const DEV_FALLBACKS = {
  JWT_SECRET: 'workessy_super_secure_jwt_secret_key_2026_production',
  RAZORPAY_KEY_ID: 'rzp_test_workessy_demo',
  RAZORPAY_KEY_SECRET: 'workessy_test_secret',
  RAZORPAY_WEBHOOK_SECRET: 'workessy_webhook_secret',
} as const;

export type RuntimeEnvironment = 'production' | 'staging' | 'development' | 'test';

export function getTargetEnvironment(): RuntimeEnvironment {
  const appEnv = process.env.APP_ENV?.trim().toLowerCase();
  const nodeEnv = process.env.NODE_ENV?.trim().toLowerCase();

  if (appEnv === 'staging' || nodeEnv === 'staging') return 'staging';
  if (appEnv === 'production' || nodeEnv === 'production') return 'production';
  if (nodeEnv === 'test') return 'test';
  return 'development';
}

export function isStrictEnvironment(): boolean {
  const env = getTargetEnvironment();
  return env === 'production' || env === 'staging';
}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (isStrictEnvironment()) {
    if (!secret || secret === DEV_FALLBACKS.JWT_SECRET || secret.length < 16) {
      throw new Error(`[Security] Fatal: A strong JWT_SECRET (>= 16 chars, non-default) is required in ${getTargetEnvironment()}.`);
    }
    return secret;
  }
  return secret || DEV_FALLBACKS.JWT_SECRET;
}

export function getRazorpayKeyId(): string {
  const env = getTargetEnvironment();
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  if (env === 'production') {
    if (!keyId || keyId === DEV_FALLBACKS.RAZORPAY_KEY_ID || !keyId.startsWith('rzp_live_')) {
      throw new Error('[Payment] Fatal: Production requires a live RAZORPAY_KEY_ID (rzp_live_*); test/demo credentials are forbidden.');
    }
    return keyId;
  }
  if (env === 'staging') {
    if (!keyId || keyId === DEV_FALLBACKS.RAZORPAY_KEY_ID || !keyId.startsWith('rzp_test_')) {
      throw new Error('[Payment] Fatal: Staging requires a test RAZORPAY_KEY_ID (rzp_test_*); live credentials are forbidden.');
    }
    return keyId;
  }
  return keyId || DEV_FALLBACKS.RAZORPAY_KEY_ID;
}

export function getRazorpayKeySecret(): string {
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (isStrictEnvironment()) {
    if (!secret || secret === DEV_FALLBACKS.RAZORPAY_KEY_SECRET) {
      throw new Error(`[Payment] Fatal: RAZORPAY_KEY_SECRET is required in ${getTargetEnvironment()} and cannot use test fallback.`);
    }
    return secret;
  }
  return secret || DEV_FALLBACKS.RAZORPAY_KEY_SECRET;
}

export function getRazorpayWebhookSecret(): string {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (isStrictEnvironment()) {
    if (!secret || secret === DEV_FALLBACKS.RAZORPAY_WEBHOOK_SECRET) {
      throw new Error(`[Payment] Fatal: RAZORPAY_WEBHOOK_SECRET is required in ${getTargetEnvironment()} and cannot use fallback secret.`);
    }
    return secret;
  }
  return secret || DEV_FALLBACKS.RAZORPAY_WEBHOOK_SECRET;
}

/**
 * Validates all mandatory environment secrets, database separation, storage, queue,
 * and delivery isolation at server startup. Fails closed in production and staging.
 */
export function validateProductionConfig(): void {
  const env = getTargetEnvironment();
  if (env !== 'production' && env !== 'staging') return;

  const errors: string[] = [];

  const check = (fn: () => unknown) => {
    try {
      fn();
    } catch (err: any) {
      errors.push(err.message);
    }
  };

  // Detect contradictory NODE_ENV vs APP_ENV
  if (process.env.APP_ENV && process.env.NODE_ENV && process.env.APP_ENV !== process.env.NODE_ENV) {
    if (!(process.env.APP_ENV === 'staging' && process.env.NODE_ENV === 'production')) {
      errors.push(`[Env] Fatal: Contradictory APP_ENV='${process.env.APP_ENV}' and NODE_ENV='${process.env.NODE_ENV}'.`);
    }
  }
  if (process.env.EXPECTED_ENV && process.env.EXPECTED_ENV.toLowerCase() !== env) {
    errors.push(`[Env] Fatal: EXPECTED_ENV='${process.env.EXPECTED_ENV}' does not match active environment '${env}'.`);
  }

  check(getJwtSecret);
  check(getRazorpayKeyId);
  check(getRazorpayKeySecret);
  check(getRazorpayWebhookSecret);

  // MongoDB strict separation
  const mongoUri = process.env.MONGODB_URI?.trim();
  const dbName = process.env.MONGODB_DB_NAME?.trim();

  if (!mongoUri) {
    errors.push(`[Database] Fatal: MONGODB_URI is required in ${env}.`);
  } else if (/127\.0\.0\.1|localhost/i.test(mongoUri)) {
    errors.push(`[Database] Fatal: ${env} MONGODB_URI cannot point to localhost/127.0.0.1.`);
  }

  if (!dbName) {
    errors.push(`[Database] Fatal: Explicit MONGODB_DB_NAME is required in ${env} to guarantee environment isolation.`);
  } else if (env === 'production') {
    if (/(?:staging|test|dev)/i.test(dbName) || (mongoUri && /\/(?:staging|test|dev)(?:\?|$)/i.test(mongoUri))) {
      errors.push(`[Database] Fatal: Production MONGODB_DB_NAME ('${dbName}') must be separated from staging/test/dev databases.`);
    }
    if (process.env.STAGING_DB_NAME && process.env.STAGING_DB_NAME === dbName) {
      errors.push(`[Database] Fatal: Production MONGODB_DB_NAME matches STAGING_DB_NAME ('${dbName}').`);
    }
  } else if (env === 'staging') {
    if (dbName === 'workessy' || /(?:^|_)prod(?:uction)?(?:$|_)/i.test(dbName) || (mongoUri && /\/workessy(?:\?|$)/i.test(mongoUri))) {
      errors.push(`[Database] Fatal: Staging MONGODB_DB_NAME ('${dbName}') cannot target production database.`);
    }
    if (process.env.PRODUCTION_DB_NAME && process.env.PRODUCTION_DB_NAME === dbName) {
      errors.push(`[Database] Fatal: Staging MONGODB_DB_NAME matches PRODUCTION_DB_NAME ('${dbName}').`);
    }
    if (process.env.PRODUCTION_MONGODB_URI && mongoUri && process.env.PRODUCTION_MONGODB_URI === mongoUri) {
      errors.push('[Database] Fatal: Staging MONGODB_URI cannot match PRODUCTION_MONGODB_URI.');
    }
  }

  // CORS
  if (!process.env.FRONTEND_URL?.trim() && !process.env.ALLOWED_ORIGINS?.trim()) {
    errors.push(`[CORS] Fatal: FRONTEND_URL or ALLOWED_ORIGINS must be configured in ${env}.`);
  }

  // Object Storage separation (Backblaze B2 or AWS S3)
  const storageProvider = (process.env.STORAGE_PROVIDER || process.env.STORAGE_TYPE || '').trim().toLowerCase();
  const s3Bucket = process.env.AWS_S3_BUCKET?.trim();
  const b2Bucket = process.env.B2_BUCKET_NAME?.trim();
  const activeBucket = storageProvider === 'b2' ? b2Bucket : (s3Bucket || b2Bucket);

  if (process.env.PERSISTENT_STORAGE_ALLOWED !== 'true') {
    if (storageProvider === 'b2') {
      if (!b2Bucket || !process.env.B2_KEY_ID?.trim() || !process.env.B2_APPLICATION_KEY?.trim() || !process.env.B2_ENDPOINT?.trim() || !process.env.B2_REGION?.trim()) {
        errors.push(`[Storage] Fatal: Backblaze B2 object storage (B2_BUCKET_NAME, B2_KEY_ID, B2_APPLICATION_KEY, B2_ENDPOINT, B2_REGION) is required in ${env}.`);
      } else if (env === 'production' && /(?:staging|test|dev)/i.test(b2Bucket)) {
        errors.push(`[Storage] Fatal: Production B2_BUCKET_NAME ('${b2Bucket}') cannot reference staging/test/dev.`);
      } else if (env === 'staging' && /(?:^|-)prod(?:uction)?(?:-|$)/i.test(b2Bucket)) {
        errors.push(`[Storage] Fatal: Staging B2_BUCKET_NAME ('${b2Bucket}') cannot reference production.`);
      }
    } else if (storageProvider === 's3') {
      if (!s3Bucket || !process.env.AWS_ACCESS_KEY_ID?.trim() || !process.env.AWS_SECRET_ACCESS_KEY?.trim()) {
        errors.push(`[Storage] Fatal: AWS S3 object storage (STORAGE_TYPE=s3, AWS_S3_BUCKET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY) is required in ${env}.`);
      } else if (env === 'production' && /(?:staging|test|dev)/i.test(s3Bucket)) {
        errors.push(`[Storage] Fatal: Production AWS_S3_BUCKET ('${s3Bucket}') cannot reference staging/test/dev.`);
      } else if (env === 'staging' && /(?:^|-)prod(?:uction)?(?:-|$)/i.test(s3Bucket)) {
        errors.push(`[Storage] Fatal: Staging AWS_S3_BUCKET ('${s3Bucket}') cannot reference production.`);
      }
      if (env === 'staging' && process.env.PRODUCTION_S3_BUCKET && s3Bucket === process.env.PRODUCTION_S3_BUCKET) {
        errors.push('[Storage] Fatal: Staging AWS_S3_BUCKET cannot match PRODUCTION_S3_BUCKET.');
      }
    } else {
      errors.push(`[Storage] Fatal: Durable object storage (STORAGE_PROVIDER=b2 or STORAGE_TYPE=s3) is required in ${env}.`);
    }
    if (env === 'staging' && activeBucket && process.env.PRODUCTION_S3_BUCKET && activeBucket === process.env.PRODUCTION_S3_BUCKET) {
      errors.push('[Storage] Fatal: Staging storage bucket cannot match PRODUCTION_S3_BUCKET.');
    }
  }

  // Email/SMS separation
  const hasSmtp = Boolean(
    process.env.SMTP_HOST?.trim() &&
    process.env.SMTP_USER?.trim() &&
    process.env.SMTP_PASS?.trim()
  );
  const hasEmailProvider = Boolean(
    process.env.RESEND_API_KEY?.trim() ||
    process.env.SENDGRID_API_KEY?.trim() ||
    process.env.EMAIL_WEBHOOK_URL?.trim() ||
    hasSmtp
  );
  const hasFromAddress = Boolean(
    process.env.EMAIL_FROM?.trim() ||
    (hasSmtp && process.env.SMTP_USER?.trim())
  );
  if (env === 'production' && (!hasEmailProvider || !hasFromAddress)) {
    errors.push('[Delivery] Fatal: Production requires an email provider (RESEND_API_KEY, SENDGRID_API_KEY, EMAIL_WEBHOOK_URL, or SMTP_HOST/SMTP_USER/SMTP_PASS) and EMAIL_FROM.');
  }
  if (env === 'staging' && hasEmailProvider && process.env.EMAIL_SANDBOX_MODE !== 'true' && !process.env.STAGING_EMAIL_ALLOWLIST?.trim()) {
    errors.push('[Delivery] Fatal: Staging with live email credentials requires EMAIL_SANDBOX_MODE=true or STAGING_EMAIL_ALLOWLIST to prevent emailing real users.');
  }

  // Upstash Redis REST validation & isolation
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (upstashUrl || upstashToken) {
    if (!upstashUrl || !upstashUrl.startsWith('https://')) {
      errors.push(`[Redis] Fatal: UPSTASH_REDIS_REST_URL must be a valid https:// URL in ${env}.`);
    }
    if (!upstashToken) {
      errors.push(`[Redis] Fatal: UPSTASH_REDIS_REST_TOKEN is required when UPSTASH_REDIS_REST_URL is set in ${env}.`);
    }
    if (env === 'staging' && process.env.PRODUCTION_UPSTASH_REST_URL && upstashUrl === process.env.PRODUCTION_UPSTASH_REST_URL.trim()) {
      errors.push('[Redis] Fatal: Staging UPSTASH_REDIS_REST_URL cannot match PRODUCTION_UPSTASH_REST_URL.');
    }
  }

  if (errors.length > 0) {
    throw new Error(`${env.toUpperCase()} configuration validation failed:\n - ${errors.join('\n - ')}`);
  }
}

export const validateEnvironmentConfig = validateProductionConfig;

export function printSafeEnvironmentDiagnostics(): void {
  const env = getTargetEnvironment();
  const storageProvider = (process.env.STORAGE_PROVIDER || process.env.STORAGE_TYPE || 'local').toLowerCase();
  const bucket = storageProvider === 'b2' ? (process.env.B2_BUCKET_NAME || 'none') : (process.env.AWS_S3_BUCKET || 'none');
  console.log(
    `[Config] Environment=${env} | DB=${process.env.MONGODB_DB_NAME || 'unset'} | Storage=${storageProvider}:${bucket} | QueuePrefix=${env} | AI=${process.env.AI_PROVIDER || 'unset'}`
  );
}
