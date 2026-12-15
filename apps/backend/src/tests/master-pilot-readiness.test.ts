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

describe('Gemini Academic Readiness — SDK, Registry, Circuit Breaker, Quota & Admin Telemetry', () => {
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
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.CUSTOM_LLM_API_KEY;
    delete process.env.CUSTOM_LLM_BASE_URL;
  });

  it('uses @google/genai exclusively and removes OpenAI/Claude dependencies from active backend & frontend code', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const backendPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'apps/backend/package.json'), 'utf8')
    ) as { dependencies?: Record<string, string> };

    expect(backendPkg.dependencies?.['@google/genai']).toBeTruthy();
    expect(backendPkg.dependencies?.openai).toBeUndefined();

    const backendAiFiles = walkTsFiles(
      path.join(repoRoot, 'apps/backend/src/services/ai'),
      new Set()
    );
    for (const file of backendAiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/require\(['"]openai['"]\)|from ['"]openai['"]/);
    }

    // Without GEMINI_API_KEY, runs cleanly in Demo mode
    delete process.env.GEMINI_API_KEY;
    const demoReport = inspectEnvironment();
    expect(demoReport.aiConfigured).toBe(false);
    expect(demoReport.aiProvider).toBe('demo');

    // With GEMINI_API_KEY, activates live Google Gemini provider cleanly
    process.env.GEMINI_API_KEY = 'AIzaSySyntheticGeminiTestKey12345';
    const liveReport = inspectEnvironment();
    expect(liveReport.aiConfigured).toBe(true);
    expect(liveReport.aiProvider).toBe('gemini');
  });

  it('maintains centralized Google Gemini registry and opens/closes circuit breakers cleanly', () => {
    expect(CENTRALIZED_MODEL_REGISTRY['gemini-3.5-flash-lite'].provider).toBe('gemini');
    expect(CENTRALIZED_MODEL_REGISTRY['gemini-3.5-flash-lite'].supportsVision).toBe(true);
    expect(CENTRALIZED_MODEL_REGISTRY['gemini-embedding-001'].dimensions).toBe(768);

    for (const spec of Object.values(CENTRALIZED_MODEL_REGISTRY)) {
      expect(spec.provider).toBe('gemini');
    }

    process.env.GEMINI_API_KEY = 'AIzaSySyntheticGeminiTestKey12345';
    const beforeTrip = buildRoutingPlan({
      newMessage: 'State Newton second law of motion.',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      explanationMode: 'simple',
      language: 'english',
    });
    expect(beforeTrip.candidates.length).toBeGreaterThan(0);
    expect(beforeTrip.candidates[0]).toMatchObject({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
    });

    // 3 transient failures open Gemini circuit cleanly
    expect(recordProviderFailure('gemini')).toBe(false);
    expect(recordProviderFailure('gemini')).toBe(false);
    expect(recordProviderFailure('gemini')).toBe(true);
    expect(isProviderCircuitOpen('gemini')).toBe(true);
    expect(getProviderCircuitSnapshot().gemini.consecutiveFailures).toBe(3);

    const whileOpen = buildRoutingPlan({
      newMessage: 'State Newton second law of motion.',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      explanationMode: 'simple',
      language: 'english',
    });
    expect(whileOpen.candidates).toHaveLength(0);

    recordProviderSuccess('gemini');
    expect(isProviderCircuitOpen('gemini')).toBe(false);
  });

  it('enforces demo quota, concurrency cap, and reservation reconciliation cleanly', async () => {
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

    await budgetLedger.reconcileBudgetReservation({ requestId: second.requestId, status: 'released' });
    await budgetLedger.reconcileBudgetReservation({ requestId: fourth.requestId, status: 'released' });
  });

  it('returns admin telemetry cleanly without leaking secrets and blocks unauthorized roles', async () => {
    const now = new Date().toISOString();
    demoStore.tokenUsage.push(
      {
        id: 'tok-p10-1',
        schoolId: 'demo-school-001',
        studentId: 'demo-student-001',
        conversationId: 'conv-1',
        promptTokens: 250,
        completionTokens: 150,
        model: 'gemini-3.5-flash-lite',
        provider: 'gemini',
        difficulty: 'easy',
        estimatedCostUsd: 0.000085,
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
        model: 'gemini-3.5-flash-lite',
        provider: 'gemini',
        difficulty: 'medium',
        estimatedCostUsd: 0.00021,
        latencyMs: 780,
        usedOcr: false,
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
      estimatedCostUsd: 0.000085,
    });
    recordOcrAttemptTelemetry({ schoolId: 'demo-school-001', succeeded: true });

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
    expect(telemetry.averageLatencyMs).toBeGreaterThan(0);
    expect(telemetry.perStudentUsage).toHaveLength(2);

    const serialized = JSON.stringify(adminRes.body);
    expect(serialized).not.toMatch(/GEMINI_API_KEY|SUPABASE_SECRET_KEY|sb_secret_|AIza/);
  });
});
