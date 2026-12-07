import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';

import authRoutes from './routes/auth.routes';
import conversationRoutes from './routes/conversation.routes';
import messageRoutes from './routes/message.routes';
import subjectRoutes from './routes/subject.routes';
import savedRoutes from './routes/saved.routes';
import adminRoutes from './routes/admin.routes';
import attachmentRoutes from './routes/attachment.routes';
import documentRoutes from './routes/document.routes';
import teacherRoutes from './routes/teacher.routes';
import notificationRoutes from './routes/notification.routes';
import ownerRoutes from './routes/owner.routes';
import { aiService } from './services/ai/ai.service';
import {
  isGeminiDisabledForPilot,
  isLocalOcrOnlyPilot,
} from './services/ai/provider.adapter';
import { isDemoMode, supabase } from './db/client';
import { inspectEnvironment, validateEnvironmentOrThrow } from './config/env';
import { ragService } from './services/rag/rag.service';
import { recoverInterruptedImportJobs } from './services/bulk-import.service';
import { recoverInterruptedBulkOperationJobs } from './services/bulk-user-ops.service';

const app = express();
const PORT = process.env.PORT || 4000;

class CorsForbiddenError extends Error {
  constructor() {
    super('Origin not allowed by CORS');
    this.name = 'CorsForbiddenError';
  }
}

// Honor X-Forwarded-* headers when deployed behind Render, Railway, Fly, or Nginx
app.set('trust proxy', 1);

// ── Security middleware ──────────────────────────────────────────────────────
app.use(helmet());
const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const normalized = origin.replace(/\/+$/, '');
    if (allowedOrigins.includes(normalized)) return callback(null, true);
    return callback(new CorsForbiddenError());
  },
  credentials: true,
}));

// ── Body parsing ─────────────────────────────────────────────────────────────
// 15mb accommodates base64 encoding overhead (~13.4MB) for up to 10MB payloads on JSON endpoints;
// multipart binary uploads enforce strict 10MB raw file limits in route-level multer middleware.
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// ── Global rate limiter ───────────────────────────────────────────────────────
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests, please try again later.' },
});
app.use(globalLimiter);

// ── Health & readiness checks ─────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({
    success: true,
    data: {
      status: 'ok',
      timestamp: new Date().toISOString(),
      version: '1.0.0',
      demoMode: isDemoMode,
      aiDemoMode: aiService.isDemo,
      pilotGeminiDisabled: isGeminiDisabledForPilot(),
      localOcrOnly: isLocalOcrOnlyPilot(),
    },
  });
});

app.get('/ready', async (_req, res) => {
  const envReport = inspectEnvironment();
  if (envReport.errors.length > 0) {
    return res.status(503).json({
      success: false,
      error: 'Service not ready for traffic',
      data: { ready: false, timestamp: new Date().toISOString() },
    });
  }

  if (!isDemoMode && supabase) {
    try {
      const { error } = await supabase.from('schools').select('id').limit(1);
      if (error) {
        return res.status(503).json({
          success: false,
          error: 'Database dependency unavailable',
          data: { ready: false, timestamp: new Date().toISOString() },
        });
      }
    } catch {
      return res.status(503).json({
        success: false,
        error: 'Database dependency unreachable',
        data: { ready: false, timestamp: new Date().toISOString() },
      });
    }
  }

  return res.json({
    success: true,
    data: {
      ready: true,
      timestamp: new Date().toISOString(),
    },
  });
});

// ── Routes ────────────────────────────────────────────────────────────────────
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/conversations', conversationRoutes);
app.use('/api/v1/conversations', messageRoutes);
app.use('/api/v1/subjects', subjectRoutes);
app.use('/api/v1/saved', savedRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/attachments', attachmentRoutes);
app.use('/api/v1/documents', documentRoutes);
app.use('/api/v1/teacher', teacherRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/owner', ownerRoutes);

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ success: false, error: 'Route not found' });
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use(
  (
    err: Error & { status?: number; statusCode?: number; type?: string; code?: string },
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    if (err instanceof CorsForbiddenError) {
      return res.status(403).json({
        success: false,
        error: 'Origin not allowed by CORS',
      });
    }
    if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
      return res.status(413).json({
        success: false,
        error: 'Uploaded payload exceeds the maximum allowed transport size (10MB file limit).',
      });
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      return res.status(400).json({
        success: false,
        error: 'Malformed JSON request body.',
      });
    }
    console.error('[ERROR]', err.message);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
);

// ── Start server only when this file is run directly (not imported by tests) ──
if (process.env.NODE_ENV !== 'test') {
  validateEnvironmentOrThrow();
  const server = app.listen(PORT, () => {
    const dbMode = isDemoMode ? 'Demo DB' : 'Supabase';
    const aiMode = aiService.isDemo ? 'Demo AI' : 'Real AI';
    console.log(`🚀 DoubtSolver AI Backend running on http://localhost:${PORT} [${dbMode} | ${aiMode}]`);
    void ragService.recoverInterruptedJobs().catch((err) => {
      console.warn('[RAG Recovery] Startup scan skipped/failed:', err instanceof Error ? err.message : 'Error');
    });
    void recoverInterruptedImportJobs().catch((err) => {
      console.warn('[Bulk Import Recovery] Startup scan skipped/failed:', err instanceof Error ? err.message : 'Error');
    });
    void recoverInterruptedBulkOperationJobs().catch((err) => {
      console.warn('[Bulk Op Recovery] Startup scan skipped/failed:', err instanceof Error ? err.message : 'Error');
    });
  });

  // Allow long SSE AI streams (up to 120s) while keeping header timeout tight
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;

  const shutdown = (signal: string) => {
    console.log(`[Server] ${signal} received, closing gracefully...`);
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

export default app;
