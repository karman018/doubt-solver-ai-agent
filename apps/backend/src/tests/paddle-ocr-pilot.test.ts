import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createCanvas } from '@napi-rs/canvas';
import { demoStore, DEFAULT_PLATFORM_AI_SETTINGS } from '../demo/data';
import { aiService } from '../services/ai/ai.service';
import {
  isGeminiDisabledForPilot,
  isLocalOcrOnlyPilot,
  isProviderPermittedByPolicy,
} from '../services/ai/provider.adapter';
import { buildRoutingPlan } from '../services/ai/model.router';
import {
  areEmbeddingSpacesCompatible,
  embedText,
  getConfiguredEmbeddingProvider,
  LEGACY_GEMINI_EMBEDDING_SPACE_KEY,
} from '../services/rag/embedder';
import { ragService } from '../services/rag/rag.service';
import { paddleOcrService } from '../services/ocr/paddle-ocr.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT = 'Bearer demo-student-token-001';
const STUDENT_2 = 'Bearer demo-student-token-002';
const TEACHER = 'Bearer demo-teacher-token-001';

function buildClearPhysicsChargesPng(): string {
  const canvas = createCanvas(1040, 340);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1040, 340);
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 28px Arial';
  const lines = [
    'NCERT Class 12 Physics - Electric Charges and Fields',
    'Two point charges qA = +3 \u00b5C and qB = -3 \u00b5C are',
    'located 20 cm apart in vacuum.',
    '(a) What is the electric field at midpoint O of AB?',
  ];
  lines.forEach((line, idx) => {
    ctx.fillText(line, 32, 68 + idx * 66);
  });
  return `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;
}

function buildUnreadableBlurryPng(): string {
  const canvas = createCanvas(640, 240);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f2f2f2';
  ctx.fillRect(0, 0, 640, 240);
  // Extremely faint, out-of-focus smudge bands with no crisp character edges
  ctx.fillStyle = 'rgba(180, 180, 180, 0.08)';
  for (let i = 0; i < 6; i += 1) {
    ctx.fillRect(40, 40 + i * 28, 480, 14);
  }
  return `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;
}

function buildDiagramPhysicsPng(): string {
  const canvas = createCanvas(960, 480);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 960, 480);
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 28px Arial';
  ctx.fillText('Find the acceleration of the 5 kg block shown in the figure.', 32, 54);

  // Draw schematic mechanics block + horizontal surface + force vector + pulley
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 5;
  ctx.strokeRect(180, 170, 220, 145);
  ctx.beginPath();
  ctx.moveTo(80, 318);
  ctx.lineTo(820, 318);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(400, 240);
  ctx.lineTo(610, 240);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(680, 240, 58, 0, Math.PI * 2);
  ctx.stroke();

  return `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;
}

describe('Local PaddleOCR Photo Flow & Zero-Gemini Pilot Controls', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let convId = '';

  beforeAll(async () => {
    for (const key of [
      'NODE_ENV',
      'PILOT_GEMINI_DISABLED',
      'PILOT_LOCAL_OCR_ONLY',
      'GEMINI_API_KEY',
      'OPENAI_API_KEY',
      'CUSTOM_AI_API_KEY',
      'CUSTOM_AI_BASE_URL',
      'EMBEDDING_PROVIDER',
      'ALLOWED_AI_PROVIDERS',
    ]) {
      savedEnv[key] = process.env[key];
    }

    const mod = await import('../index');
    app = mod.default;

    const created = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-12', language: 'english' });
    convId = created.body.data.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    demoStore.platformAiSettings = {
      ...DEFAULT_PLATFORM_AI_SETTINGS,
      featureFlags: { ...DEFAULT_PLATFORM_AI_SETTINGS.featureFlags },
    };
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  afterAll(() => {
    paddleOcrService.shutdown();
  });

  it('runs real local PaddleOCR inference on Class 12 +3 µC / -3 µC / 20 cm, blurry, and diagram photos', async () => {
    const clearImg = buildClearPhysicsChargesPng();
    const clearRes = await request(app)
      .post(`/api/v1/conversations/${convId}/ocr-preview`)
      .set('Authorization', STUDENT)
      .send({ imageBase64: clearImg });

    expect(clearRes.status).toBe(200);
    expect(clearRes.body.data.provider).toBe('paddleocr_local');
    expect(clearRes.body.data.cloudVisionUsed).toBe(false);
    expect(clearRes.body.data.status).toBe('ok');
    expect(clearRes.body.data.diagramDetected).toBe(false);
    expect(clearRes.body.data.extractedText).toMatch(/\+?\s*3\s*[uµμ]C/i);
    expect(clearRes.body.data.extractedText).toMatch(/-\s*3\s*[uµμ]C/i);
    expect(clearRes.body.data.extractedText).toMatch(/20\s*cm/i);

    const blurryImg = buildUnreadableBlurryPng();
    const blurryRes = await paddleOcrService.extractQuestionText({
      imageBase64: blurryImg,
      mimeType: 'image/png',
    });
    expect(blurryRes.provider).toBe('paddleocr_local');
    expect(blurryRes.cloudVisionUsed).toBe(false);
    expect(blurryRes.status).toBe('unreadable');
    expect(blurryRes.warningMessage).toBeTruthy();

    const diagramImg = buildDiagramPhysicsPng();
    const diagramRes = await paddleOcrService.extractQuestionText({
      imageBase64: diagramImg,
      mimeType: 'image/png',
    });
    expect(diagramRes.provider).toBe('paddleocr_local');
    expect(diagramRes.cloudVisionUsed).toBe(false);
    expect(diagramRes.status).toBe('needs_diagram_description');
    expect(diagramRes.diagramDetected).toBe(true);
    expect(diagramRes.requiresDiagramDescription).toBe(true);
    expect(diagramRes.extractedText.toLowerCase()).toContain('5 kg');
  }, 150_000);

  it('enforces student conversation RBAC and image feature toggles on /ocr-preview', async () => {
    const clearImg = buildClearPhysicsChargesPng();

    const unauth = await request(app)
      .post(`/api/v1/conversations/${convId}/ocr-preview`)
      .send({ imageBase64: clearImg });
    expect(unauth.status).toBe(401);

    const teacherDenied = await request(app)
      .post(`/api/v1/conversations/${convId}/ocr-preview`)
      .set('Authorization', TEACHER)
      .send({ imageBase64: clearImg });
    expect(teacherDenied.status).toBe(403);

    const otherStudentDenied = await request(app)
      .post(`/api/v1/conversations/${convId}/ocr-preview`)
      .set('Authorization', STUDENT_2)
      .send({ imageBase64: clearImg });
    expect(otherStudentDenied.status).toBe(404);

    demoStore.platformAiSettings = {
      ...DEFAULT_PLATFORM_AI_SETTINGS,
      featureFlags: {
        ...DEFAULT_PLATFORM_AI_SETTINGS.featureFlags,
        imageQuestionsEnabled: false,
      },
    };
    const disabledRes = await request(app)
      .post(`/api/v1/conversations/${convId}/ocr-preview`)
      .set('Authorization', STUDENT)
      .send({ imageBase64: clearImg });
    expect(disabledRes.status).toBe(403);
  });

  it('handles OCR failures cleanly without breaking subsequent typed Class 11 Gravitation doubts', async () => {
    const clearImg = buildClearPhysicsChargesPng();
    vi.spyOn(paddleOcrService, 'extractQuestionText').mockRejectedValueOnce(
      new Error('Local OCR timed out while reading the photo.')
    );

    const ocrErrRes = await request(app)
      .post(`/api/v1/conversations/${convId}/ocr-preview`)
      .set('Authorization', STUDENT)
      .send({ imageBase64: clearImg });
    expect(ocrErrRes.status).toBe(422);
    expect(ocrErrRes.body.code).toBe('OCR_LOCAL_FAILED');

    const gravConvo = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-11', language: 'english' });
    const gravId = gravConvo.body.data.id;

    const typedRes = await request(app)
      .post(`/api/v1/conversations/${gravId}/messages`)
      .set('Authorization', STUDENT)
      .send({
        content: 'State Newton universal law of gravitation and write its SI unit of G.',
        explanationMode: 'detailed',
      });
    expect(typedRes.status).toBe(200);
    expect(typedRes.text).toContain('"done":true');
    expect(typedRes.text).toContain('"finishReason":"STOP"');
  });

  it('prevents Gemini usage across answers, image interpretation, embeddings, and fallback unless reversed by config', async () => {
    process.env.GEMINI_API_KEY = 'synthetic-gemini-key';
    delete process.env.OPENAI_API_KEY;
    delete process.env.CUSTOM_AI_API_KEY;

    expect(isGeminiDisabledForPilot()).toBe(true);
    expect(isLocalOcrOnlyPilot()).toBe(true);
    expect(isProviderPermittedByPolicy('gemini')).toBe(false);
    expect(
      buildRoutingPlan({
        newMessage: 'Define electric field.',
        explanationMode: 'simple',
        subjectName: 'Physics',
        classLevel: 12,
        hasImage: false,
        language: 'english',
      }).candidates
    ).toHaveLength(0);
    expect(getConfiguredEmbeddingProvider()).toBe('local');
    await expect(embedText('Electric field at midpoint')).resolves.toMatchObject({
      provider: 'local',
    });

    // Cloud vision question interpreter must never run under localOcrOnly / pilotGeminiDisabled
    const cloudVisionResult = await aiService.interpretImageQuestion(
      { data: 'ZmFrZQ==', mimeType: 'image/png', byteLength: 4 },
      '',
      'Physics',
      12
    );
    expect(cloudVisionResult).toBeNull();

    // Gemini SDK and runtime execution paths remain permanently removed even if toggled in env
    process.env.PILOT_GEMINI_DISABLED = 'false';
    expect(isGeminiDisabledForPilot()).toBe(true);
    expect(isProviderPermittedByPolicy('gemini')).toBe(false);
  });

  it('strips student images from cloud OpenAI requests under localOcrOnly and emits explicit error when live non-Gemini provider is missing', async () => {
    process.env.OPENAI_API_KEY = 'synthetic-openai-key';
    const svc = aiService as unknown as {
      streamOpenAIAttempt: (...args: unknown[]) => Promise<unknown>;
    };

    const observedParsedImages: unknown[] = [];
    const openaiSpy = vi.spyOn(svc, 'streamOpenAIAttempt').mockImplementation(async (...args: unknown[]) => {
      const opts = args[0] as { onBeforeEnd?: (aiRes: unknown) => Promise<void> | void };
      const res = args[1] as { write: (s: string) => void; end: () => void };
      const parsedImage = args[2];
      const candidate = args[3] as { provider: string; model: string };
      observedParsedImages.push(parsedImage);

      const aiRes = {
        content: 'Electric field at midpoint O is along +3 uC -> -3 uC.',
        promptTokens: 45,
        completionTokens: 18,
        model: candidate.model,
        provider: candidate.provider,
        difficulty: 'easy',
        isDemo: false,
        finishReason: 'STOP',
      };
      res.write('data: {"status":"streaming"}\n\n');
      res.write(`data: ${JSON.stringify({ delta: aiRes.content })}\n\n`);
      if (opts.onBeforeEnd) await opts.onBeforeEnd(aiRes);
      res.write(
        `data: ${JSON.stringify({
          done: true,
          finishReason: 'STOP',
          provider: candidate.provider,
          model: candidate.model,
        })}\n\n`
      );
      res.end();
      return aiRes;
    });

    const confirmedRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({
        content: 'Two point charges qA = +3 µC and qB = -3 µC are 20 cm apart. Find E at midpoint.',
        explanationMode: 'steps',
        imageBase64: buildClearPhysicsChargesPng(),
      });
    expect(confirmedRes.status).toBe(200);
    expect(confirmedRes.text).toContain('"provider":"openai"');
    expect(openaiSpy).toHaveBeenCalledTimes(1);
    expect(observedParsedImages).toEqual([null]);

    openaiSpy.mockRestore();

    // In non-test mode, unavailability of OpenAI/custom provider MUST NOT serve Demo Mode when Gemini is disabled
    process.env.NODE_ENV = 'development';
    delete process.env.OPENAI_API_KEY;
    delete process.env.CUSTOM_AI_API_KEY;
    expect(aiService.isDemo).toBe(true);

    const writtenChunks: string[] = [];
    const fakeRes = {
      headersSent: false,
      writableEnded: false,
      statusCode: 200,
      setHeader: vi.fn(),
      flushHeaders: vi.fn(),
      write: (chunk: string) => {
        writtenChunks.push(chunk);
        return true;
      },
      end: vi.fn(),
      status(code: number) {
        fakeRes.statusCode = code;
        return fakeRes;
      },
      json(body: unknown) {
        writtenChunks.push(JSON.stringify(body));
        return fakeRes;
      },
    };

    await expect(
      aiService.streamResponse(
        {
          conversationHistory: [],
          newMessage: 'Test live provider availability',
          classLevel: 12,
          subjectName: 'Physics',
          language: 'english',
          explanationMode: 'simple',
        },
        fakeRes as never
      )
    ).rejects.toThrow(/No live non-Gemini AI provider/i);
    expect(writtenChunks.join('')).toContain('Gemini is disabled');
    expect(writtenChunks.join('')).not.toContain('[DEMO]');
  });

  it('never mixes Gemini 768-dim vectors with non-Gemini vectors in RAG retrieval', async () => {
    expect(
      areEmbeddingSpacesCompatible(
        LEGACY_GEMINI_EMBEDDING_SPACE_KEY,
        'openai:text-embedding-3-small:768'
      )
    ).toBe(false);

    // Demo store uses deterministic local space; ensure legacy gemini-labeled chunks don't leak into general_ai
    const rag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      query: 'Newton universal law of gravitation formula',
    });
    expect(['approved_school_sources', 'general_ai', 'unverified']).toContain(rag.groundingStatus);
    if (rag.groundingStatus !== 'approved_school_sources') {
      expect(rag.citations).toHaveLength(0);
    }
  });
});
