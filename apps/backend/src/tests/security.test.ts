import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { demoStore } from '../demo/data';
import { v4 as uuidv4 } from 'uuid';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT_1 = 'Bearer demo-student-token-001';
const STUDENT_2 = 'Bearer demo-student-token-002';
const TEACHER_SAME_SCHOOL = 'Bearer demo-teacher-token-001';
const TEACHER_OTHER_SCHOOL = 'Bearer demo-teacher-token-other-school';

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

describe('Security & Student Privacy (Group D)', () => {
  let s1ConvId: string;
  let s1MsgId: string;
  let s1AttachmentId: string;

  beforeAll(async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_1)
      .send({ subjectId: 'demo-physics-11', language: 'english', title: 'Private Physics Doubt' });

    s1ConvId = create.body.data.id;
    s1MsgId = uuidv4();
    s1AttachmentId = uuidv4();

    // Seed a user message with private attachment + assistant answer in Student 1's conversation
    const convo = demoStore.conversations.find((c) => c.id === s1ConvId)!;
    convo.messages.push(
      {
        id: uuidv4(),
        conversationId: s1ConvId,
        role: 'user',
        content: 'Solve this',
        imageUrl: `/api/v1/attachments/${s1AttachmentId}`,
        attachment: {
          id: s1AttachmentId,
          mimeType: 'image/png',
          sizeBytes: 12,
          url: `/api/v1/attachments/${s1AttachmentId}`,
        },
        isFlagged: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: s1MsgId,
        conversationId: s1ConvId,
        role: 'assistant',
        content: 'Acceleration is 4 m/s^2',
        explanationMode: 'steps',
        isFlagged: false,
        createdAt: new Date().toISOString(),
      }
    );

    demoStore.attachments.set(s1AttachmentId, {
      id: s1AttachmentId,
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      conversationId: s1ConvId,
      messageId: s1MsgId,
      mimeType: 'image/png',
      sizeBytes: 12,
      buffer: Buffer.from('89504e470d0a1a0a00000000', 'hex'),
      createdAt: new Date().toISOString(),
    });
  });

  it('D1: Student 2 cannot access Student 1 conversation, messages, or image attachment', async () => {
    const convRes = await request(app)
      .get(`/api/v1/conversations/${s1ConvId}`)
      .set('Authorization', STUDENT_2);
    expect(convRes.status).toBe(403);

    const msgRes = await request(app)
      .get(`/api/v1/conversations/${s1ConvId}/messages`)
      .set('Authorization', STUDENT_2);
    expect(msgRes.status).toBe(403);

    const attRes = await request(app)
      .get(`/api/v1/attachments/${s1AttachmentId}`)
      .set('Authorization', STUDENT_2);
    expect(attRes.status).toBe(403);
  });

  it('D2: Student 2 cannot save or flag Student 1 message', async () => {
    const saveRes = await request(app)
      .post('/api/v1/saved')
      .set('Authorization', STUDENT_2)
      .send({ messageId: s1MsgId });
    expect(saveRes.status).toBe(403);

    const flagRes = await request(app)
      .patch(`/api/v1/conversations/${s1ConvId}/messages/${s1MsgId}/flag`)
      .set('Authorization', STUDENT_2);
    expect(flagRes.status).toBe(403);
  });

  it('D3: Teacher cannot access unflagged private student conversations or attachments', async () => {
    const convRes = await request(app)
      .get(`/api/v1/conversations/${s1ConvId}`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(convRes.status).toBe(403);

    const msgRes = await request(app)
      .get(`/api/v1/conversations/${s1ConvId}/messages`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(msgRes.status).toBe(403);

    const attRes = await request(app)
      .get(`/api/v1/attachments/${s1AttachmentId}`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(attRes.status).toBe(403);
  });

  it('Student 1 can submit helpful feedback and report (flag) an AI message, scoping it for teacher review', async () => {
    const helpfulRes = await request(app)
      .post(`/api/v1/conversations/${s1ConvId}/messages/${s1MsgId}/feedback`)
      .set('Authorization', STUDENT_1)
      .send({ feedbackType: 'helpful' });
    expect(helpfulRes.status).toBe(201);

    const flagRes = await request(app)
      .patch(`/api/v1/conversations/${s1ConvId}/messages/${s1MsgId}/flag`)
      .set('Authorization', STUDENT_1);
    expect(flagRes.status).toBe(200);

    // Same-school teacher can now see it in /conversations/flagged and inspect it
    const flaggedList = await request(app)
      .get('/api/v1/conversations/flagged')
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(flaggedList.status).toBe(200);
    expect(flaggedList.body.data.some((f: { conversationId: string }) => f.conversationId === s1ConvId)).toBe(true);

    const reviewed = await request(app)
      .get(`/api/v1/conversations/${s1ConvId}`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(reviewed.status).toBe(200);
  });

  it('Teacher scoped access exposes ONLY the flagged AI answer and its relevant question, hiding unrelated private messages & attachments', async () => {
    const create = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_1)
      .send({ subjectId: 'demo-chemistry-11', title: 'Mixed Chat' });
    const convId = create.body.data.id;

    const privQId = uuidv4();
    const privAId = uuidv4();
    const relQId = uuidv4();
    const flaggedAId = uuidv4();
    const privAttId = uuidv4();
    const relAttId = uuidv4();

    const convo = demoStore.conversations.find((c) => c.id === convId)!;
    convo.messages.push(
      {
        id: privQId,
        conversationId: convId,
        role: 'user',
        content: 'Unrelated private personal question',
        imageUrl: `/api/v1/attachments/${privAttId}`,
        attachment: { id: privAttId, mimeType: 'image/png', sizeBytes: 12, url: `/api/v1/attachments/${privAttId}` },
        isFlagged: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: privAId,
        conversationId: convId,
        role: 'assistant',
        content: 'Unrelated private answer',
        isFlagged: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: relQId,
        conversationId: convId,
        role: 'user',
        content: 'What is molarity?',
        imageUrl: `/api/v1/attachments/${relAttId}`,
        attachment: { id: relAttId, mimeType: 'image/png', sizeBytes: 12, url: `/api/v1/attachments/${relAttId}` },
        isFlagged: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: flaggedAId,
        conversationId: convId,
        role: 'assistant',
        content: 'Wrong molarity answer',
        isFlagged: true,
        createdAt: new Date().toISOString(),
      }
    );

    demoStore.attachments.set(privAttId, {
      id: privAttId,
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      conversationId: convId,
      messageId: privQId,
      mimeType: 'image/png',
      sizeBytes: 12,
      buffer: Buffer.from('89504e470d0a1a0a00000000', 'hex'),
      createdAt: new Date().toISOString(),
    });
    demoStore.attachments.set(relAttId, {
      id: relAttId,
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      conversationId: convId,
      messageId: relQId,
      mimeType: 'image/png',
      sizeBytes: 12,
      buffer: Buffer.from('89504e470d0a1a0a00000000', 'hex'),
      createdAt: new Date().toISOString(),
    });

    const teacherConvo = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(teacherConvo.status).toBe(200);
    expect(teacherConvo.body.data.messages.map((m: { id: string }) => m.id)).toEqual([relQId, flaggedAId]);

    const teacherMsgs = await request(app)
      .get(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(teacherMsgs.status).toBe(200);
    expect(teacherMsgs.body.data.map((m: { id: string }) => m.id)).toEqual([relQId, flaggedAId]);

    // Unrelated private attachment blocked; relevant attachment allowed
    const privAttRes = await request(app)
      .get(`/api/v1/attachments/${privAttId}`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(privAttRes.status).toBe(403);

    const relAttRes = await request(app)
      .get(`/api/v1/attachments/${relAttId}`)
      .set('Authorization', TEACHER_SAME_SCHOOL);
    expect(relAttRes.status).toBe(200);
  });

  it('D4: Teacher from a different school cannot access flagged conversations or attachments', async () => {
    const flaggedList = await request(app)
      .get('/api/v1/conversations/flagged')
      .set('Authorization', TEACHER_OTHER_SCHOOL);
    expect(flaggedList.status).toBe(200);
    expect(flaggedList.body.data.some((f: { conversationId: string }) => f.conversationId === s1ConvId)).toBe(false);

    const convRes = await request(app)
      .get(`/api/v1/conversations/${s1ConvId}`)
      .set('Authorization', TEACHER_OTHER_SCHOOL);
    expect(convRes.status).toBe(403);

    const msgRes = await request(app)
      .get(`/api/v1/conversations/${s1ConvId}/messages`)
      .set('Authorization', TEACHER_OTHER_SCHOOL);
    expect(msgRes.status).toBe(403);

    const attRes = await request(app)
      .get(`/api/v1/attachments/${s1AttachmentId}`)
      .set('Authorization', TEACHER_OTHER_SCHOOL);
    expect(attRes.status).toBe(403);
  });

  it('blocks demo tokens when NODE_ENV is production', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = await request(app)
        .get('/api/v1/conversations')
        .set('Authorization', STUDENT_1);
      expect(res.status).toBe(401);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});
