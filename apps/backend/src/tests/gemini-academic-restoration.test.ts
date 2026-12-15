import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createCanvas } from '@napi-rs/canvas';
import { aiService, clearAiResponseCacheForTests } from '../services/ai/ai.service';
import { ragService } from '../services/rag/rag.service';
import { demoStore, DEFAULT_PLATFORM_AI_SETTINGS } from '../demo/data';
import { resetProviderCircuitsForTests } from '../services/ai/model.registry';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

function makeSamplePng(): string {
  const canvas = createCanvas(480, 140);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 480, 140);
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 20px Arial';
  ctx.fillText('Calculate electric field at r = 20 cm for +3 uC.', 16, 70);
  return `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;
}

describe('Phase 8 End-to-End Gemini Academic Restoration Tests', () => {
  beforeAll(async () => {
    const mod = await import('../index');
    app = mod.default;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearAiResponseCacheForTests();
    resetProviderCircuitsForTests();
    demoStore.platformAiSettings = { ...DEFAULT_PLATFORM_AI_SETTINGS };
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
    delete process.env.REQUIRE_LIVE_AI;
  });

  it('supports student signup, duplicate rejection, and authenticated login flow', async () => {
    const uniqueEmail = `portfolio-${Date.now()}@example.com`;
    const signupRes = await request(app)
      .post('/api/v1/auth/signup')
      .send({
        fullName: 'Portfolio Reviewer',
        email: uniqueEmail,
        password: 'Password123!',
        classLevel: 12,
      });

    expect(signupRes.status).toBe(201);
    expect(signupRes.body.data.session.access_token).toBeTruthy();
    expect(signupRes.body.data.user.profile.role).toBe('student');
    expect(signupRes.body.data.user.profile.classLevel).toBe(12);

    const dupRes = await request(app)
      .post('/api/v1/auth/signup')
      .send({
        fullName: 'Duplicate User',
        email: uniqueEmail,
        password: 'Password123!',
        classLevel: 11,
      });
    expect(dupRes.status).toBe(409);

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: uniqueEmail, password: 'Password123!' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.session.access_token).toBeTruthy();
  });

  it('streams mocked @google/genai answers for text, image doubts, Gujarati/Hindi/English math, and persists chat history', async () => {
    process.env.GEMINI_API_KEY = 'AIzaSyMockedAcademicKey123456';

    const svc = aiService as unknown as {
      createGeminiClient: () => unknown;
    };

    const seenModels: string[] = [];
    const seenLanguages: string[] = [];
    const seenImagesCount: number[] = [];

    vi.spyOn(svc, 'createGeminiClient').mockReturnValue({
      models: {
        generateContent: async () => ({
          text: 'Calculate electric field at r = 20 cm for +3 uC.',
        }),
        generateContentStream: async (params: {
          model: string;
          contents: Array<{ parts: Array<{ inlineData?: unknown; text?: string }> }>;
          config?: { systemInstruction?: string };
        }) => {
          seenModels.push(params.model);
          seenLanguages.push(String(params.config?.systemInstruction || ''));
          const lastParts = params.contents[params.contents.length - 1]?.parts || [];
          seenImagesCount.push(lastParts.filter((p) => Boolean(p.inlineData)).length);

          async function* chunks() {
            yield {
              text: '**Step 1:** Use $$E = \\frac{kQ}{r^2}$$. ',
              candidates: [{ finishReason: undefined }],
              usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 25 },
            };
            yield {
              text: '**Final Answer:** $E = 6.75 \\times 10^5\\text{ N/C}$.',
              candidates: [{ finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 48 },
            };
          }
          return chunks();
        },
      },
    });

    const convRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ subjectId: 'demo-physics-12', language: 'gujarati', mode: 'steps' });
    expect(convRes.status).toBe(201);
    const convId = convRes.body.data.id as string;

    // 1. Gujarati text doubt with KaTeX formula
    const textRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({
        content: 'કુલંબનો નિયમ સમજાવો',
        language: 'gujarati',
        explanationMode: 'steps',
      });
    expect(textRes.status).toBe(200);
    expect(textRes.text).toContain('"done":true');
    expect(textRes.text).toContain('$$E = \\\\frac{kQ}{r^2}$$');

    // 2. Hindi image question via Gemini multimodal
    const imgRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({
        content: '',
        language: 'hindi',
        explanationMode: 'detailed',
        imageBase64: makeSamplePng(),
      });
    expect(imgRes.status).toBe(200);
    expect(imgRes.text).toContain('"done":true');

    // Verify Gemini model ID, Gujarati + Hindi prompt routing, and multimodal inlineData attachment
    expect(seenModels.every((m) => m === 'gemini-3.5-flash-lite')).toBe(true);
    expect(seenLanguages[0].toLowerCase()).toContain('gujarati');
    expect(seenLanguages[1].toLowerCase()).toContain('hindi');
    expect(seenImagesCount[0]).toBe(0);
    expect(seenImagesCount[1]).toBe(1);

    // 3. Verify persisted chat history
    const histRes = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(histRes.status).toBe(200);
    expect(histRes.body.data.messages.length).toBe(4);
  });

  it('handles Gemini API errors (invalid key, 429 quota, and unreadable photo) cleanly and survives broken RAG', async () => {
    process.env.GEMINI_API_KEY = 'AIzaSyInvalidKeyMockTest1234';

    const svc = aiService as unknown as {
      createGeminiClient: () => unknown;
    };

    // Auth error (invalid GEMINI_API_KEY) MUST NOT loop retries
    let callCount = 0;
    vi.spyOn(svc, 'createGeminiClient').mockReturnValue({
      models: {
        generateContentStream: async () => {
          callCount += 1;
          throw new Error('401 API_KEY_INVALID: API key not valid');
        },
      },
    });

    const convRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ subjectId: 'demo-physics-11', language: 'english' });
    const convId = convRes.body.data.id as string;

    const authErrRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ content: 'Define inertia' });
    expect(authErrRes.status).toBe(200);
    expect(authErrRes.text).toContain('GEMINI_API_KEY is invalid');
    expect(callCount).toBe(1);

    // 429 Quota exhaustion MUST NOT trigger unlimited retries
    callCount = 0;
    vi.spyOn(svc, 'createGeminiClient').mockReturnValue({
      models: {
        generateContent: async () => ({ text: 'UNREADABLE' }),
        generateContentStream: async () => {
          callCount += 1;
          throw new Error('429 RESOURCE_EXHAUSTED: Quota exceeded');
        },
      },
    });

    // Unreadable photo returns null from interpretImageQuestion (never fabricates text)
    const unreadable = await aiService.interpretImageQuestion(
      { mimeType: 'image/png', data: Buffer.from('fake-img').toString('base64'), byteLength: 8 },
      '',
      'Physics',
      11
    );
    expect(unreadable).toBeNull();

    const quotaRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ content: 'Explain Ohm law' });
    expect(quotaRes.status).toBe(200);
    expect(quotaRes.text).toContain('quota reached');
    expect(callCount).toBe(1);

    // Broken RAG retrieval gracefully falls back to honest general_ai without blocking core Q&A
    vi.spyOn(ragService, 'retrieveRelevantContext').mockRejectedValueOnce(
      new Error('pgvector index unavailable')
    );
    vi.spyOn(svc, 'createGeminiClient').mockReturnValue({
      models: {
        generateContentStream: async () => {
          async function* chunks() {
            yield {
              text: 'Ohm law states V = I R.',
              candidates: [{ finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 15 },
            };
          }
          return chunks();
        },
      },
    });

    const ragRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ content: 'Explain Ohm law without RAG' });
    expect(ragRes.status).toBe(200);
    expect(ragRes.text).toContain('"groundingStatus":"general_ai"');
    expect(ragRes.text).toContain('"citations":[]');
  });
});
