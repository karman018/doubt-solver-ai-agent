import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { demoStore, DEFAULT_PLATFORM_AI_SETTINGS } from '../demo/data';
import { buildRoutingPlan, classifyQuestionDifficulty } from '../services/ai/model.router';
import {
  estimateTokenCostUsd,
  isGeminiDisabledForPilot,
  isProviderPermittedByPolicy,
  PUBLISHED_MODEL_PRICING_USD_PER_1M,
} from '../services/ai/provider.adapter';
import { buildSystemPrompt } from '../services/ai/prompt.builder';
import {
  areEmbeddingSpacesCompatible,
  getConfiguredEmbeddingMetadata,
  LEGACY_GEMINI_EMBEDDING_SPACE_KEY,
} from '../services/rag/embedder';
import { ragService } from '../services/rag/rag.service';
import { extractDocumentText } from '../services/rag/pdf.extractor';
import { aiService } from '../services/ai/ai.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const OWNER = 'Bearer demo-owner-token-001';
const STUDENT = 'Bearer demo-student-token-001';
const STUDENT_2 = 'Bearer demo-student-token-002';
const TEACHER = 'Bearer demo-teacher-token-001';

const SYNTHETIC_52_CASES: Array<{
  id: number;
  category: string;
  subject: string;
  classLevel: 11 | 12;
  language: 'english' | 'gujarati';
  mode: 'simple' | 'detailed' | 'steps' | 'exam' | 'practice';
  question: string;
  expectedDifficultyAtLeast?: 'easy' | 'medium' | 'hard';
}> = [
  // Easy Physics (1-5)
  { id: 1, category: 'Easy Physics', subject: 'Physics', classLevel: 11, language: 'english', mode: 'simple', question: 'What is SI unit of force?' },
  { id: 2, category: 'Easy Physics', subject: 'Physics', classLevel: 11, language: 'english', mode: 'simple', question: 'State Hooke law.' },
  { id: 3, category: 'Easy Physics', subject: 'Physics', classLevel: 12, language: 'english', mode: 'simple', question: 'Define electric flux.' },
  { id: 4, category: 'Easy Physics', subject: 'Physics', classLevel: 11, language: 'english', mode: 'simple', question: 'What is escape velocity?' },
  { id: 5, category: 'Easy Physics', subject: 'Physics', classLevel: 12, language: 'english', mode: 'simple', question: 'Define refractive index.' },
  // Medium Physics (6-9)
  { id: 6, category: 'Medium Physics', subject: 'Physics', classLevel: 11, language: 'english', mode: 'steps', question: 'Find acceleration of 5 kg mass under 20 N force.', expectedDifficultyAtLeast: 'medium' },
  { id: 7, category: 'Medium Physics', subject: 'Physics', classLevel: 12, language: 'english', mode: 'detailed', question: 'Compare convex lens and concave lens image formation across focal lengths.', expectedDifficultyAtLeast: 'medium' },
  { id: 8, category: 'Medium Physics', subject: 'Physics', classLevel: 12, language: 'english', mode: 'steps', question: 'Calculate potential at 10 cm from 2 uC charge.', expectedDifficultyAtLeast: 'medium' },
  { id: 9, category: 'Medium Physics', subject: 'Physics', classLevel: 11, language: 'english', mode: 'steps', question: 'Find work done lifting 10 kg by 5 m vertically.', expectedDifficultyAtLeast: 'medium' },
  // Hard Physics (10-13)
  { id: 10, category: 'Hard Physics', subject: 'Physics', classLevel: 12, language: 'english', mode: 'exam', question: 'Derive the expression for electric field on the equatorial plane of an electric dipole and prove its direction.', expectedDifficultyAtLeast: 'hard' },
  { id: 11, category: 'Hard Physics', subject: 'Physics', classLevel: 12, language: 'english', mode: 'exam', question: 'Use Gauss law and Kirchhoff loop rule to derive impedance and resonance in a series LCR circuit.', expectedDifficultyAtLeast: 'hard' },
  { id: 12, category: 'Hard Physics', subject: 'Physics', classLevel: 12, language: 'english', mode: 'steps', question: '(a) State Biot-Savart law. (b) Derive magnetic field along axis of circular loop carrying current I.', expectedDifficultyAtLeast: 'hard' },
  { id: 13, category: 'Hard Physics', subject: 'Physics', classLevel: 11, language: 'english', mode: 'exam', question: 'Derive Carnot cycle efficiency and show that entropy change over a reversible cycle is zero.', expectedDifficultyAtLeast: 'hard' },
  // Easy Chemistry (14-17)
  { id: 14, category: 'Easy Chemistry', subject: 'Chemistry', classLevel: 11, language: 'english', mode: 'simple', question: 'What is Avogadro number?' },
  { id: 15, category: 'Easy Chemistry', subject: 'Chemistry', classLevel: 11, language: 'english', mode: 'simple', question: 'Write formula of molarity.' },
  { id: 16, category: 'Easy Chemistry', subject: 'Chemistry', classLevel: 12, language: 'english', mode: 'simple', question: 'Define Faraday constant.' },
  { id: 17, category: 'Easy Chemistry', subject: 'Chemistry', classLevel: 11, language: 'english', mode: 'simple', question: 'What is oxidation state of oxygen in H2O?' },
  // Organic Chemistry (18-21)
  { id: 18, category: 'Organic Chemistry', subject: 'Chemistry', classLevel: 12, language: 'english', mode: 'detailed', question: 'Explain SN1 vs SN2 reaction mechanism with stereochemistry inversion.', expectedDifficultyAtLeast: 'medium' },
  { id: 19, category: 'Organic Chemistry', subject: 'Chemistry', classLevel: 12, language: 'english', mode: 'exam', question: 'Show Cannizzaro reaction mechanism and compare with Aldol condensation.', expectedDifficultyAtLeast: 'hard' },
  { id: 20, category: 'Organic Chemistry', subject: 'Chemistry', classLevel: 11, language: 'english', mode: 'detailed', question: 'Write IUPAC name and structural isomerism of C4H9Br.', expectedDifficultyAtLeast: 'medium' },
  { id: 21, category: 'Organic Chemistry', subject: 'Chemistry', classLevel: 12, language: 'english', mode: 'detailed', question: 'Why is phenol more acidic than ethanol? Explain with resonance structures.', expectedDifficultyAtLeast: 'medium' },
  // Mathematics (22-26)
  { id: 22, category: 'Mathematics', subject: 'Mathematics', classLevel: 11, language: 'english', mode: 'simple', question: 'Write quadratic formula for ax^2 + bx + c = 0.' },
  { id: 23, category: 'Mathematics', subject: 'Mathematics', classLevel: 12, language: 'english', mode: 'steps', question: 'Integrate int x * e^x dx by parts and verify the antiderivative.', expectedDifficultyAtLeast: 'hard' },
  { id: 24, category: 'Mathematics', subject: 'Mathematics', classLevel: 12, language: 'english', mode: 'exam', question: 'Solve the differential equation dy/dx + y tan x = sec x and prove uniqueness.', expectedDifficultyAtLeast: 'hard' },
  { id: 25, category: 'Mathematics', subject: 'Mathematics', classLevel: 12, language: 'english', mode: 'steps', question: 'Find determinant and matrix inverse of [[2,1],[5,3]].', expectedDifficultyAtLeast: 'hard' },
  { id: 26, category: 'Mathematics', subject: 'Mathematics', classLevel: 11, language: 'english', mode: 'steps', question: 'Find the sum of first 20 terms of AP 3, 7, 11, ...', expectedDifficultyAtLeast: 'medium' },
  // Multistep Numerical (27-30)
  { id: 27, category: 'Multistep Numerical', subject: 'Physics', classLevel: 12, language: 'english', mode: 'steps', question: '(a) Two point charges +3 uC and -3 uC are 20 cm apart. Find E at midpoint. (b) Find force on -1.5 nC test charge.', expectedDifficultyAtLeast: 'hard' },
  { id: 28, category: 'Multistep Numerical', subject: 'Chemistry', classLevel: 12, language: 'english', mode: 'steps', question: 'Using Nernst equation calculate EMF of Zn/Cu cell at 298 K when [Zn2+] = 0.1 M and [Cu2+] = 0.01 M.', expectedDifficultyAtLeast: 'hard' },
  { id: 29, category: 'Multistep Numerical', subject: 'Physics', classLevel: 11, language: 'english', mode: 'steps', question: 'A 2 kg block slides down 30 degree incline of length 4 m with mu = 0.2. Calculate acceleration and final velocity.', expectedDifficultyAtLeast: 'medium' },
  { id: 30, category: 'Multistep Numerical', subject: 'Mathematics', classLevel: 12, language: 'english', mode: 'steps', question: 'A bag has 4 red and 6 black balls. Two drawn without replacement. Find probability both red? Or one each?', expectedDifficultyAtLeast: 'hard' },
  // Biology (31-34)
  { id: 31, category: 'Biology', subject: 'Biology', classLevel: 11, language: 'english', mode: 'simple', question: 'What is powerhouse of the cell?' },
  { id: 32, category: 'Biology', subject: 'Biology', classLevel: 11, language: 'english', mode: 'detailed', question: 'Explain Krebs cycle and glycolysis ATP yield in aerobic respiration.', expectedDifficultyAtLeast: 'medium' },
  { id: 33, category: 'Biology', subject: 'Biology', classLevel: 12, language: 'english', mode: 'exam', question: 'Describe DNA transcription and translation steps in eukaryotes.', expectedDifficultyAtLeast: 'hard' },
  { id: 34, category: 'Biology', subject: 'Biology', classLevel: 12, language: 'english', mode: 'detailed', question: 'Explain Hardy-Weinberg equilibrium and five factors affecting allele frequency.', expectedDifficultyAtLeast: 'medium' },
  // Gujarati explanations & queries (35-38)
  { id: 35, category: 'Gujarati', subject: 'Physics', classLevel: 11, language: 'gujarati', mode: 'simple', question: 'ન્યુટનનો ગતિનો બીજો નિયમ શું છે?' },
  { id: 36, category: 'Gujarati', subject: 'Physics', classLevel: 12, language: 'gujarati', mode: 'exam', question: 'વિદ્યુત ડાયપોલના અક્ષ પર વિદ્યુતક્ષેત્રનું સમીકરણ તારવો અને સાબિત કરો.', expectedDifficultyAtLeast: 'hard' },
  { id: 37, category: 'Gujarati', subject: 'Mathematics', classLevel: 12, language: 'gujarati', mode: 'steps', question: 'સંકલન અને વિકલન વચ્ચેનો સંબંધ સમજાવો.', expectedDifficultyAtLeast: 'hard' },
  { id: 38, category: 'Gujarati', subject: 'Biology', classLevel: 11, language: 'gujarati', mode: 'detailed', question: 'પ્રકાશસંશ્લેષણ પ્રક્રિયાની ક્રિયાવિધિ વિસ્તારથી સમજાવો.', expectedDifficultyAtLeast: 'medium' },
  // Roman Gujarati (39-42)
  { id: 39, category: 'Roman Gujarati', subject: 'Physics', classLevel: 11, language: 'gujarati', mode: 'simple', question: 'Newton no bijo niyam F=ma samjavo' },
  { id: 40, category: 'Roman Gujarati', subject: 'Physics', classLevel: 11, language: 'gujarati', mode: 'detailed', question: 'Step 2 samajh nahi aaya, fari samjavo gravitation law', expectedDifficultyAtLeast: 'hard' },
  { id: 41, category: 'Roman Gujarati', subject: 'Chemistry', classLevel: 12, language: 'gujarati', mode: 'simple', question: 'SN1 ane SN2 reaction mechanism vachche su farak che?' },
  { id: 42, category: 'Roman Gujarati', subject: 'Mathematics', classLevel: 11, language: 'gujarati', mode: 'steps', question: 'sin^2 x + cos^2 x = 1 verify karo', expectedDifficultyAtLeast: 'medium' },
  // Equations & Chemical symbols (43-46)
  { id: 43, category: 'Equations & Symbols', subject: 'Chemistry', classLevel: 11, language: 'english', mode: 'simple', question: 'Balance H2 + O2 -> H2O and give molar mass of H2O.' },
  { id: 44, category: 'Equations & Symbols', subject: 'Physics', classLevel: 12, language: 'english', mode: 'steps', question: 'Compute x^2 + 2x + 1/2 = 0 roots for capacitor discharge.', expectedDifficultyAtLeast: 'medium' },
  { id: 45, category: 'Equations & Symbols', subject: 'Chemistry', classLevel: 12, language: 'english', mode: 'steps', question: 'Calculate pH of 10^-3 M HCl and 10^-4 M NaOH solutions.', expectedDifficultyAtLeast: 'medium' },
  { id: 46, category: 'Equations & Symbols', subject: 'Physics', classLevel: 11, language: 'english', mode: 'simple', question: 'State dimensional formula of G = F r^2 / (m1 m2).' },
  // Conceptual comparisons & Practice (47-52)
  { id: 47, category: 'Comparison Escalation', subject: 'Chemistry', classLevel: 11, language: 'english', mode: 'simple', question: 'Compare ionic bond and covalent bond stability.' },
  { id: 48, category: 'Comparison Escalation', subject: 'Physics', classLevel: 12, language: 'english', mode: 'simple', question: 'Distinguish between interference and diffraction of light waves.' },
  { id: 49, category: 'Practice Mode', subject: 'Mathematics', classLevel: 11, language: 'english', mode: 'practice', question: 'Give me an easy practice question on straight lines.' },
  { id: 50, category: 'Follow-up Confusion', subject: 'Physics', classLevel: 12, language: 'english', mode: 'simple', question: 'Still confused, re-explain Gauss law symmetry!', expectedDifficultyAtLeast: 'hard' },
  { id: 51, category: 'Missing Source Case', subject: 'Physics', classLevel: 12, language: 'english', mode: 'simple', question: 'What is quantum chromodynamics gluon confinement?' },
  { id: 52, category: 'Diagram Text Case', subject: 'Physics', classLevel: 11, language: 'english', mode: 'steps', question: 'Find acceleration of 5 kg block on frictionless pulley shown in figure.', expectedDifficultyAtLeast: 'medium' },
];

describe('Gemini-Free Multi-Model Migration Acceptance Suite (52 Cases + Tests A-T)', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const key of [
      'NODE_ENV',
      'OPENAI_API_KEY',
      'OPENAI_MODEL_EASY',
      'OPENAI_MODEL_MEDIUM',
      'OPENAI_MODEL_HARD',
      'CUSTOM_LLM_API_KEY',
      'CUSTOM_LLM_BASE_URL',
      'CUSTOM_LLM_MODEL_HARD',
      'GEMINI_API_KEY',
      'PILOT_GEMINI_DISABLED',
      'EMBEDDING_PROVIDER',
      'ALLOWED_AI_PROVIDERS',
    ]) {
      savedEnv[key] = process.env[key];
    }
    const mod = await import('../index');
    app = mod.default;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    demoStore.platformAiSettings = {
      ...DEFAULT_PLATFORM_AI_SETTINGS,
      featureFlags: { ...DEFAULT_PLATFORM_AI_SETTINGS.featureFlags },
    };
    demoStore.tokenUsage.length = 0;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('evaluates all 52 synthetic multi-subject/Gujarati/equation cases with zero Gemini routing (Tests A, B, D, E, F)', () => {
    process.env.OPENAI_API_KEY = 'synthetic-openai-key';
    process.env.OPENAI_MODEL_EASY = 'gpt-6-luna';
    process.env.OPENAI_MODEL_MEDIUM = 'gpt-6.1-terra';
    process.env.OPENAI_MODEL_HARD = 'gpt-4o';
    process.env.CUSTOM_LLM_API_KEY = 'synthetic-claude-key';
    process.env.CUSTOM_LLM_BASE_URL = 'https://openrouter.ai/api/v1';
    process.env.CUSTOM_LLM_MODEL_HARD = 'anthropic/claude-sonnet-5.5';
    delete process.env.GEMINI_API_KEY;

    expect(SYNTHETIC_52_CASES).toHaveLength(52);
    expect(isGeminiDisabledForPilot()).toBe(true);
    expect(isProviderPermittedByPolicy('gemini')).toBe(false);

    let easyCount = 0;
    let mediumCount = 0;
    let hardCount = 0;

    for (const tc of SYNTHETIC_52_CASES) {
      const plan = buildRoutingPlan({
        newMessage: tc.question,
        explanationMode: tc.mode,
        subjectName: tc.subject,
        classLevel: tc.classLevel,
        hasImage: false,
        language: tc.language,
      });

      expect(plan.candidates.length).toBeGreaterThan(0);
      expect(plan.candidates.some((c) => c.provider === 'gemini')).toBe(false);

      const primary = plan.candidates[0];
      if (plan.assessment.difficulty === 'easy' && !plan.escalationReason) {
        easyCount += 1;
        expect(primary.provider).toBe('openai');
        expect(primary.model).toBe('gpt-6-luna');
      } else if (
        plan.assessment.difficulty === 'medium' ||
        plan.escalationReason
      ) {
        mediumCount += 1;
        expect(primary.provider).toBe('openai');
        expect(primary.model).toBe('gpt-6.1-terra');
      } else {
        hardCount += 1;
        expect(primary.provider).toBe('custom_openai');
        expect(primary.model).toBe('anthropic/claude-sonnet-5.5');
      }

      const routedTier = plan.candidates[0].tier;
      if (tc.expectedDifficultyAtLeast === 'hard') {
        expect(plan.assessment.difficulty).toBe('hard');
      } else if (tc.expectedDifficultyAtLeast === 'medium') {
        expect(['medium', 'hard']).toContain(
          plan.escalationReason ? routedTier : plan.assessment.difficulty
        );
      }

      // Data minimization: system prompt contains no synthetic PII
      const sysPrompt = buildSystemPrompt({
        classLevel: tc.classLevel,
        subjectName: tc.subject,
        language: tc.language,
        explanationMode: tc.mode,
      });
      expect(sysPrompt).not.toContain('demo-student');
      expect(sysPrompt).not.toContain('admission');
    }

    expect(easyCount).toBeGreaterThan(5);
    expect(mediumCount).toBeGreaterThan(5);
    expect(hardCount).toBeGreaterThan(5);
  });

  it('supports Owner disabling expensive Hard-tier routing & exposes readiness without secrets (Tests C, N, P)', async () => {
    process.env.OPENAI_API_KEY = 'sk-secret-do-not-leak-123456';
    process.env.OPENAI_MODEL_EASY = 'gpt-6-luna';
    process.env.OPENAI_MODEL_MEDIUM = 'gpt-4o-mini';
    process.env.OPENAI_MODEL_HARD = 'gpt-4o';
    process.env.CUSTOM_LLM_API_KEY = 'sk-ant-secret-do-not-leak-999';
    process.env.CUSTOM_LLM_BASE_URL = 'https://api.anthropic.com/v1';
    process.env.CUSTOM_LLM_MODEL_HARD = 'claude-sonnet-5.5';

    // Patch settings cleanly via Platform Owner API
    const patchRes = await request(app)
      .patch('/api/v1/owner/ai-config')
      .set('Authorization', OWNER)
      .send({
        disableHardEscalation: true,
        globalDailyUsdBudget: 2.5,
        pilotGeminiDisabled: true,
        localOcrOnly: true,
        changeReason: 'Pilot cost control lock',
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.settings.disableHardEscalation).toBe(true);
    expect(patchRes.body.data.settings.globalDailyUsdBudget).toBe(2.5);

    const cfgRes = await request(app)
      .get('/api/v1/owner/ai-config')
      .set('Authorization', OWNER);
    expect(cfgRes.status).toBe(200);
    const bodyJson = JSON.stringify(cfgRes.body);
    expect(bodyJson).not.toContain('sk-secret-do-not-leak');
    expect(bodyJson).not.toContain('sk-ant-secret-do-not-leak');
    expect(cfgRes.body.data.providerKeyStatus.openaiConfigured).toBe(true);
    expect(cfgRes.body.data.providerKeyStatus.claudeOrCustomConfigured).toBe(true);
    expect(cfgRes.body.data.providerKeyStatus.geminiDisabledByPilot).toBe(true);

    // Hard question must now cap cleanly to budget-friendly Medium instead of Hard Claude/gpt-4o
    const cappedPlan = buildRoutingPlan(
      {
        newMessage: 'Derive Gauss law and prove Maxwell curl equations.',
        explanationMode: 'exam',
        subjectName: 'Physics',
        classLevel: 12,
        hasImage: false,
        language: 'english',
      },
      { disableHardEscalation: true, pilotGeminiDisabled: true }
    );
    expect(cappedPlan.candidates.some((c) => c.tier === 'hard')).toBe(false);
    expect(cappedPlan.candidates[0]?.model).toBe('gpt-4o-mini');
    expect(cappedPlan.escalationReason).toBe('hard_tier_disabled_by_owner');
  });

  it('prevents parallel request burst from bypassing student quota or platform USD budget (Test O)', async () => {
    demoStore.platformAiSettings = {
      ...DEFAULT_PLATFORM_AI_SETTINGS,
      globalDailyStudentTokenCeiling: 1800,
      globalDailyUsdBudget: 5,
      featureFlags: { ...DEFAULT_PLATFORM_AI_SETTINGS.featureFlags },
    };

    const convo = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-11', language: 'english' });
    const convId = convo.body.data.id;

    // Seed existing student usage at 1000 tokens -> remaining = 800, while reservation = 1200 tokens
    // First in-flight request fits (1000 < 1800), reserves 1200 -> 2200 in-flight.
    // Parallel second request fired simultaneously MUST be blocked by atomic reservation!
    const slowAiSpy = vi.spyOn(aiService, 'streamResponse').mockImplementation(async (opts, res) => {
      await new Promise((r) => setTimeout(r, 120));
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      const result = {
        content: 'Parallel quota response',
        promptTokens: 50,
        completionTokens: 20,
        model: 'gpt-6-luna',
        provider: 'openai',
        isDemo: false,
        finishReason: 'STOP',
      };
      if (opts.onBeforeEnd) await opts.onBeforeEnd(result);
      res.write(`data: ${JSON.stringify({ done: true, finishReason: 'STOP' })}\n\n`);
      res.end();
      return result;
    });

    demoStore.tokenUsage.push({
      id: 'tok-seed-1',
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      conversationId: convId,
      promptTokens: 600,
      completionTokens: 400,
      model: 'gpt-6-luna',
      createdAt: new Date().toISOString(),
    });

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/conversations/${convId}/messages`)
        .set('Authorization', STUDENT)
        .send({ content: 'Question 1 concurrent test' }),
      request(app)
        .post(`/api/v1/conversations/${convId}/messages`)
        .set('Authorization', STUDENT)
        .send({ content: 'Question 2 concurrent burst' }),
    ]);

    slowAiSpy.mockRestore();
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 429]);
  });

  it('verifies published pricing rates, cached token discounts, Gemini-free PDF extraction, and RAG figure/vector safety (Tests G, H, I, K, L, S)', async () => {
    expect(PUBLISHED_MODEL_PRICING_USD_PER_1M['gpt-6-luna'].inputUsdPer1M).toBe(0.1);
    expect(PUBLISHED_MODEL_PRICING_USD_PER_1M['gpt-6.1-terra'].inputUsdPer1M).toBe(1.0);
    expect(
      estimateTokenCostUsd({
        model: 'gpt-6-luna',
        provider: 'openai',
        promptTokens: 1_000_000,
        cachedPromptTokens: 500_000,
        completionTokens: 1_000_000,
      })
    ).toBe(0.555); // 0.5M*0.10 + 0.5M*0.01 + 1M*0.50 = 0.05 + 0.005 + 0.50 = 0.555

    // Vector-space isolation check (Tests H & I)
    expect(
      areEmbeddingSpacesCompatible(
        LEGACY_GEMINI_EMBEDDING_SPACE_KEY,
        getConfiguredEmbeddingMetadata().vectorSpaceKey
      )
    ).toBe(false);

    // Prism question must never return irrelevant Kepler orbit diagram (Test K)
    const prismVisuals = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 12,
      subjectName: 'Physics',
      query: 'Dispersion of white light through a glass prism',
      citations: [],
      groundingStatus: 'general_ai',
      strictGroundedMode: false,
    });
    const combinedLabels = prismVisuals.visuals.map((v) => `${v.title} ${v.caption || ''}`).join(' ');
    expect(combinedLabels.toLowerCase()).not.toContain('kepler');

    // Unreadable/invalid PDF buffer cleanly surfaces extraction failure without Gemini (Test G)
    const nonPdfRes = await extractDocumentText(Buffer.from('not-a-pdf'), 'application/pdf');
    expect(['failed', 'needs_ocr']).toContain(nonPdfRes.status);
    expect(nonPdfRes.pages).toHaveLength(0);

    // Student isolation & Teacher role checks remain intact (Test T)
    const s2Blocked = await request(app)
      .get('/api/v1/owner/ai-config')
      .set('Authorization', STUDENT_2);
    expect(s2Blocked.status).toBe(403);
    const teacherBlocked = await request(app)
      .get('/api/v1/owner/ai-config')
      .set('Authorization', TEACHER);
    expect(teacherBlocked.status).toBe(403);
  });
});
