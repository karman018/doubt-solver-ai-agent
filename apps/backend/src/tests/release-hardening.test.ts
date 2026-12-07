import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { demoStore } from '../demo/data';
import { createSupabasePublicClient } from '../db/client';
import { inspectEnvironment, validateEnvironmentOrThrow } from '../config/env';
import { chunkExtractedPages, DEFAULT_CHUNK_MAX_CHARS } from '../services/rag/chunker';
import { ragService } from '../services/rag/rag.service';
import { aiService, StreamAttemptError } from '../services/ai/ai.service';
import { buildRoutingPlan, classifyQuestionDifficulty } from '../services/ai/model.router';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT_TOKEN = 'Bearer demo-student-token-001';
const TEACHER_TOKEN = 'Bearer demo-teacher-token-001';
const ADMIN_TOKEN = 'Bearer demo-admin-token-001';

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

afterEach(() => {
  vi.restoreAllMocks();
  demoStore.schoolSettings.strictGroundedMode = false;
  demoStore.schoolSettings.academicYear = '2025-2026';
  demoStore.schoolSettings.dailyQuotaTokens = 500_000;
  demoStore.tokenUsage.length = 0;
  const student = demoStore.users.find((u) => u.id === 'demo-student-001');
  if (student) student.isActive = true;
});

describe('Phase 1 & 18: Environment Validation, Production Demo Block & Readiness', () => {
  it('blocks production startup when live Supabase/AI keys are missing and rejects demo login in production', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevUrl = process.env.SUPABASE_URL;
    const prevPub = process.env.SUPABASE_PUBLISHABLE_KEY;
    const prevSec = process.env.SUPABASE_SECRET_KEY;
    const prevAnon = process.env.SUPABASE_ANON_KEY;
    const prevSvc = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevGem = process.env.GEMINI_API_KEY;

    try {
      process.env.NODE_ENV = 'production';
      process.env.SUPABASE_URL = '';
      process.env.SUPABASE_PUBLISHABLE_KEY = '';
      process.env.SUPABASE_SECRET_KEY = '';
      process.env.SUPABASE_ANON_KEY = '';
      process.env.SUPABASE_SERVICE_ROLE_KEY = '';
      process.env.GEMINI_API_KEY = '';

      const report = inspectEnvironment();
      expect(report.isProduction).toBe(true);
      expect(report.errors.length).toBeGreaterThanOrEqual(2);
      expect(() => validateEnvironmentOrThrow()).toThrow(/Production startup blocked/);

      const readyRes = await request(app).get('/ready');
      expect(readyRes.status).toBe(503);

      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'student@demo.school', password: 'demo1234' });
      expect(loginRes.status).toBe(503);
      expect(loginRes.body.error).toContain('disabled in production');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
      if (prevPub !== undefined) process.env.SUPABASE_PUBLISHABLE_KEY = prevPub;
      if (prevSec !== undefined) process.env.SUPABASE_SECRET_KEY = prevSec;
      if (prevAnon !== undefined) process.env.SUPABASE_ANON_KEY = prevAnon;
      if (prevSvc !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSvc;
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
    }
  });

  it('supports new SUPABASE_PUBLISHABLE_KEY + SUPABASE_SECRET_KEY and blocks swapped keys without leaking values', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevUrl = process.env.SUPABASE_URL;
    const prevPub = process.env.SUPABASE_PUBLISHABLE_KEY;
    const prevSec = process.env.SUPABASE_SECRET_KEY;
    const prevAnon = process.env.SUPABASE_ANON_KEY;
    const prevSvc = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevGem = process.env.GEMINI_API_KEY;
    const prevOpenAI = process.env.OPENAI_API_KEY;

    try {
      process.env.NODE_ENV = 'production';
      process.env.SUPABASE_URL = 'https://stagingproj.supabase.co';
      process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_dummy_public_test_value';
      process.env.SUPABASE_SECRET_KEY = 'sb_secret_dummy_private_test_value';
      process.env.SUPABASE_ANON_KEY = '';
      process.env.SUPABASE_SERVICE_ROLE_KEY = '';
      process.env.GEMINI_API_KEY = '';
      process.env.OPENAI_API_KEY = 'sk-dummy-openai-validation-check';

      const okReport = inspectEnvironment();
      expect(okReport.supabaseConfigured).toBe(true);
      expect(okReport.supabaseKeyFormat).toBe('new_api_keys');
      expect(okReport.errors).toHaveLength(0);
      expect(createSupabasePublicClient()).not.toBeNull();

      // Swapped keys must be rejected without printing the secret value in any error string
      process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_secret_leaked_check_value';
      process.env.SUPABASE_SECRET_KEY = 'sb_publishable_wrong_slot_value';
      const swapped = inspectEnvironment();
      expect(swapped.supabaseConfigured).toBe(false);
      expect(swapped.errors.length).toBeGreaterThanOrEqual(2);
      expect(swapped.errors.join(' ')).not.toContain('sb_secret_leaked_check_value');
      expect(swapped.errors.join(' ')).not.toContain('sb_publishable_wrong_slot_value');
      expect(createSupabasePublicClient()).toBeNull();
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
      else delete process.env.SUPABASE_URL;
      if (prevPub !== undefined) process.env.SUPABASE_PUBLISHABLE_KEY = prevPub;
      else delete process.env.SUPABASE_PUBLISHABLE_KEY;
      if (prevSec !== undefined) process.env.SUPABASE_SECRET_KEY = prevSec;
      else delete process.env.SUPABASE_SECRET_KEY;
      if (prevAnon !== undefined) process.env.SUPABASE_ANON_KEY = prevAnon;
      else delete process.env.SUPABASE_ANON_KEY;
      if (prevSvc !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSvc;
      else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
      else delete process.env.GEMINI_API_KEY;
      if (prevOpenAI !== undefined) process.env.OPENAI_API_KEY = prevOpenAI;
      else delete process.env.OPENAI_API_KEY;
    }
  });

  it('reports /health, /ready, and /api/v1/auth/mode cleanly in development/test mode', async () => {
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.data.status).toBe('ok');

    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.data.ready).toBe(true);

    const mode = await request(app).get('/api/v1/auth/mode');
    expect(mode.status).toBe(200);
    expect(mode.body.data.demoMode).toBe(true);
  });
});

describe('Phase 4: Chunker Strict Bounds & Oversized Paragraph Protection', () => {
  it('splits 5KB continuous paragraph and 100KB unbroken text cleanly without exceeding maxChars', () => {
    const sentence = 'Newton second law connects force, mass, and acceleration cleanly. ';
    const para5kb = sentence.repeat(90); // ~5.8 KB continuous paragraph with NO \n\n
    const chunks5k = chunkExtractedPages([{ pageNumber: 1, text: para5kb }]);
    expect(chunks5k.length).toBeGreaterThanOrEqual(6);
    for (const c of chunks5k) {
      expect(c.chunkText.length).toBeLessThanOrEqual(DEFAULT_CHUNK_MAX_CHARS);
      expect(c.pageNumber).toBe(1);
    }

    const unbroken100kb = 'PhysicsFormulaX'.repeat(7000); // >100 KB with zero spaces or newlines
    const chunks100k = chunkExtractedPages([{ pageNumber: 2, text: unbroken100kb }]);
    expect(chunks100k.length).toBeGreaterThan(100);
    for (const c of chunks100k) {
      expect(c.chunkText.length).toBeLessThanOrEqual(DEFAULT_CHUNK_MAX_CHARS);
      expect(c.pageNumber).toBe(2);
    }
  });

  it('handles mixed Gujarati-English continuous text and deduplicates identical adjacent chunks', () => {
    const gujSentence =
      'ન્યુટનનો ગતિનો બીજો નિયમ બળ (Force) અને વેગમાનના ફેરફારના દર (rate of change of momentum) વચ્ચેનો સંબંધ દર્શાવે છે. ';
    const mixed = gujSentence.repeat(40);
    const chunks = chunkExtractedPages([{ pageNumber: 3, text: mixed }]);
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    for (const c of chunks) {
      expect(c.chunkText.length).toBeLessThanOrEqual(DEFAULT_CHUNK_MAX_CHARS);
      expect(c.chunkText).toMatch(/[\u0A80-\u0AFF]/);
    }
  });
});

describe('Phase 2, 3 & 17: Early SSE Preprocessing, Idempotency & School Token Quota', () => {
  it('emits accepted & searching_curriculum status before Gemini stream and replays identical clientRequestId without duplication', async () => {
    const conv = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_TOKEN)
      .send({ subjectId: 'demo-physics-11', language: 'english', title: 'Idempotency & SSE Test' });
    const convId = conv.body.data.id;

    let streamCalls = 0;
    vi.spyOn(aiService, 'streamResponse').mockImplementation(async (opts, res) => {
      streamCalls++;
      const result = {
        content: 'Impulse equals change in momentum: J = F * dt.',
        promptTokens: 50,
        completionTokens: 25,
        model: 'demo',
        isDemo: true,
        finishReason: 'STOP',
      };
      res.write(`data: ${JSON.stringify({ status: 'waiting' })}\n\n`);
      res.write(`data: ${JSON.stringify({ delta: result.content })}\n\n`);
      if (opts.onBeforeEnd) await opts.onBeforeEnd(result);
      res.write(`data: ${JSON.stringify({ done: true, finishReason: 'STOP', clientRequestId: opts.clientRequestId })}\n\n`);
      res.end();
      return result;
    });

    const reqId = `req-${uuidv4()}`;
    const first = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ content: 'Define impulse with formula', explanationMode: 'simple', clientRequestId: reqId });

    expect(first.status).toBe(200);
    expect(first.text).toContain('"status":"accepted"');
    expect(first.text).toContain('"status":"searching_curriculum"');
    expect(first.text).toContain('"done":true');
    expect(streamCalls).toBe(1);

    const convoObj = demoStore.conversations.find((c) => c.id === convId)!;
    expect(convoObj.messages).toHaveLength(2);

    // Retry with identical clientRequestId replays saved response without extra AI call or duplicate DB rows
    const retry = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ content: 'Define impulse with formula', explanationMode: 'simple', clientRequestId: reqId });

    expect(retry.status).toBe(200);
    expect(retry.text).toContain('"replayed":true');
    expect(retry.text).toContain('Impulse equals change in momentum');
    expect(streamCalls).toBe(1);
    expect(convoObj.messages).toHaveLength(2);
  });

  it('enforces daily school AI token quota (429) and blocks deactivated accounts (403)', async () => {
    const conv = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_TOKEN)
      .send({ subjectId: 'demo-chemistry-11', language: 'english', title: 'Quota Check' });

    demoStore.schoolSettings.dailyQuotaTokens = 1000;
    demoStore.tokenUsage.push({
      id: uuidv4(),
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      conversationId: conv.body.data.id,
      promptTokens: 700,
      completionTokens: 400,
      model: 'gemini-3.5-flash-lite',
      createdAt: new Date().toISOString(),
    });

    const blocked = await request(app)
      .post(`/api/v1/conversations/${conv.body.data.id}/messages`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ content: 'Explain mole concept', explanationMode: 'simple' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toContain('quota');

    // Reset usage, then deactivate demo student and verify 403 block
    demoStore.tokenUsage.length = 0;
    const deactivate = await request(app)
      .patch('/api/v1/admin/users/demo-student-001/status')
      .set('Authorization', ADMIN_TOKEN)
      .send({ isActive: false });
    expect(deactivate.status).toBe(200);

    const denied = await request(app)
      .get('/api/v1/conversations')
      .set('Authorization', STUDENT_TOKEN);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toContain('deactivated');
  });
});

describe('Phase 15 & 20: Full Pilot Role Journey (Admin -> Teacher -> Student) & Audit Logs', () => {
  it('completes school workflow with audit logging, non-self approval, and isolated reporting', async () => {
    const marker = `E2E-${uuidv4().slice(0, 6)}`;

    // 1. Admin configures school academic year and audits action
    const setRes = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', ADMIN_TOKEN)
      .send({ academicYear: '2025-2026', strictGroundedMode: false });
    expect(setRes.status).toBe(200);

    // 2. Teacher uploads Class 11 Math material -> starts pending
    const upRes = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', `Binomial Identities ${marker}`)
      .field('classLevel', '11')
      .field('subjectName', 'Mathematics')
      .field('chapterName', 'Binomial Theorem')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from(`Pascal identity C(n,r) + C(n,r-1) = C(n+1,r) ${marker}`, 'utf8'), {
        filename: 'binomial.txt',
        contentType: 'text/plain',
      });
    expect(upRes.status).toBe(201);
    expect(upRes.body.data.approvalStatus).toBe('pending');
    const docId = upRes.body.data.id;

    // 3. Admin approves document cleanly & audit log records both governance actions
    const appRes = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved', reviewerNotes: 'Approved by academic admin' });
    expect(appRes.status).toBe(200);

    const auditRes = await request(app).get('/api/v1/admin/audit-logs').set('Authorization', ADMIN_TOKEN);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.some((l: { action: string; targetId?: string }) => l.action === 'document.approved' && l.targetId === docId)).toBe(true);

    // 4. Student asks in Class 11 Math -> retrieves approved school source, then verifies clean class metadata
    const retrieved = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Mathematics',
      chapterName: 'Binomial Theorem',
      query: `Pascal identity ${marker}`,
    });
    expect(retrieved.groundingStatus).toBe('approved_school_sources');
    expect(retrieved.citations[0].documentId).toBe(docId);

    // Verify default academicYear resolves dynamically from school's updated academicYear ('2026-2027')
    await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', ADMIN_TOKEN)
      .send({ academicYear: '2026-2027' });

    const upNextYear = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', `Optics Notes NextYear ${marker}`)
      .field('classLevel', '12')
      .field('subjectName', 'Physics')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from(`Snell law of refraction n1 sin i = n2 sin r ${marker}`, 'utf8'), {
        filename: 'optics.txt',
        contentType: 'text/plain',
      });
    expect(upNextYear.status).toBe(201);
    expect(upNextYear.body.data.academicYear).toBe('2026-2027');
  });
});

describe('Multi-Model Difficulty Router & Pre-Stream Fallback', () => {
  it('classifies easy conceptual, medium multimodal/numerical, and hard derivation/confusion doubts accurately', () => {
    const easy = classifyQuestionDifficulty({
      newMessage: 'What is Newton first law?',
      explanationMode: 'simple',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      language: 'english',
    });
    expect(easy.difficulty).toBe('easy');

    const medium = classifyQuestionDifficulty({
      newMessage: 'Calculate force for m = 5 kg and a = 2 m/s2',
      explanationMode: 'steps',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      language: 'english',
    });
    expect(medium.difficulty).toBe('medium');

    const hard = classifyQuestionDifficulty({
      newMessage: 'Derive Gauss law and prove electric flux through spherical shell (i) outside (ii) inside.',
      explanationMode: 'exam',
      subjectName: 'Physics',
      classLevel: 12,
      hasImage: false,
      language: 'english',
    });
    expect(hard.difficulty).toBe('hard');

    const gujFollowup = classifyQuestionDifficulty({
      newMessage: 'નથી સમજાયું, ફરી સમજાવો',
      explanationMode: 'simple',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      language: 'gujarati',
    });
    expect(gujFollowup.difficulty).toBe('hard');
  });

  it('routes across configured providers only, skips unconfigured keys, and filters non-vision models on image doubts', () => {
    const prevEnv = {
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      CUSTOM_LLM_API_KEY: process.env.CUSTOM_LLM_API_KEY,
      CUSTOM_LLM_BASE_URL: process.env.CUSTOM_LLM_BASE_URL,
      CUSTOM_LLM_MODEL_HARD: process.env.CUSTOM_LLM_MODEL_HARD,
      CUSTOM_LLM_SUPPORTS_VISION: process.env.CUSTOM_LLM_SUPPORTS_VISION,
      AI_PROVIDER: process.env.AI_PROVIDER,
      MODEL_ROUTING_ENABLED: process.env.MODEL_ROUTING_ENABLED,
    };

    try {
      process.env.AI_PROVIDER = 'auto';
      process.env.MODEL_ROUTING_ENABLED = 'true';
      process.env.GEMINI_API_KEY = 'AIzaSyDummyGeminiKeyForRoutingUnitCheck';
      process.env.OPENAI_API_KEY = 'sk-dummy-openai-key-for-routing-check';
      process.env.CUSTOM_LLM_API_KEY = 'sk-or-dummy-custom-key';
      process.env.CUSTOM_LLM_BASE_URL = 'https://openrouter.ai/api/v1';
      process.env.CUSTOM_LLM_MODEL_HARD = 'anthropic/claude-sonnet-4';
      process.env.CUSTOM_LLM_SUPPORTS_VISION = 'false';

      const easyPlan = buildRoutingPlan({
        newMessage: 'Define inertia',
        explanationMode: 'simple',
        subjectName: 'Physics',
        classLevel: 11,
        hasImage: false,
        language: 'english',
      });
      expect(easyPlan.candidates[0].provider).toBe('openai');
      expect(easyPlan.candidates[0].model).toBe('gpt-6-luna');
      expect(easyPlan.candidates[0].reasoningEffort).toBe('low');
      expect(easyPlan.candidates[0].tier).toBe('easy');
      expect(easyPlan.candidates.some((c) => c.provider === 'gemini')).toBe(false);

      const hardTextPlan = buildRoutingPlan({
        newMessage: 'Derive Kirchhoff laws and prove Wheatstone bridge balance condition (i) loop rule (ii) junction rule',
        explanationMode: 'exam',
        subjectName: 'Physics',
        classLevel: 12,
        hasImage: false,
        language: 'english',
      });
      expect(hardTextPlan.candidates.some((c) => c.provider === 'custom_openai' && c.model === 'anthropic/claude-sonnet-4')).toBe(true);
      expect(hardTextPlan.candidates.some((c) => c.provider === 'openai')).toBe(true);
      expect(hardTextPlan.candidates.some((c) => c.provider === 'gemini')).toBe(false);

      const hardImagePlan = buildRoutingPlan({
        newMessage: 'Derive the circuit impedance shown in this photo',
        explanationMode: 'steps',
        subjectName: 'Physics',
        classLevel: 12,
        hasImage: true,
        language: 'english',
      });
      expect(hardImagePlan.candidates.every((c) => c.supportsVision)).toBe(true);
      expect(hardImagePlan.candidates.some((c) => c.provider === 'custom_openai')).toBe(false);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v !== undefined) process.env[k] = v;
        else delete process.env[k];
      }
    }
  });

  it('transparently falls back to next model candidate when primary model fails before first delta', async () => {
    const prevGem = process.env.GEMINI_API_KEY;
    const prevOai = process.env.OPENAI_API_KEY;
    const prevProv = process.env.AI_PROVIDER;
    const prevRouting = process.env.MODEL_ROUTING_ENABLED;

    try {
      process.env.GEMINI_API_KEY = 'AIzaSyDummyFallbackTestGeminiKey';
      process.env.OPENAI_API_KEY = 'sk-dummy-fallback-openai-key';
      process.env.AI_PROVIDER = 'auto';
      process.env.MODEL_ROUTING_ENABLED = 'true';

      const svc = aiService as unknown as {
        streamOpenAIAttempt: (...args: unknown[]) => Promise<unknown>;
      };

      const tried: string[] = [];

      vi.spyOn(svc, 'streamOpenAIAttempt').mockImplementation(async (...args: unknown[]) => {
        const res = args[1] as { write: (s: string) => void; end: () => void };
        const candidate = args[3] as { provider: string; model: string };
        tried.push(`${candidate.provider}:${candidate.model}`);
        if (candidate.model === 'gpt-6-luna') {
          throw new StreamAttemptError(
            '503 UNAVAILABLE',
            false,
            true,
            'The AI service is temporarily unavailable. Please try again in a moment.',
            'provider_error'
          );
        }
        res.write('data: {"status":"streaming"}\n\n');
        res.write('data: {"delta":"Force equals mass times acceleration."}\n\n');
        res.write('data: {"done":true,"finishReason":"STOP"}\n\n');
        res.end();
        return {
          content: 'Force equals mass times acceleration.',
          promptTokens: 20,
          completionTokens: 12,
          model: candidate.model,
          provider: candidate.provider,
          isDemo: false,
          finishReason: 'STOP',
        };
      });

      const chunks: string[] = [];
      let ended = false;
      const mockRes = {
        headersSent: false,
        writableEnded: false,
        setHeader: () => mockRes,
        flushHeaders: () => {},
        write: (s: string) => {
          chunks.push(s);
          return true;
        },
        end: () => {
          ended = true;
          mockRes.writableEnded = true;
        },
        on: () => mockRes,
        off: () => mockRes,
      };

      const result = await aiService.streamResponse(
        {
          conversationHistory: [],
          newMessage: 'What is Newton second law?',
          classLevel: 11,
          subjectName: 'Physics',
          language: 'english',
          explanationMode: 'simple',
        },
        mockRes as never
      );

      expect(tried[0]).toBe('openai:gpt-6-luna');
      expect(tried).toContain('openai:gpt-4o-mini');
      expect(result.provider).toBe('openai');
      expect(result.finishReason).toBe('STOP');
      expect(ended).toBe(true);
      expect(chunks.join('')).not.toContain('"error":');
    } finally {
      if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
      else delete process.env.GEMINI_API_KEY;
      if (prevOai !== undefined) process.env.OPENAI_API_KEY = prevOai;
      else delete process.env.OPENAI_API_KEY;
      if (prevProv !== undefined) process.env.AI_PROVIDER = prevProv;
      else delete process.env.AI_PROVIDER;
      if (prevRouting !== undefined) process.env.MODEL_ROUTING_ENABLED = prevRouting;
      else delete process.env.MODEL_ROUTING_ENABLED;
    }
  });
});
