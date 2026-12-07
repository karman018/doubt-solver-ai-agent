import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  buildOpenAIChatParams,
  buildOpenAIMultimodalUserContent,
  estimateTokenCostUsd,
  isOpenAIReasoningModel,
  isProviderPermittedByPolicy,
  PROVIDER_COMPLIANCE_PROFILES,
} from '../services/ai/provider.adapter';
import { buildRoutingPlan, classifyQuestionDifficulty } from '../services/ai/model.router';
import { aiService, StreamAttemptError } from '../services/ai/ai.service';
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
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_MODEL_EASY: process.env.OPENAI_MODEL_EASY,
  OPENAI_MODEL_MEDIUM: process.env.OPENAI_MODEL_MEDIUM,
  OPENAI_MODEL_HARD: process.env.OPENAI_MODEL_HARD,
  CUSTOM_LLM_API_KEY: process.env.CUSTOM_LLM_API_KEY,
  CUSTOM_LLM_BASE_URL: process.env.CUSTOM_LLM_BASE_URL,
  CUSTOM_LLM_MODEL_HARD: process.env.CUSTOM_LLM_MODEL_HARD,
  CUSTOM_LLM_SUPPORTS_VISION: process.env.CUSTOM_LLM_SUPPORTS_VISION,
  AI_PROVIDER: process.env.AI_PROVIDER,
  ALLOWED_AI_PROVIDERS: process.env.ALLOWED_AI_PROVIDERS,
  EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER,
  BLOCK_GEMINI_CHAT_FALLBACK: process.env.BLOCK_GEMINI_CHAT_FALLBACK,
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, val] of Object.entries(SAVED_ENV)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
});

describe('GPT-6 Luna Easy Tier Routing, Escalation & Multi-Provider Compliance', () => {
  it('routes EASY -> gpt-6-luna (low reasoning, no Gemini), MEDIUM -> existing GPT, HARD -> existing Claude', () => {
    process.env.GEMINI_API_KEY = 'synthetic-gemini-embedding-only-key';
    process.env.OPENAI_API_KEY = 'synthetic-openai-key';
    process.env.OPENAI_MODEL_MEDIUM = 'gpt-4o-mini';
    process.env.CUSTOM_LLM_API_KEY = 'synthetic-custom-claude-gateway-key';
    process.env.CUSTOM_LLM_BASE_URL = 'https://gateway.example.invalid/v1';
    process.env.CUSTOM_LLM_MODEL_HARD = 'anthropic/claude-sonnet-4';
    process.env.CUSTOM_LLM_SUPPORTS_VISION = 'true';

    // EASY -> GPT-6 Luna with low reasoning effort + 1024 output limit, ZERO Gemini candidates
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
      provider: 'openai',
      model: 'gpt-6-luna',
      tier: 'easy',
      reasoningEffort: 'low',
      maxOutputTokensOverride: 1024,
      supportsVision: true,
    });
    expect(easyPlan.candidates.some((c) => c.provider === 'gemini')).toBe(false);

    // MEDIUM -> existing GPT model (gpt-4o-mini) preserved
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
      provider: 'openai',
      model: 'gpt-4o-mini',
      tier: 'medium',
    });
    expect(medPlan.candidates.some((c) => c.provider === 'gemini')).toBe(false);

    // HARD -> existing Claude model (anthropic/claude-sonnet-4 via custom_openai) preserved
    const hardPlan = buildRoutingPlan({
      newMessage: 'Derive Biot-Savart law expression and prove magnetic field at axis of circular loop.',
      explanationMode: 'exam',
      subjectName: 'Physics',
      classLevel: 12,
      hasImage: false,
      language: 'english',
    });
    expect(hardPlan.assessment.difficulty).toBe('hard');
    expect(hardPlan.candidates[0]).toMatchObject({
      provider: 'custom_openai',
      model: 'anthropic/claude-sonnet-4',
      tier: 'hard',
    });
    expect(hardPlan.candidates.some((c) => c.provider === 'gemini')).toBe(false);
  });

  it('sends max_completion_tokens, reasoning_effort="low", and store=false for gpt-6-luna while preserving diagram parity', () => {
    expect(isOpenAIReasoningModel('gpt-6-luna')).toBe(true);
    expect(isOpenAIReasoningModel('gpt-4o-mini')).toBe(false);

    const lunaParams = buildOpenAIChatParams({
      provider: 'openai',
      model: 'gpt-6-luna',
      messages: [],
      stream: true,
      includeUsage: true,
      maxTokensOverride: 1024,
      reasoningEffort: 'low',
      platformSettings: { temperature: 0.35, maxOutputTokens: 2048 },
    }) as Record<string, unknown>;

    expect(lunaParams.model).toBe('gpt-6-luna');
    expect(lunaParams.max_completion_tokens).toBe(1024);
    expect(lunaParams.max_tokens).toBeUndefined();
    expect(lunaParams.reasoning_effort).toBe('low');
    expect(lunaParams.temperature).toBeUndefined();
    expect(lunaParams.store).toBe(false);
    expect(lunaParams.stream_options).toEqual({ include_usage: true });

    const multimodal = buildOpenAIMultimodalUserContent(
      'Explain ray tracing through convex lens.',
      true,
      { mimeType: 'image/jpeg', data: 'QUJD' },
      [
        {
          visualId: 'fig-lens-01',
          label: 'Ray Optics Figure 9.2 (NCERT Class 12, Page 14)',
          mimeType: 'image/png',
          dataBase64: 'REVG',
        },
      ]
    );
    expect(Array.isArray(multimodal)).toBe(true);
    const parts = multimodal as Array<{ type: string; text?: string }>;
    expect(parts.some((p) => p.text?.includes('RETRIEVED_SOURCE_FIGURE'))).toBe(true);
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(2);
  });

  it('escalates borderline comparisons pre-call and low-confidence gpt-6-luna outputs cleanly to Medium without Gemini fallback', async () => {
    process.env.GEMINI_API_KEY = 'synthetic-gemini-key';
    process.env.OPENAI_API_KEY = 'synthetic-openai-key';
    process.env.OPENAI_MODEL_MEDIUM = 'gpt-4o-mini';

    // 1. Pre-call escalation guard: conceptual comparison skips cheap easy tier
    const comparePlan = buildRoutingPlan({
      newMessage: 'Compare endothermic and exothermic reactions.',
      explanationMode: 'simple',
      subjectName: 'Chemistry',
      classLevel: 11,
      hasImage: false,
      language: 'english',
    });
    expect(comparePlan.assessment.difficulty).toBe('easy');
    expect(comparePlan.escalationReason).toBe('conceptual_comparison_escalation');
    expect(comparePlan.candidates[0]).toMatchObject({
      provider: 'openai',
      model: 'gpt-4o-mini',
      tier: 'medium',
    });

    // 2. Runtime escalation: if gpt-6-luna hits empty/low-confidence before delta, escalates to medium and logs telemetry
    const svc = aiService as unknown as {
      streamOpenAIAttempt: (...args: unknown[]) => Promise<unknown>;
    };

    const attemptedModels: string[] = [];

    vi.spyOn(svc, 'streamOpenAIAttempt').mockImplementation(async (...args: unknown[]) => {
      const res = args[1] as { write: (s: string) => void; end: () => void };
      const candidate = args[3] as { provider: string; model: string; tier: string; reasoningEffort?: string };
      attemptedModels.push(`${candidate.provider}:${candidate.model}`);
      if (candidate.model === 'gpt-6-luna') {
        throw new StreamAttemptError(
          'Low-confidence easy response; escalating.',
          false,
          true,
          'Escalating to stronger model.',
          'empty_response'
        );
      }
      res.write('data: {"status":"streaming"}\n\n');
      res.write('data: {"delta":"Clear step-by-step verified explanation."}\n\n');
      res.write('data: {"done":true,"finishReason":"STOP"}\n\n');
      res.end();
      return {
        content: 'Clear step-by-step verified explanation.',
        promptTokens: 320,
        completionTokens: 180,
        model: candidate.model,
        provider: candidate.provider,
        difficulty: 'easy',
        escalationReason: 'easy_to_next_due_to_empty_response',
        estimatedCostUsd: estimateTokenCostUsd({
          model: candidate.model,
          provider: candidate.provider,
          promptTokens: 320,
          completionTokens: 180,
        }),
        isDemo: false,
        finishReason: 'STOP',
      };
    });

    const mockRes = {
      headersSent: false,
      writableEnded: false,
      setHeader: () => mockRes,
      flushHeaders: () => {},
      write: () => true,
      end: () => {
        mockRes.writableEnded = true;
      },
      on: () => mockRes,
      off: () => mockRes,
    };

    const result = await aiService.streamResponse(
      {
        conversationHistory: [],
        newMessage: 'What is inertia?',
        classLevel: 11,
        subjectName: 'Physics',
        language: 'english',
        explanationMode: 'simple',
      },
      mockRes as never
    );

    expect(attemptedModels).toEqual(['openai:gpt-6-luna', 'openai:gpt-4o-mini']);
    expect(result.model).toBe('gpt-4o-mini');
    expect(result.escalationReason).toBe('easy_to_next_due_to_empty_response');
    expect(result.estimatedCostUsd).toBeGreaterThan(0);
  });

  it('keeps GPT-6 Luna configurable via Platform Owner AI Control Center validation', () => {
    const updated = validateAndMergePlatformAiConfig(
      DEFAULT_PLATFORM_AI_SETTINGS,
      {
        easyModel: 'gpt-6-luna',
        easyReasoningEffort: 'low',
        easyMaxOutputTokens: 1024,
        blockGeminiChatFallback: true,
        globalDailySchoolTokenCeiling: 1_500_000,
        globalDailyStudentTokenCeiling: 40_000,
      },
      'owner-audit'
    );

    expect(updated.easyModel).toBe('gpt-6-luna');
    expect(updated.easyReasoningEffort).toBe('low');
    expect(updated.easyMaxOutputTokens).toBe(1024);
    expect(updated.blockGeminiChatFallback).toBe(true);
    expect(updated.globalDailySchoolTokenCeiling).toBe(1_500_000);
    expect(updated.globalDailyStudentTokenCeiling).toBe(40_000);
  });

  it('evaluates 36 synthetic school-level questions across Physics, Chemistry, Maths, Gujarati, diagrams & images with accurate cost estimates and zero minors PII', async () => {
    process.env.OPENAI_API_KEY = 'synthetic-openai-key';
    process.env.GEMINI_API_KEY = 'synthetic-gemini-embedding-key';
    process.env.CUSTOM_LLM_API_KEY = 'synthetic-claude-gateway-key';
    process.env.CUSTOM_LLM_BASE_URL = 'https://gateway.example.invalid/v1';
    process.env.CUSTOM_LLM_MODEL_HARD = 'anthropic/claude-sonnet-4';
    process.env.CUSTOM_LLM_SUPPORTS_VISION = 'true';
    process.env.OPENAI_MODEL_MEDIUM = 'gpt-4o-mini';
    process.env.EMBEDDING_PROVIDER = 'local';

    // Select 36 diverse synthetic questions covering Physics, Chemistry, Maths, Gujarati Unicode,
    // Roman Gujarati, Diagram/Image, Easy/Medium/Hard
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
      expect(plan.candidates.some((c) => c.provider === 'gemini')).toBe(false);

      if (cls.difficulty === 'easy' && !plan.escalationReason) {
        expect(plan.candidates[0].model).toBe('gpt-6-luna');
        expect(plan.candidates[0].reasoningEffort).toBe('low');
      } else if (cls.difficulty === 'medium') {
        expect(plan.candidates[0].model).toBe('gpt-4o-mini');
      } else if (cls.difficulty === 'hard') {
        expect(plan.candidates[0].model).toBe('anthropic/claude-sonnet-4');
      }
    }

    expect(routedCounts.easy + routedCounts.medium + routedCounts.hard).toBe(36);
    expect(routedCounts.easy).toBeGreaterThan(0);
    expect(routedCounts.medium).toBeGreaterThan(0);
    expect(routedCounts.hard).toBeGreaterThan(0);

    // Offline synthetic pipeline pass (zero PII, preserves Gujarati/Diagram/Citation pipelines)
    const report = await runBenchmarkSuite({ sampleLimit: 36 });
    expect(report.mode).toBe('offline_pipeline');
    expect(report.evaluatedCount).toBe(36);
    expect(report.pipelinePassedCount).toBe(36);

    // Per-model cost estimator verification
    expect(
      estimateTokenCostUsd({ model: 'gpt-6-luna', provider: 'openai', promptTokens: 1_000_000, completionTokens: 1_000_000 })
    ).toBe(0.6);
    expect(
      estimateTokenCostUsd({ model: 'gpt-4o-mini', provider: 'openai', promptTokens: 1_000_000, completionTokens: 1_000_000 })
    ).toBe(0.75);
    expect(
      estimateTokenCostUsd({ model: 'anthropic/claude-sonnet-4', provider: 'custom_openai', promptTokens: 1_000_000, completionTokens: 1_000_000 })
    ).toBe(18);
  });

  it('maintains 768-dim embedding compatibility & blocks mismatched latent spaces', () => {
    expect(EMBEDDING_DIM).toBe(768);
    expect(isDenseNeuralEmbeddingProvider('openai')).toBe(true);
    expect(isProviderPermittedByPolicy('gemini')).toBe(false);
    expect(isProviderPermittedByPolicy('gemini', { pilotGeminiDisabled: false })).toBe(false);
    expect(PROVIDER_COMPLIANCE_PROFILES.gemini.selfServeUnder18Allowed).toBe(false);

    process.env.EMBEDDING_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'synthetic-openai-key';
    process.env.ALLOWED_AI_PROVIDERS = 'openai';

    expect(getConfiguredEmbeddingProvider()).toBe('openai');
    expect(getConfiguredEmbeddingMetadata().vectorSpaceKey).toBe('openai:text-embedding-3-small:768');
    expect(
      areEmbeddingSpacesCompatible('gemini:gemini-embedding-001:768', 'openai:text-embedding-3-small:768')
    ).toBe(false);
  });
});
