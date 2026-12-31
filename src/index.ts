import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import path from 'path';
import mongoose from 'mongoose';
import { startQualityWorker } from './services/resumeQuality.js';
import { connectDB, sanitizeMongoError } from './config/db.js';
import { validateEnvironmentConfig, isStrictEnvironment, printSafeEnvironmentDiagnostics } from './config/secrets.js';
import { errorHandler } from './middleware/errorHandler.js';
import { sanitizeNoSqlInput } from './middleware/sanitizeInput.js';
import authRoutes from './routes/auth.routes.js';
import candidateRoutes from './routes/candidate.routes.js';
import agencyRoutes from './routes/agency.routes.js';
import organizationRoutes from './routes/organization.routes.js';
import intelligenceOsRoutes from './routes/intelligenceOs.routes.js';
import requirementsRoutes from './routes/requirements.routes.js';
import adminRoutes from './routes/admin.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import demoRoutes from './routes/demo.routes.js';
import academyRoutes from './routes/academy.routes.js';
import supportRoutes from './routes/support.routes.js';
import privateCvRoutes from './routes/privateCv.routes.js';
import growthRoutes from './routes/growth.routes.js';
import candidateGrowthRoutes from './routes/candidateGrowth.routes.js';
import challengeRoutes from './routes/challenge.routes.js';
import partnerRoutes from './routes/partner.routes.js';
import exchangeRoutes from './routes/exchange.routes.js';
import aiCeoRoutes from './routes/aiCeo.routes.js';
import aiChiefSalesRoutes from './routes/aiChiefSales.routes.js';
import workPortalRoutes from './routes/workPortal.routes.js';
import { startAiCsoScheduler } from './services/aiChiefSales.js';
import { startWorkPortalScheduler, stopWorkPortalScheduler } from './services/workSchedulerService.js';
import { startCyberHybridScheduler } from './services/cyberHybridLaunch.js';
import cyberShield from './routes/cyberShield.routes.js';
import workezzyPackagesRoutes from './routes/workezzyPackages.routes.js';
import cyberLab,{labEnabled} from './routes/cyberLab.routes.js';
import careerAgentRoutes from './routes/careerAgent.routes.js';
import { seedInitialData } from './utils/seed.js';
import { seedAcademyCatalog } from './services/academySeed.js';
import { BackgroundProcessingEngine } from './services/queueService.js';
import { SkillKnowledgeService } from './services/skillKnowledgeService.js';
import { UpstashRedisService, UpstashRateLimitStore } from './services/upstashRedisService.js';

const hadUpstashEnvBeforeDotenv = Boolean(process.env.UPSTASH_REDIS_REST_URL || process.env.UPSTASH_REDIS_REST_TOKEN);
const hadB2EnvBeforeDotenv = Boolean(process.env.B2_KEY_ID || process.env.B2_APPLICATION_KEY);
const hadMongoEnvBeforeDotenv = Boolean(process.env.MONGODB_URI || process.env.MONGODB_DB_NAME);
const hadRazorpayEnvBeforeDotenv = Boolean(process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_SECRET);
// Test fixtures must never inherit production providers from the developer's .env.
if (process.env.VITEST !== 'true') dotenv.config();
if (process.env.NODE_ENV === 'test' && process.env.RUN_LIVE_UPSTASH_TESTS !== 'true' && !hadUpstashEnvBeforeDotenv) {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
}
if (process.env.NODE_ENV === 'test' && process.env.RUN_LIVE_B2_TESTS !== 'true' && !hadB2EnvBeforeDotenv) {
  delete process.env.STORAGE_PROVIDER;
  delete process.env.B2_BUCKET_NAME;
  delete process.env.B2_BUCKET_ID;
  delete process.env.B2_ENDPOINT;
  delete process.env.B2_REGION;
  delete process.env.B2_KEY_ID;
  delete process.env.B2_APPLICATION_KEY;
}
if (process.env.NODE_ENV === 'test' && !hadMongoEnvBeforeDotenv) {
  delete process.env.MONGODB_URI;
  delete process.env.MONGODB_DB_NAME;
}
if (process.env.NODE_ENV === 'test' && process.env.RUN_LIVE_RAZORPAY_TESTS !== 'true' && !hadRazorpayEnvBeforeDotenv) {
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
}

const app = express();
// Trust Render / reverse-proxy X-Forwarded-For header (1 hop) so express-rate-limit identifies client IPs accurately
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

// 1. Security HTTP Headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
  },
  crossOriginEmbedderPolicy: false,
}));

// 2. CORS Handling (Explicit Allowlist - never wildcard with credentials)
export function isOriginAllowed(origin?: string): boolean {
  // Non-browser server-to-server requests (e.g., Razorpay webhooks, curl, healthchecks) omit Origin header
  if (!origin) return true;

  const configured = [
    process.env.FRONTEND_URL,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : []),
  ]
    .map((o) => o?.trim())
    .filter((o): o is string => Boolean(o));

  const devOrigins = process.env.NODE_ENV === 'production'
    ? []
    : ['http://localhost:5173', 'http://localhost:5174', 'http://127.0.0.1:5173'];

  const allowlist = new Set([...configured, ...devOrigins]);
  if (allowlist.has(origin)) return true;

  if (process.env.ALLOW_VERCEL_PREVIEWS === 'true' && /^https:\/\/[a-z0-9-]+(-[a-z0-9-]+)*\.vercel\.app$/i.test(origin)) {
    return true;
  }

  return false;
}

app.use(cors({
  origin: (origin, callback) => {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`Origin '${origin}' is not allowed by CORS policy.`));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
  credentials: true,
}));

// 3. Rate Limiting Protection (Distributed via Upstash Redis REST with Safe In-Memory Fallback)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 40, // 40 attempts per 15 min per IP
  store: new UpstashRateLimitStore('rl:auth') as any,
  message: { success: false, message: 'Too many authentication attempts. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  store: new UpstashRateLimitStore('rl:api') as any,
  message: { success: false, message: 'API rate limit exceeded. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

app.use('/api/', apiLimiter);
app.use('/api/auth/', authLimiter);

app.use(express.json({
  limit: '15mb',
  verify: (req: any, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(sanitizeNoSqlInput);

// Protected uploads: direct unauthenticated access is forbidden for privacy & security
app.use('/uploads', (req, res) => {
  res.status(403).json({
    success: false,
    message: 'Direct access to raw documents is prohibited. Please access documents via authorized candidate or agency endpoints.',
  });
});

// Health check endpoint (uses 30s cached Redis health check to protect Free Plan commands)
app.get('/api/health', async (req, res) => {
  const redisHealth = await UpstashRedisService.checkHealth(false);
  const dbConnected = mongoose.connection.readyState === 1;
  const redisOk = !redisHealth.configured || redisHealth.healthy;
  const isRealRuntime = process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test';
  const isHealthy = isRealRuntime ? dbConnected && redisOk : redisOk;
  const statusCode = isStrictEnvironment() && isRealRuntime && !isHealthy ? 503 : 200;

  res.status(statusCode).json({
    status: isHealthy ? 'healthy' : 'degraded',
    platform: 'Workezzy | HireSmart, AI Chiefs & Cyber THaD',
    version: '1.0.0',
    revision: process.env.RENDER_GIT_COMMIT?.slice(0, 12),
    database: dbConnected ? 'connected' : 'disconnected',
    redis: redisHealth.configured ? (redisHealth.healthy ? 'connected' : 'degraded') : 'disabled',
    timestamp: new Date().toISOString(),
  });
});

// Mount Routes
app.use('/api/auth', authRoutes);
app.use('/api/candidates', candidateRoutes);
app.use('/api/agency', agencyRoutes);
app.use('/api/organization', organizationRoutes);
app.use('/api/os', intelligenceOsRoutes);
app.use('/api/agency/private-cvs', privateCvRoutes);
app.use('/api/requirements', requirementsRoutes);
app.use('/api/jobs', requirementsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/payments', paymentRoutes);
app.post('/api/create-order', (req, res, next) => { req.url = '/create-order'; paymentRoutes(req, res, next); });
app.post('/api/verify-payment', (req, res, next) => { req.url = '/verify-payment'; paymentRoutes(req, res, next); });
app.get('/api/order-status/:order_id', (req, res, next) => { req.url = `/order-status/${encodeURIComponent(req.params.order_id)}`; paymentRoutes(req, res, next); });
app.use('/api/demo', demoRoutes);
app.use('/api/academy', academyRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/growth', growthRoutes);
app.use('/api/growth/candidate', candidateGrowthRoutes);
app.use('/api/growth/challenge', challengeRoutes);
app.use('/api/growth/partners', partnerRoutes);
app.use('/api/exchange', exchangeRoutes);
app.use('/api/ai-ceo', aiCeoRoutes);
app.use('/api/ai-cso', aiChiefSalesRoutes);
app.use('/api/work', workPortalRoutes);
app.use('/api/cybershield', cyberShield);
app.use('/api/packages', workezzyPackagesRoutes);
if(labEnabled())app.use('/api/internal/cybershield',cyberLab);
app.use('/api/career-agent', careerAgentRoutes);

// Central Error Handler
app.use(errorHandler);

// Start Server and Database Connection
async function startServer() {
  const PORT = Number(process.env.PORT) || 5000;
  const HOST = '0.0.0.0';
  const isProduction = isStrictEnvironment();

  if (isProduction) {
    try {
      validateEnvironmentConfig();
      printSafeEnvironmentDiagnostics();
    } catch (configErr: any) {
      console.error(`[Workessy Server] ${configErr.message}`);
      process.exit(1);
    }
  }

  console.log(`[Workessy Server] Initializing platform server (NODE_ENV: ${process.env.NODE_ENV || 'development'}, PORT: ${PORT}, HOST: ${HOST})...`);

  try {
    await connectDB();
    console.log('[Workessy Server] Database connected successfully.');
  } catch (err: any) {
    const errorMsg = sanitizeMongoError(err);
    console.error(`[Workessy Server] Fatal database initialization failure: ${errorMsg}`);

    if (isProduction) {
      console.error('[Workessy Server] Production startup aborted due to database failure. Process exiting.');
      process.exit(1);
    }

    console.warn('[Workessy Server] Non-production environment: Server starting in standalone mode for local UI verification.');
  }

  const stopQualityWorker = startQualityWorker();
  const tick=()=>import('./services/companyDay.js').then(m=>m.runCompanyClock()).catch(()=>console.warn('Company review will retry next cycle.'));
  void tick();
  const reviews=setInterval(tick,15*60*1000);
  const notify=()=>import('./services/cyberLicensing.js').then(m=>m.sendExpiryNotices()).catch(()=>console.warn('CyberShield notice delivery will retry.'));
  void notify();
  setInterval(notify,15*60*1000).unref();
  startCyberHybridScheduler();
  reviews.unref();
  const server = app.listen(PORT, HOST, () => {
    console.log(`[Workessy Server] Server running on http://${HOST}:${PORT}`);
    console.log(`[Workessy Server] Health endpoint: http://${HOST}:${PORT}/api/health`);

    // Run idempotent seed, skill KB sync, and background queues after HTTP port is bound
    // so Render health/port checks succeed immediately without waiting for remote Atlas seed loops.
    void (async () => {
      try {
        console.log('[Workessy Server] Running idempotent database initialization & seed checks...');
        await seedInitialData();
        await seedAcademyCatalog();
        console.log('[Workessy Server] Seed and schema integrity checks verified.');

        console.log('[Workessy Server] Synchronizing dynamic skill knowledge base...');
        const learnedCount = await SkillKnowledgeService.syncWithDatabase();
        console.log(`[Workessy Server] Dynamic skill knowledge base loaded (${learnedCount} learned technologies).`);

        console.log('[Workessy Server] Initializing background processing queues...');
        await BackgroundProcessingEngine.initialize();
        startAiCsoScheduler();
        startWorkPortalScheduler();
        console.log('[Workessy Server] Background processing engine initialized.');
      } catch (initErr: any) {
        console.error('[Workessy Server] Post-bind initialization warning:', sanitizeMongoError(initErr));
      }
    })();
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`[Workessy Server] Received ${signal}. Shutting down gracefully...`);
    stopQualityWorker();
    stopWorkPortalScheduler();
    BackgroundProcessingEngine.stop();
    UpstashRedisService.shutdown();
    clearInterval(reviews);
    server.close(() => {
      mongoose.connection.close(false).finally(() => process.exit(0));
    });
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
}

// Only start when not imported as a test module
if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export default app;
