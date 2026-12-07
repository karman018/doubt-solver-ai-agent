import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { demoStore } from '../demo/data';
import { aiService } from '../services/ai/ai.service';
import { paddleOcrService } from '../services/ocr/paddle-ocr.service';
import { buildSystemPrompt } from '../services/ai/prompt.builder';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT = 'Bearer demo-student-token-001';
const STUDENT_2 = 'Bearer demo-student-token-002';

// Valid 1x1 PNG (67 bytes)
const TINY_PNG_BASE64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

describe('AI Reliability, Persistence & Image Follow-ups (Groups C & E)', () => {
  it('E1 & E4: persists user & assistant messages before emitting done=true and survives conversation reload', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-11', language: 'auto', title: 'Newton Laws' });
    const convId = create.body.data.id;

    const spy = vi.spyOn(aiService, 'streamResponse').mockImplementationOnce(async (opts, res) => {
      expect(opts.classLevel).toBe(11);
      expect(opts.subjectName).toBe('Physics');
      expect(opts.language).toBe('gujarati');

      const result = {
        content: 'ન્યુટનના ગતિના ત્રણ નિયમો નીચે મુજબ છે...',
        promptTokens: 120,
        completionTokens: 80,
        model: 'gemini-3.5-flash-lite',
        isDemo: false,
        finishReason: 'STOP',
      };
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ delta: result.content })}\n\n`);
      if (opts.onBeforeEnd) await opts.onBeforeEnd(result);
      res.write(`data: ${JSON.stringify({ done: true, finishReason: 'STOP' })}\n\n`);
      res.end();
      return result;
    });

    const msgRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'Newton no bijo niyam samjavo.', explanationMode: 'detailed' });

    expect(msgRes.status).toBe(200);
    expect(msgRes.text).toContain('"done":true');
    spy.mockRestore();

    // Refresh conversation -> persisted messages present
    const getRes = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', STUDENT);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.messages).toHaveLength(2);
    expect(getRes.body.data.messages[0].content).toBe('Newton no bijo niyam samjavo.');
    expect(getRes.body.data.messages[1].content).toContain('ન્યુટનના');
  });

  it('E3: interrupted/errored stream removes orphan user message and emits SSE error without done=true', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-chemistry-11' });
    const convId = create.body.data.id;

    const spy = vi.spyOn(aiService, 'streamResponse').mockImplementationOnce(async (_opts, res) => {
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ error: 'Stream interrupted. Please try again.' })}\n\n`);
      res.end();
      throw new Error('Stream interrupted');
    });

    const msgRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'Explain mole concept', explanationMode: 'simple' });

    expect(msgRes.status).toBe(200);
    expect(msgRes.text).toContain('"error":');
    expect(msgRes.text).not.toContain('"done":true');
    spy.mockRestore();

    // No orphan messages left in conversation
    const getRes = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', STUDENT);
    expect(getRes.body.data.messages).toHaveLength(0);
  });

  it('C1, C7, C8: image-only message stores attachment separately, serves authorized thumbnail, and preserves image in follow-up history', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-12' });
    const convId = create.body.data.id;

    // 1. Send image-only question (backed by local PaddleOCR extraction instead of cloud vision)
    const ocrSpy = vi.spyOn(paddleOcrService, 'extractQuestionText').mockResolvedValueOnce({
      status: 'ok',
      extractedText: 'Find acceleration a when F = 20 N and m = 5 kg.',
      confidence: 0.98,
      lineCount: 1,
      diagramDetected: false,
      requiresDiagramDescription: false,
      blurScore: 520,
      provider: 'paddleocr_local',
      cloudVisionUsed: false,
    });
    const spy1 = vi.spyOn(aiService, 'streamResponse').mockImplementationOnce(async (opts, res) => {
      expect(opts.imageBase64).toBe(TINY_PNG_BASE64);
      const result = {
        content: 'Using $F = ma$, $a = 20/5 = 4\\text{ m/s}^2$.',
        promptTokens: 200,
        completionTokens: 50,
        model: 'gemini-3.5-flash-lite',
        isDemo: false,
        finishReason: 'STOP',
      };
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ delta: result.content })}\n\n`);
      if (opts.onBeforeEnd) await opts.onBeforeEnd(result);
      res.write(`data: ${JSON.stringify({ done: true, finishReason: 'STOP' })}\n\n`);
      res.end();
      return result;
    });

    await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: '', explanationMode: 'steps', imageBase64: TINY_PNG_BASE64 });
    spy1.mockRestore();
    ocrSpy.mockRestore();

    // 2. Check stored message does NOT contain raw base64 in content and exposes /api/v1/attachments/:id
    const convoRes = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', STUDENT);
    const userMsg = convoRes.body.data.messages[0];
    expect(userMsg.content).toBe('[Image question]');
    expect(userMsg.content).not.toContain('iVBORw0KGgo');
    expect(userMsg.imageUrl).toMatch(/^\/api\/v1\/attachments\//);
    expect(userMsg.attachment.mimeType).toBe('image/png');

    // 3. Owner can fetch attachment; Student 2 gets 403
    const attOk = await request(app)
      .get(userMsg.imageUrl)
      .set('Authorization', STUDENT);
    expect(attOk.status).toBe(200);
    expect(attOk.headers['content-type']).toBe('image/png');

    const attDenied = await request(app)
      .get(userMsg.imageUrl)
      .set('Authorization', STUDENT_2);
    expect(attDenied.status).toBe(403);

    // 4. Follow-up ("Explain Simply") receives original imageBase64 in conversationHistory!
    const spy2 = vi.spyOn(aiService, 'streamResponse').mockImplementationOnce(async (opts, res) => {
      const firstUserTurn = opts.conversationHistory.find((h) => h.role === 'user');
      expect(firstUserTurn?.imageBase64).toBe(TINY_PNG_BASE64);
      const result = {
        content: 'Simple version: Force divided by mass gives acceleration.',
        promptTokens: 210,
        completionTokens: 40,
        model: 'gemini-3.5-flash-lite',
        isDemo: false,
        finishReason: 'STOP',
      };
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ delta: result.content })}\n\n`);
      if (opts.onBeforeEnd) await opts.onBeforeEnd(result);
      res.write(`data: ${JSON.stringify({ done: true, finishReason: 'STOP' })}\n\n`);
      res.end();
      return result;
    });

    const followUp = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'Please re-explain the question shown in the uploaded image above.', explanationMode: 'simple' });
    expect(followUp.status).toBe(200);
    spy2.mockRestore();
  });

  it('E5: prompt builder generates distinct instructions for all 5 explanation modes', () => {
    const modes = ['simple', 'detailed', 'steps', 'exam', 'practice'] as const;
    const prompts = modes.map((explanationMode) =>
      buildSystemPrompt({
        classLevel: 11,
        subjectName: 'Physics',
        language: 'english',
        explanationMode,
      })
    );
    expect(new Set(prompts).size).toBe(5);
    expect(prompts[4]).toContain('Do NOT reveal the full solution immediately');
  });

  it('E3b: persistence failure in onBeforeEnd emits error without done=true and does not fake success', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-12' });
    const convId = create.body.data.id;

    const spy = vi.spyOn(aiService, 'streamResponse').mockImplementationOnce(async (opts, res) => {
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ delta: 'Partial answer' })}\n\n`);
      const originalBeforeEnd = opts.onBeforeEnd;
      opts.onBeforeEnd = async () => {
        throw new Error('Simulated DB outage');
      };
      try {
        await opts.onBeforeEnd({
          content: 'Partial answer',
          promptTokens: 10,
          completionTokens: 10,
          model: 'gemini-3.5-flash-lite',
          isDemo: false,
          finishReason: 'STOP',
        });
      } catch {
        res.write(`data: ${JSON.stringify({ error: 'Response was generated but could not be saved. Please retry.', partial: true })}\n\n`);
        res.end();
        throw new Error('Response was generated but could not be saved. Please retry.');
      }
      if (originalBeforeEnd) await originalBeforeEnd({} as never);
      return {} as never;
    });

    const msgRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'Explain Lenz law', explanationMode: 'simple' });

    expect(msgRes.status).toBe(200);
    expect(msgRes.text).toContain('could not be saved');
    expect(msgRes.text).not.toContain('"done":true');
    spy.mockRestore();

    const getRes = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', STUDENT);
    expect(getRes.body.data.messages).toHaveLength(0);
  });

  it('E2: MAX_TOKENS incomplete response preserves partial content and emits MAX_TOKENS finishReason', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-mathematics-12' });
    const convId = create.body.data.id;

    const spy = vi.spyOn(aiService, 'streamResponse').mockImplementationOnce(async (opts, res) => {
      const result = {
        content: 'Step 1: Differentiate... \n\n---\n*The response reached the length limit.*',
        promptTokens: 50,
        completionTokens: 8192,
        model: 'gemini-3.5-flash-lite',
        isDemo: false,
        finishReason: 'MAX_TOKENS',
      };
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ delta: result.content })}\n\n`);
      if (opts.onBeforeEnd) await opts.onBeforeEnd(result);
      res.write(`data: ${JSON.stringify({ done: true, finishReason: 'MAX_TOKENS' })}\n\n`);
      res.end();
      return result;
    });

    const msgRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'Solve integration problem', explanationMode: 'steps' });

    expect(msgRes.status).toBe(200);
    expect(msgRes.text).toContain('"finishReason":"MAX_TOKENS"');
    spy.mockRestore();
  });
});

describe('Student Features End-to-End (Group F)', () => {
  it('F1-F4: save answer, retrieve with conversationId, prevent duplicate, delete, and submit feedback', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-biology-12', title: 'Bio Doubts' });
    const convId = create.body.data.id;

    const spy = vi.spyOn(aiService, 'streamResponse').mockImplementationOnce(async (opts, res) => {
      const result = {
        content: 'Photosynthesis converts light energy into chemical energy.',
        promptTokens: 50,
        completionTokens: 30,
        model: 'gemini-3.5-flash-lite',
        isDemo: false,
        finishReason: 'STOP',
      };
      if (!res.headersSent) res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ delta: result.content })}\n\n`);
      if (opts.onBeforeEnd) await opts.onBeforeEnd(result);
      res.write(`data: ${JSON.stringify({ done: true, finishReason: 'STOP' })}\n\n`);
      res.end();
      return result;
    });

    await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'Explain photosynthesis', explanationMode: 'simple' });
    spy.mockRestore();

    const convo = demoStore.conversations.find((c) => c.id === convId)!;
    const aiMsgId = convo.messages[1].id;

    // F1: Save answer
    const saveRes = await request(app)
      .post('/api/v1/saved')
      .set('Authorization', STUDENT)
      .send({ messageId: aiMsgId, note: 'Important definition' });
    expect(saveRes.status).toBe(201);
    const savedId = saveRes.body.data.id;

    // Duplicate save returns 409
    const dupRes = await request(app)
      .post('/api/v1/saved')
      .set('Authorization', STUDENT)
      .send({ messageId: aiMsgId });
    expect(dupRes.status).toBe(409);

    // F2: List saved includes conversationId and content
    const listRes = await request(app)
      .get('/api/v1/saved')
      .set('Authorization', STUDENT);
    expect(listRes.status).toBe(200);
    const savedItem = listRes.body.data.find((s: { id: string }) => s.id === savedId);
    expect(savedItem.conversationId).toBe(convId);
    expect(savedItem.message.content).toContain('Photosynthesis');

    // F4: Helpful feedback
    const helpfulRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages/${aiMsgId}/feedback`)
      .set('Authorization', STUDENT)
      .send({ feedbackType: 'helpful' });
    expect(helpfulRes.status).toBe(201);

    // F3: Report incorrect answer
    const flagRes = await request(app)
      .patch(`/api/v1/conversations/${convId}/messages/${aiMsgId}/flag`)
      .set('Authorization', STUDENT);
    expect(flagRes.status).toBe(200);

    // Delete saved answer
    const delRes = await request(app)
      .delete(`/api/v1/saved/${savedId}`)
      .set('Authorization', STUDENT);
    expect(delRes.status).toBe(200);
  });
});
