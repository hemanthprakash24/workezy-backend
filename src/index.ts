import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import path from 'path';
import { connectDB, sanitizeMongoError } from './config/db.js';
import { errorHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.routes.js';
import candidateRoutes from './routes/candidate.routes.js';
import agencyRoutes from './routes/agency.routes.js';
import requirementsRoutes from './routes/requirements.routes.js';
import adminRoutes from './routes/admin.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import { seedInitialData } from './utils/seed.js';
import { BackgroundProcessingEngine } from './services/queueService.js';
import { SkillKnowledgeService } from './services/skillKnowledgeService.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// 1. Security HTTP Headers
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
}));

// 2. CORS Handling
const allowedOrigins = process.env.FRONTEND_URL
  ? Array.from(new Set([process.env.FRONTEND_URL, 'http://localhost:5173', 'http://localhost:5174']))
  : '*';

app.use(cors({
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
}));

// 3. Rate Limiting Protection (Anti-Brute Force & Anti-DDoS)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 40, // 40 attempts per 15 min per IP
  message: { success: false, message: 'Too many authentication attempts. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  message: { success: false, message: 'API rate limit exceeded. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

app.use('/api/', apiLimiter);
app.use('/api/auth/', authLimiter);

app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Protected uploads: direct unauthenticated access is forbidden for privacy & security
app.use('/uploads', (req, res) => {
  res.status(403).json({
    success: false,
    message: 'Direct access to raw documents is prohibited. Please access documents via authorized candidate or agency endpoints.',
  });
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'healthy',
    platform: 'Workessy Recruitment Intelligence & Automation',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

// Mount Routes
app.use('/api/auth', authRoutes);
app.use('/api/candidates', candidateRoutes);
app.use('/api/agency', agencyRoutes);
app.use('/api/requirements', requirementsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/payments', paymentRoutes);

// Central Error Handler
app.use(errorHandler);

// Start Server and Database Connection
async function startServer() {
  const PORT = Number(process.env.PORT) || 5000;
  const HOST = '0.0.0.0';
  const isProduction = process.env.NODE_ENV === 'production';

  console.log(`[Workessy Server] Initializing platform server (NODE_ENV: ${process.env.NODE_ENV || 'development'}, PORT: ${PORT}, HOST: ${HOST})...`);

  try {
    await connectDB();
    console.log('[Workessy Server] Database connected successfully.');

    console.log('[Workessy Server] Running idempotent database initialization & seed checks...');
    await seedInitialData();
    console.log('[Workessy Server] Seed and schema integrity checks verified.');

    console.log('[Workessy Server] Synchronizing dynamic skill knowledge base...');
    const learnedCount = await SkillKnowledgeService.syncWithDatabase();
    console.log(`[Workessy Server] Dynamic skill knowledge base loaded (${learnedCount} learned technologies).`);

    console.log('[Workessy Server] Initializing background processing queues...');
    await BackgroundProcessingEngine.initialize();
    console.log('[Workessy Server] Background processing engine initialized.');
  } catch (err: any) {
    const errorMsg = sanitizeMongoError(err);
    console.error(`[Workessy Server] Fatal database initialization failure: ${errorMsg}`);

    if (isProduction) {
      console.error('[Workessy Server] Production startup aborted due to database failure. Process exiting.');
      process.exit(1);
    }

    console.warn('[Workessy Server] Non-production environment: Server starting in standalone mode for local UI verification.');
  }

  app.listen(PORT, HOST, () => {
    console.log(`[Workessy Server] Server running on http://${HOST}:${PORT}`);
    console.log(`[Workessy Server] Health endpoint: http://${HOST}:${PORT}/api/health`);
  });
}

// Only start when not imported as a test module
if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export default app;
