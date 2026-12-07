import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

const STUDENT = 'Bearer demo-student-token-001';

// ── Class selection regression tests ──────────────────────────────────────────

describe('Class selection — conversation stores correct classLevel', () => {
  it('supports all 8 canonical GSEB Class 11 & 12 subjects accurately', async () => {
    const expected = [
      { id: 'demo-physics-11', name: 'Physics', classLevel: 11 },
      { id: 'demo-chemistry-11', name: 'Chemistry', classLevel: 11 },
      { id: 'demo-mathematics-11', name: 'Mathematics', classLevel: 11 },
      { id: 'demo-biology-11', name: 'Biology', classLevel: 11 },
      { id: 'demo-physics-12', name: 'Physics', classLevel: 12 },
      { id: 'demo-chemistry-12', name: 'Chemistry', classLevel: 12 },
      { id: 'demo-mathematics-12', name: 'Mathematics', classLevel: 12 },
      { id: 'demo-biology-12', name: 'Biology', classLevel: 12 },
    ];

    for (const item of expected) {
      const res = await request(app)
        .post('/api/v1/conversations')
        .set('Authorization', STUDENT)
        .send({ subjectId: item.id, language: 'auto' });

      expect(res.status).toBe(201);
      expect(res.body.data.subjectName).toBe(item.name);
      expect(res.body.data.classLevel).toBe(item.classLevel);
    }
  });

  it('Class 11 Physics conversation returns classLevel=11 and subjectName=Physics', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-11', language: 'english', title: 'Physics 11 Test' });

    expect(create.status).toBe(201);
    const convo = create.body.data;
    expect(convo.classLevel).toBe(11);
    expect(convo.subjectName).toBe('Physics');
    expect(convo.title).toBe('Physics 11 Test');
  });

  it('Class 12 Chemistry conversation returns classLevel=12 and subjectName=Chemistry', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-chemistry-12', language: 'english', title: 'Chem 12 Test' });

    expect(create.status).toBe(201);
    const convo = create.body.data;
    expect(convo.classLevel).toBe(12);
    expect(convo.subjectName).toBe('Chemistry');
  });

  it('Class 11 Mathematics conversation returns classLevel=11 and subjectName=Mathematics', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-mathematics-11', language: 'english' });

    expect(create.status).toBe(201);
    expect(create.body.data.classLevel).toBe(11);
    expect(create.body.data.subjectName).toBe('Mathematics');
  });

  it('Class 12 Mathematics conversation returns classLevel=12 and subjectName=Mathematics', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-mathematics-12', language: 'english' });

    expect(create.status).toBe(201);
    expect(create.body.data.classLevel).toBe(12);
    expect(create.body.data.subjectName).toBe('Mathematics');
  });

  it('rejects invalid or mismatched subjectId instead of falling back to Science Class 12', async () => {
    for (const badId of ['demo-math-11', 'demo-invalid-99', 'not-a-valid-id']) {
      const res = await request(app)
        .post('/api/v1/conversations')
        .set('Authorization', STUDENT)
        .send({ subjectId: badId, language: 'english' });

      expect([400, 404]).toContain(res.status);
      expect(res.body.success).toBe(false);
    }
  });

  it('rejects invalid classLevel query param on /subjects', async () => {
    const res = await request(app)
      .get('/api/v1/subjects?classLevel=10')
      .set('Authorization', STUDENT);

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('rejects invalid chapterId for a subject', async () => {
    const res = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({
        subjectId: 'demo-mathematics-11',
        chapterId: 'demo-chapter-demo-physics-12-1',
      });

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  it('Class 11 Biology conversation returns classLevel=11', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-biology-11', language: 'english' });

    expect(create.status).toBe(201);
    expect(create.body.data.classLevel).toBe(11);
    expect(create.body.data.subjectName).toBe('Biology');
  });

  it('GET conversation returns the same classLevel and chapterName that was stored', async () => {
    // Create Class 11 Mathematics with Chapter 1
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({
        subjectId: 'demo-mathematics-11',
        chapterId: 'demo-chapter-demo-mathematics-11-1',
        language: 'english',
        title: 'Roundtrip math 11 test',
      });

    const convId = create.body.data.id;

    // Fetch it back
    const get = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', STUDENT);

    expect(get.status).toBe(200);
    const fetched = get.body.data;
    // classLevel must still be 11, not defaulted to 12
    expect(fetched.classLevel).toBe(11);
    expect(fetched.subjectName).toBe('Mathematics');
    expect(fetched.chapterName).toBe('Sets');

    // History list also preserves classLevel and subjectName
    const list = await request(app)
      .get('/api/v1/conversations')
      .set('Authorization', STUDENT);
    expect(list.status).toBe(200);
    const listed = list.body.data.find((c: { id: string }) => c.id === convId);
    expect(listed.classLevel).toBe(11);
    expect(listed.subjectName).toBe('Mathematics');
    expect(listed.subject).toEqual({ name: 'Mathematics', classLevel: 11 });
  });
});

// ── Image validation tests ────────────────────────────────────────────────────

describe('Image upload validation', () => {
  let convId: string;

  beforeAll(async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT)
      .send({ subjectId: 'demo-physics-12', language: 'english', title: 'Image test' });
    convId = create.body.data.id;
  });

  it('message with no content AND no image returns 400', async () => {
    const res = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: '', explanationMode: 'detailed' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('rejects unsupported MIME type image upload with 400', async () => {
    const res = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({
        content: 'Solve this',
        imageBase64: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('rejects spoofed image content whose bytes do not match declared PNG type', async () => {
    const fakePng = Buffer.from('not-actually-a-png-file').toString('base64');
    const res = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({
        content: 'Solve this',
        imageBase64: `data:image/png;base64,${fakePng}`,
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('rejects oversized (>5MB) image upload with 400', async () => {
    // Valid PNG magic header followed by >5MB of zeros
    const bigBuf = Buffer.alloc(5 * 1024 * 1024 + 64, 0);
    bigBuf[0] = 0x89; bigBuf[1] = 0x50; bigBuf[2] = 0x4e; bigBuf[3] = 0x47;
    bigBuf[4] = 0x0d; bigBuf[5] = 0x0a; bigBuf[6] = 0x1a; bigBuf[7] = 0x0a;
    const res = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({
        content: 'Solve this',
        imageBase64: `data:image/png;base64,${bigBuf.toString('base64')}`,
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('message with text content (no image) works', async () => {
    // We just check it starts the SSE stream and does not 400/404
    const res = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT)
      .send({ content: 'What is velocity?', explanationMode: 'simple' });

    // SSE response — status 200 with text/event-stream
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
  });
});

// ── Subject chapters match the class ─────────────────────────────────────────

describe('Chapter lists match class selection', () => {
  it('Class 11 Physics chapters include "Motion in a Straight Line"', async () => {
    const res = await request(app)
      .get('/api/v1/subjects/demo-physics-11/chapters')
      .set('Authorization', STUDENT);

    expect(res.status).toBe(200);
    const names: string[] = res.body.data.map((c: { name: string }) => c.name);
    expect(names).toContain('Motion in a Straight Line');
    // Class 12 topic should NOT appear in Class 11
    expect(names).not.toContain('Electric Charges and Fields');
  });

  it('Class 12 Physics chapters include "Electric Charges and Fields"', async () => {
    const res = await request(app)
      .get('/api/v1/subjects/demo-physics-12/chapters')
      .set('Authorization', STUDENT);

    expect(res.status).toBe(200);
    const names: string[] = res.body.data.map((c: { name: string }) => c.name);
    expect(names).toContain('Electric Charges and Fields');
    expect(names).not.toContain('Motion in a Straight Line');
  });

  it('Class 11 Chemistry chapters include "Some Basic Concepts of Chemistry"', async () => {
    const res = await request(app)
      .get('/api/v1/subjects/demo-chemistry-11/chapters')
      .set('Authorization', STUDENT);

    expect(res.status).toBe(200);
    const names: string[] = res.body.data.map((c: { name: string }) => c.name);
    expect(names).toContain('Some Basic Concepts of Chemistry');
  });
});
