import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { demoStore, DEFAULT_PLATFORM_AI_SETTINGS } from '../demo/data';
import {
  CENTRALIZED_MODEL_REGISTRY,
  getProviderCircuitSnapshot,
  isProviderCircuitOpen,
  recordProviderFailure,
  recordProviderSuccess,
  resetProviderCircuitsForTests,
} from '../services/ai/model.registry';
import { buildRoutingPlan } from '../services/ai/model.router';
import { inspectEnvironment } from '../config/env';
import * as budgetLedger from '../services/budget-ledger.service';
import {
  recordAiCallTelemetry,
  recordOcrAttemptTelemetry,
  resetPilotTelemetryForTests,
} from '../services/pilot-telemetry.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT = 'Bearer demo-student-token-001';
const TEACHER = 'Bearer demo-teacher-token-001';
const ADMIN = 'Bearer demo-admin-token-001';

function walkTsFiles(dir: string, ignoreSubdirs: Set<string>): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (ignoreSubdirs.has(entry.name)) continue;
      results.push(...walkTsFiles(path.join(dir, entry.name), ignoreSubdirs));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

describe('Master Pilot Readiness — Gemini Removal, Registry, Circuit Breaker, Budget & Admin Telemetry', () => {
  beforeAll(async () => {
    const mod = await import('../index');
    app = mod.default;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetProviderCircuitsForTests();
    resetPilotTelemetryForTests();
    demoStore.budgetReservations.length = 0;
    demoStore.tokenUsage.length = 0;
    demoStore.platformAiSettings = { ...DEFAULT_PLATFORM_AI_SETTINGS };
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.CUSTOM_LLM_API_KEY;
    delete process.env.CUSTOM_LLM_BASE_URL;
    delete process.env.CUSTOM_LLM_MODEL_HARD;
  });

  it('prevents reintroduction of Gemini SDKs or endpoints across active backend & frontend code (Phase 2)', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const backendPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'apps/backend/package.json'), 'utf8')
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

    expect(backendPkg.dependencies?.['@google/genai']).toBeUndefined();
    expect(backendPkg.dependencies?.['@google/generative-ai']).toBeUndefined();

    const backendFiles = walkTsFiles(
      path.join(repoRoot, 'apps/backend/src'),
      new Set(['tests', 'migrations'])
    );
    const frontendFiles = walkTsFiles(
      path.join(repoRoot, 'apps/frontend/src'),
      new Set(['tests', '__tests__'])
    );

    const forbiddenPatterns = [
      /@google\/genai/,
      /@google\/generative-ai/,
      /GoogleGenAI/,
      /generativelanguage\.googleapis\.com/,
    ];

    for (const file of [...backendFiles, ...frontendFiles]) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pat of forbiddenPatterns) {
        expect(content, `Forbidden Gemini pattern ${pat} found in ${file}`).not.toMatch(pat);
      }
    }

    // Even if legacy GEMINI_API_KEY is present in host env, inspectEnvironment never treats it as active AI config
    process.env.GEMINI_API_KEY = 'legacy-gemini-key-should-be-ignored';
    const envReport = inspectEnvironment();
    expect(envReport.aiConfigured).toBe(false);
    expect(envReport.aiProvider).toBe('demo');
  });

  it('maintains centralized non-Gemini registry and opens/closes provider circuit breakers cleanly (Phase 3)', () => {
    expect(CENTRALIZED_MODEL_REGISTRY['gpt-6-luna'].tier).toBe('easy');
    expect(CENTRALIZED_MODEL_REGISTRY['gpt-4o-mini'].tier).toBe('medium');
    expect(CENTRALIZED_MODEL_REGISTRY['gpt-4o'].tier).toBe('hard');
    expect(CENTRALIZED_MODEL_REGISTRY['text-embedding-3-small'].dimensions).toBe(768);

    // Confirm zero Gemini entries in centralized registry
    for (const spec of Object.values(CENTRALIZED_MODEL_REGISTRY)) {
      expect(['openai', 'custom_openai']).toContain(spec.provider);
    }

    process.env.OPENAI_API_KEY = 'sk-test-openai-key';
    const beforeTrip = buildRoutingPlan({
      newMessage: 'State Newton second law of motion.',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      explanationMode: 'simple',
      language: 'english',
    });
    expect(beforeTrip.candidates.length).toBeGreaterThan(0);
    expect(beforeTrip.candidates.every((c) => c.provider === 'openai')).toBe(true);

    // 3 transient failures open OpenAI circuit cleanly
    expect(recordProviderFailure('openai')).toBe(false);
    expect(recordProviderFailure('openai')).toBe(false);
    expect(recordProviderFailure('openai')).toBe(true);
    expect(isProviderCircuitOpen('openai')).toBe(true);
    expect(getProviderCircuitSnapshot().openai.consecutiveFailures).toBe(3);

    const whileOpen = buildRoutingPlan({
      newMessage: 'State Newton second law of motion.',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      explanationMode: 'simple',
      language: 'english',
    });
    expect(whileOpen.candidates.filter((c) => c.provider === 'openai')).toHaveLength(0);

    recordProviderSuccess('openai');
    expect(isProviderCircuitOpen('openai')).toBe(false);

    // Direct Anthropic OpenAI-compatible gateway defaults Hard tier to Claude automatically
    process.env.CUSTOM_LLM_API_KEY = 'sk-ant-test-key';
    process.env.CUSTOM_LLM_BASE_URL = 'https://api.anthropic.com/v1';
    delete process.env.CUSTOM_LLM_MODEL_HARD;
    const hardClaudePlan = buildRoutingPlan({
      newMessage: 'Derive Gauss law and prove Maxwell curl equations.',
      subjectName: 'Physics',
      classLevel: 12,
      hasImage: false,
      explanationMode: 'exam',
      language: 'english',
    });
    expect(hardClaudePlan.candidates[0]).toMatchObject({
      provider: 'custom_openai',
      model: 'claude-sonnet-4-20250514',
      tier: 'hard',
    });
  });

  it('enforces budget reservation, reconciliation, concurrency cap, and fail-closed DB outages (Phase 8)', async () => {
    const first = await budgetLedger.identifyAndReserveBudget({
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      hasImageUpload: false,
      reserveTokens: 1000,
    });
    expect(first.allowed).toBe(true);

    const second = await budgetLedger.identifyAndReserveBudget({
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      hasImageUpload: false,
      reserveTokens: 1000,
    });
    expect(second.allowed).toBe(true);

    // 3rd simultaneous request blocked by default MAX_STUDENT_CONCURRENT_AI=2
    const third = await budgetLedger.identifyAndReserveBudget({
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      hasImageUpload: false,
      reserveTokens: 1000,
    });
    expect(third.allowed).toBe(false);
    expect(third.scope).toBe('student_concurrency');

    // Reconciling first frees concurrency slot cleanly
    await budgetLedger.reconcileBudgetReservation({
      requestId: first.requestId,
      status: 'reconciled',
      actualTokens: 450,
      actualUsd: 0.0005,
    });
    const fourth = await budgetLedger.identifyAndReserveBudget({
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      hasImageUpload: false,
      reserveTokens: 1000,
    });
    expect(fourth.allowed).toBe(true);

    // Clean up reservations before route test
    await budgetLedger.reconcileBudgetReservation({ requestId: second.requestId, status: 'released' });
    await budgetLedger.reconcileBudgetReservation({ requestId: fourth.requestId, status: 'released' });

    // Create conversation & verify controller fails closed (HTTP 503) if budget_unavailable occurs
    const convRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ classLevel: 11, subjectId: 'demo-physics-11', language: 'english', mode: 'simple' });
    expect(convRes.status).toBe(201);
    const convId = convRes.body.data.id as string;

    const failClosedSpy = vi
      .spyOn(budgetLedger, 'identifyAndReserveBudget')
      .mockResolvedValue({
        allowed: false,
        requestId: 'req-fail-closed',
        scope: 'budget_unavailable',
        reservedTokens: 0,
        reservedUsd: 0,
        used: 0,
        quota: 0,
        error: 'Budget enforcement service is temporarily unavailable.',
      });

    const msgRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'Define acceleration' });
    failClosedSpy.mockRestore();

    expect(msgRes.status).toBe(503);
    expect(msgRes.body.quotaScope).toBe('budget_unavailable');
  });

  it('returns enriched Phase 9/10 pilot telemetry cleanly to school admin without leaking secrets and blocks unauthorized roles', async () => {
    const now = new Date().toISOString();
    demoStore.tokenUsage.push(
      {
        id: 'tok-p10-1',
        schoolId: 'demo-school-001',
        studentId: 'demo-student-001',
        conversationId: 'conv-1',
        promptTokens: 250,
        completionTokens: 150,
        model: 'gpt-6-luna',
        provider: 'openai',
        difficulty: 'easy',
        estimatedCostUsd: 0.0001,
        latencyMs: 420,
        usedOcr: false,
        usedRag: true,
        status: 'succeeded',
        createdAt: now,
      },
      {
        id: 'tok-p10-2',
        schoolId: 'demo-school-001',
        studentId: 'demo-student-002',
        conversationId: 'conv-2',
        promptTokens: 500,
        completionTokens: 400,
        model: 'gpt-4o-mini',
        provider: 'openai',
        difficulty: 'medium',
        estimatedCostUsd: 0.000315,
        latencyMs: 780,
        usedOcr: true,
        usedRag: true,
        status: 'succeeded',
        createdAt: now,
      }
    );
    recordAiCallTelemetry({
      schoolId: 'demo-school-001',
      succeeded: true,
      difficulty: 'easy',
      latencyMs: 420,
      estimatedCostUsd: 0.0001,
    });
    recordOcrAttemptTelemetry({ schoolId: 'demo-school-001', succeeded: true });
    recordOcrAttemptTelemetry({ schoolId: 'demo-school-001', succeeded: false });

    const studentDenied = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', STUDENT);
    expect(studentDenied.status).toBe(403);

    const teacherDenied = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', TEACHER);
    expect(teacherDenied.status).toBe(403);

    const adminRes = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', ADMIN);
    expect(adminRes.status).toBe(200);
    const telemetry = adminRes.body.data.stats.telemetry;

    expect(telemetry.activeStudentsToday).toBe(2);
    expect(telemetry.easyCount).toBeGreaterThanOrEqual(1);
    expect(telemetry.mediumCount).toBeGreaterThanOrEqual(1);
    expect(telemetry.totalEstimatedCostUsd).toBeCloseTo(0.000415, 5);
    expect(telemetry.ocrAttemptsCount).toBe(2);
    expect(telemetry.ocrFailuresCount).toBe(1);
    expect(telemetry.ocrFailureRatePct).toBe(50);
    expect(telemetry.averageLatencyMs).toBeGreaterThan(0);
    expect(telemetry.perStudentUsage).toHaveLength(2);

    const serialized = JSON.stringify(adminRes.body);
    expect(serialized).not.toMatch(/OPENAI_API_KEY|SUPABASE_SECRET_KEY|sb_secret_/);
  });

  it('verifies Migration 014 pilot budget & telemetry SQL integrity', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const sql = fs.readFileSync(
      path.join(repoRoot, 'apps/backend/src/db/migrations/014_pilot_budget_and_telemetry.sql'),
      'utf8'
    );
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.ai_budget_reservations');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.reserve_ai_budget');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.reconcile_ai_budget');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS estimated_cost_usd');
  });
});
