import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import {
  resolveResponseLanguage,
  detectTextLanguage,
  detectExplicitLanguageRequest,
} from '../services/ai/language.util';
import { buildSystemPrompt } from '../services/ai/prompt.builder';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

const STUDENT = 'Bearer demo-student-token-001';

describe('Language detection & priority rules', () => {
  it('detects Gujarati Unicode script', () => {
    expect(detectTextLanguage('ન્યુટનનો બીજો નિયમ સમજાવો.')).toBe('gujarati');
    const res = resolveResponseLanguage('ન્યુટનનો બીજો નિયમ સમજાવો.', 'auto', 'auto');
    expect(res.targetLanguage).toBe('gujarati');
    expect(res.detectionSource).toBe('auto_detect');
  });

  it('detects Roman Gujarati and mixed Gujarati-English', () => {
    expect(detectTextLanguage('Newton no bijo niyam example sathe samjavo.')).toBe('gujarati');
    expect(detectTextLanguage('Electric field mane Gujarati ma explain karo.')).toBe('gujarati');
    const res = resolveResponseLanguage(
      'Newton no bijo niyam example sathe samjavo.',
      'auto',
      'auto'
    );
    expect(res.targetLanguage).toBe('gujarati');
  });

  it('detects English in Auto Detect mode', () => {
    expect(detectTextLanguage("Explain Newton's second law.")).toBe('english');
    const res = resolveResponseLanguage("Explain Newton's second law.", 'auto', 'auto');
    expect(res.targetLanguage).toBe('english');
  });

  it('prioritizes explicit language request in message over manual preference', () => {
    expect(detectExplicitLanguageRequest('Explain photosynthesis in Gujarati.')).toBe('gujarati');
    const res = resolveResponseLanguage(
      'Explain photosynthesis in Gujarati.',
      'english',
      'english'
    );
    expect(res.targetLanguage).toBe('gujarati');
    expect(res.detectionSource).toBe('explicit_request');
  });

  it('honors manually selected Gujarati for English-phrased questions unless explicitly overridden', () => {
    const res = resolveResponseLanguage('What is electric flux?', 'gujarati', 'gujarati');
    expect(res.targetLanguage).toBe('gujarati');
    expect(res.detectionSource).toBe('manual_preference');
  });

  it('falls back to saved conversation language for image-only prompts', () => {
    const res = resolveResponseLanguage('Solve this.', 'auto', 'gujarati');
    expect(res.targetLanguage).toBe('gujarati');
    expect(res.detectionSource).toBe('conversation_fallback');
  });
});

describe('Prompt builder accuracy', () => {
  it('uses actual classLevel (11) instead of hardcoded Class 12', () => {
    const prompt = buildSystemPrompt({
      classLevel: 11,
      subjectName: 'Mathematics',
      chapterName: 'Sets',
      language: 'gujarati',
      explanationMode: 'detailed',
    });
    expect(prompt).toContain('Class: **11**');
    expect(prompt).toContain('Class 11 GSEB/NCERT');
    expect(prompt).not.toContain('Class 12 GSEB/NCERT');
    expect(prompt).toContain('ગુજરાતી');
    expect(prompt).toContain('Sets');
  });
});

describe('Conversation language switching API', () => {
  it('defaults new conversation language to auto and allows switching to gujarati mid-conversation', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-11' });

    expect(create.status).toBe(201);
    expect(create.body.data.language).toBe('auto');

    const convId = create.body.data.id;

    const patch = await request(app)
      .patch(`/api/v1/conversations/${convId}/language`)
      .set('Authorization', STUDENT)
      .send({ language: 'gujarati' });

    expect(patch.status).toBe(200);
    expect(patch.body.data.language).toBe('gujarati');

    const get = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', STUDENT);

    expect(get.status).toBe(200);
    expect(get.body.data.language).toBe('gujarati');
    expect(get.body.data.classLevel).toBe(11);
  });

  it('rejects unsupported language values', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-12' });
    const convId = create.body.data.id;

    const patch = await request(app)
      .patch(`/api/v1/conversations/${convId}/language`)
      .set('Authorization', STUDENT)
      .send({ language: 'french' });

    expect(patch.status).toBe(400);
  });
});
