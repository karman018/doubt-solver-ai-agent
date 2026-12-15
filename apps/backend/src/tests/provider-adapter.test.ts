import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  estimateTokenCostUsd,
  isGeminiDisabledForPilot,
  isLocalOcrOnlyPilot,
  isProviderPermittedByPolicy,
  PROVIDER_COMPLIANCE_PROFILES,
} from '../services/ai/provider.adapter';
import { buildRoutingPlan, classifyQuestionDifficulty } from '../services/ai/model.router';
import { validateAndMergePlatformAiConfig } from '../services/platform-config.service';
import { DEFAULT_PLATFORM_AI_SETTINGS } from '../demo/data';
import {
  areEmbeddingSpacesCompatible,
  EMBEDDING_DIM,
  getConfiguredEmbeddingMetadata,
  getConfiguredEmbeddingProvider,
  isDenseNeuralEmbeddingProvider,
} from '../services/rag/embedder';
import { BENCHMARK_QUESTIONS } from '../benchmarks/questions';
import { runBenchmarkSuite } from '../benchmarks/runner';

const SAVED_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL,
  GEMINI_MODEL_EASY: process.env.GEMINI_MODEL_EASY,
  GEMINI_MODEL_MEDIUM: process.env.GEMINI_MODEL_MEDIUM,
  GEMINI_MODEL_HARD: process.env.GEMINI_MODEL_HARD,
  GEMINI_FALLBACK_MODEL: process.env.GEMINI_FALLBACK_MODEL,
  ALLOWED_AI_PROVIDERS: process.env.ALLOWED_AI_PROVIDERS,
  EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER,
  PILOT_GEMINI_DISABLED: process.env.PILOT_GEMINI_DISABLED,
  PILOT_LOCAL_OCR_ONLY: process.env.PILOT_LOCAL_OCR_ONLY,
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, val] of Object.entries(SAVED_ENV)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
});

describe('Google Gemini Provider Adapter, Multimodal Routing & Benchmark Parity', () => {
  it('routes Easy/Medium/Hard questions cleanly to Google Gemini without OpenAI/Claude providers', () => {
    process.env.GEMINI_API_KEY = 'AIzaSySyntheticGeminiTestKey12345';

    expect(isGeminiDisabledForPilot()).toBe(false);
    expect(isLocalOcrOnlyPilot()).toBe(false);
    expect(isProviderPermittedByPolicy('gemini')).toBe(true);
    expect(isProviderPermittedByPolicy('openai')).toBe(false);
    expect(isProviderPermittedByPolicy('custom_openai')).toBe(false);

    const easyPlan = buildRoutingPlan({
      newMessage: 'What is Snell law of refraction?',
      explanationMode: 'simple',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      language: 'english',
    });
    expect(easyPlan.assessment.difficulty).toBe('easy');
    expect(easyPlan.candidates[0]).toMatchObject({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      tier: 'easy',
      supportsVision: true,
      thinkingLevel: 'minimal',
      maxOutputTokensOverride: 1280,
    });

    const medPlan = buildRoutingPlan({
      newMessage: 'Calculate net force on a 5 kg block with 3 m/s^2 acceleration.',
      explanationMode: 'steps',
      subjectName: 'Physics',
      classLevel: 11,
      hasImage: false,
      language: 'english',
    });
    expect(medPlan.assessment.difficulty).toBe('medium');
    expect(medPlan.candidates[0]).toMatchObject({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      tier: 'medium',
      supportsVision: true,
    });
  });

  it('keeps Gemini settings configurable via Platform Owner validation', () => {
    const updated = validateAndMergePlatformAiConfig(
      DEFAULT_PLATFORM_AI_SETTINGS,
      {
        activeModel: 'gemini-3.5-flash-lite',
        fallbackEnabled: true,
        fallbackModel: 'gemini-2.5-flash-lite',
        pilotGeminiDisabled: false,
        localOcrOnly: false,
        globalDailyStudentTokenCeiling: 40_000,
      },
      'owner-audit'
    );

    expect(updated.activeModel).toBe('gemini-3.5-flash-lite');
    expect(updated.fallbackModel).toBe('gemini-2.5-flash-lite');
    expect(updated.pilotGeminiDisabled).toBe(false);
    expect(updated.localOcrOnly).toBe(false);
    expect(updated.globalDailyStudentTokenCeiling).toBe(40_000);
  });

  it('evaluates 36 synthetic questions across Physics, Chemistry, Maths, Gujarati, and diagrams cleanly', async () => {
    process.env.GEMINI_API_KEY = 'AIzaSySyntheticGeminiTestKey12345';
    process.env.EMBEDDING_PROVIDER = 'local';

    const picked = [
      ...BENCHMARK_QUESTIONS.filter((q) => q.subjectName === 'Physics').slice(0, 12),
      ...BENCHMARK_QUESTIONS.filter((q) => q.subjectName === 'Chemistry').slice(0, 8),
      ...BENCHMARK_QUESTIONS.filter((q) => q.subjectName === 'Mathematics').slice(0, 8),
      ...BENCHMARK_QUESTIONS.filter((q) => q.category === 'gujarati_unicode').slice(0, 4),
      ...BENCHMARK_QUESTIONS.filter((q) => q.category === 'roman_gujarati').slice(0, 2),
      ...BENCHMARK_QUESTIONS.filter((q) => q.category === 'image_diagram').slice(0, 2),
    ];
    expect(picked.length).toBe(36);

    const routedCounts = { easy: 0, medium: 0, hard: 0 };
    for (const q of picked) {
      const cls = classifyQuestionDifficulty({
        newMessage: q.prompt,
        explanationMode: q.explanationMode,
        subjectName: q.subjectName,
        classLevel: q.classLevel,
        hasImage: Boolean(q.hasDiagramPrompt),
        language: q.expectedLanguage,
      });
      routedCounts[cls.difficulty] += 1;

      const plan = buildRoutingPlan({
        newMessage: q.prompt,
        explanationMode: q.explanationMode,
        subjectName: q.subjectName,
        classLevel: q.classLevel,
        hasImage: Boolean(q.hasDiagramPrompt),
        language: q.expectedLanguage,
      });

      expect(plan.candidates.length).toBeGreaterThan(0);
      expect(plan.candidates[0].provider).toBe('gemini');
      expect(plan.candidates[0].supportsVision).toBe(true);
    }

    expect(routedCounts.easy + routedCounts.medium + routedCounts.hard).toBe(36);

    const report = await runBenchmarkSuite({ sampleLimit: 36 });
    expect(report.mode).toBe('offline_pipeline');
    expect(report.evaluatedCount).toBe(36);
    expect(report.pipelinePassedCount).toBe(36);

    expect(
      estimateTokenCostUsd({
        model: 'gemini-3.5-flash-lite',
        provider: 'gemini',
        promptTokens: 1_000_000,
        completionTokens: 1_000_000,
      })
    ).toBe(0.5);
  });

  it('maintains 768-dim Gemini embedding compatibility & blocks mismatched latent spaces', () => {
    expect(EMBEDDING_DIM).toBe(768);
    expect(isDenseNeuralEmbeddingProvider('gemini')).toBe(true);
    expect(isProviderPermittedByPolicy('gemini')).toBe(true);
    expect(PROVIDER_COMPLIANCE_PROFILES.gemini.supportsVision).toBe(true);

    process.env.EMBEDDING_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'AIzaSySyntheticGeminiTestKey12345';

    expect(getConfiguredEmbeddingProvider()).toBe('gemini');
    expect(getConfiguredEmbeddingMetadata().vectorSpaceKey).toBe('gemini:gemini-embedding-001:768');
    expect(
      areEmbeddingSpacesCompatible('gemini:gemini-embedding-001:768', 'gemini:gemini-embedding-001:768')
    ).toBe(true);
    expect(
      areEmbeddingSpacesCompatible('openai:text-embedding-3-small:768', 'gemini:gemini-embedding-001:768')
    ).toBe(false);
  });
});
