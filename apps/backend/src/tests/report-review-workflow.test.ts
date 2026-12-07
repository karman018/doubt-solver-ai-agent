import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { DEMO_SCHOOL, DEMO_STUDENT, DEMO_TEACHER, demoStore } from '../demo/data';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT_TOKEN = 'Bearer demo-student-token-001';
const STUDENT_2_TOKEN = 'Bearer demo-student-token-002';
const TEACHER_TOKEN = 'Bearer demo-teacher-token-001';
const OTHER_SCHOOL_TEACHER_TOKEN = 'Bearer demo-teacher-token-other-school';

// Minimal valid 1x1 PNG buffer
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

function seedReportedPrismConversation() {
  const convoId = uuidv4();
  const qMsgId = uuidv4();
  const aMsgId = uuidv4();
  const figId = 'demo-fig-orbit-1';

  demoStore.figureFiles.set(figId, VALID_PNG);
  demoStore.conversations.push({
    id: convoId,
    studentId: DEMO_STUDENT.id,
    schoolId: DEMO_SCHOOL.id,
    subjectId: 'demo-subj-physics-11',
    subjectName: 'Physics',
    classLevel: 11,
    chapterId: 'demo-ch-gravitation',
    chapterName: 'Gravitation',
    title: 'what is prizm explain with diagram',
    language: 'english',
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 30_000).toISOString(),
    messages: [
      {
        id: qMsgId,
        conversationId: convoId,
        role: 'user',
        content: 'what is prizm explain with diagram',
        isFlagged: false,
        createdAt: new Date(Date.now() - 55_000).toISOString(),
      },
      {
        id: aMsgId,
        conversationId: convoId,
        role: 'assistant',
        content: 'Original AI explanation about optical prism with $n = \\frac{\\sin((A+\\delta_m)/2)}{\\sin(A/2)}$.',
        replyToMessageId: qMsgId,
        groundingStatus: 'approved_school_sources',
        visuals: [
          {
            id: figId,
            kind: 'extracted_figure',
            title: 'Fig. 7.1(a)',
            figureLabel: 'Fig. 7.1(a)',
            caption: 'An ellipse traced out by a planet around the sun.',
            imageUrl: `/api/v1/documents/demo-doc-grav/figures/${figId}`,
            sourceTitle: 'gravitation text',
            attributionLabel: 'Source Figure · gravitation text (p. 2)',
            pageNumber: 2,
            altText: 'Elliptical orbit Fig. 7.1(a)',
          },
        ],
        isFlagged: false,
        createdAt: new Date(Date.now() - 50_000).toISOString(),
      },
    ],
  });

  return { convoId, qMsgId, aMsgId };
}

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

beforeEach(() => {
  demoStore.conversations = [];
  demoStore.feedbacks = [];
  demoStore.reportEvidences = [];
  demoStore.teacherCorrections = [];
  demoStore.reportReviewHistory = [];
  demoStore.notifications = [];
  demoStore.correctionDiagramFiles.clear();
  demoStore.figureFiles.clear();
});

describe('Teacher Report Review, Student Notification & Resolution Workflow (Tests 1-13)', () => {
  it('Tests 1-3: Student report -> teacher review lifecycle (start_review, draft isolation, diagram upload, send feedback & notification dedup)', async () => {
    const { convoId, aMsgId } = seedReportedPrismConversation();

    // Test 1: Student reports incorrect answer
    const flagRes = await request(app)
      .post(`/api/v1/conversations/${convoId}/messages/${aMsgId}/feedback`)
      .set('Authorization', STUDENT_TOKEN)
      .send({
        feedbackType: 'incorrect',
        reportCategory: 'incorrect_figure',
        comment: 'Showed Kepler planet orbit instead of an optical prism diagram.',
      });
    expect(flagRes.status).toBe(201);

    // Appears in Teacher pending queue with immutable evidence
    const queueRes1 = await request(app)
      .get('/api/v1/teacher/flagged?status=queue')
      .set('Authorization', TEACHER_TOKEN);
    expect(queueRes1.status).toBe(200);
    expect(queueRes1.body.data).toHaveLength(1);
    expect(queueRes1.body.data[0].reportEvidences[0].reportCategory).toBe('incorrect_figure');
    expect(queueRes1.body.data[0].corrections).toHaveLength(0);

    // Confirm resolving without explanation returns 400 validation error
    const emptyResolveRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .send({
        action: 'resolve',
        issueCategory: 'wrong_figure',
      });
    expect(emptyResolveRes.status).toBe(400);

    // Start review -> status becomes in_review
    const startRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .send({ action: 'start_review' });
    expect(startRes.status).toBe(201);
    expect(startRes.body.data.reviewStatus).toBe('in_review');
    expect(startRes.body.data.version).toBe(1);

    // Test 2a: Save draft stays hidden from student and creates 0 notifications
    const draftRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .send({
        action: 'save_draft',
        issueCategory: 'wrong_figure',
        mistakeExplanation: 'Draft note not ready yet.',
        expectedVersion: 1,
      });
    expect(draftRes.status).toBe(201);
    expect(draftRes.body.data.isDraft).toBe(true);
    expect(draftRes.body.data.version).toBe(2);

    const notifWhileDraft = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', STUDENT_TOKEN);
    expect(notifWhileDraft.status).toBe(200);
    expect(notifWhileDraft.body.data.notifications).toHaveLength(0);

    const convoWhileDraft = await request(app)
      .get(`/api/v1/conversations/${convoId}`)
      .set('Authorization', STUDENT_TOKEN);
    expect(convoWhileDraft.status).toBe(200);
    expect(convoWhileDraft.body.data.messages[1].teacherCorrection).toBeNull();

    // Test 2b: Send feedback with Teacher Corrected Diagram (remainingContentVerified defaults false)
    const sendRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .field('action', 'send_feedback')
      .field('issueCategory', 'wrong_figure')
      .field('mistakeExplanation', 'The orbit figure belongs to Gravitation, not Optics.')
      .field(
        'correctedExplanation',
        'A triangular optical prism refracts white light twice at its two inclined plane faces.'
      )
      .field('followupRecommendation', 'Review Ray Optics Fig 9.21')
      .field('expectedVersion', '2')
      .attach('diagram', VALID_PNG, { filename: 'prism.png', contentType: 'image/png' });

    expect(sendRes.status).toBe(201);
    expect(sendRes.body.data.isDraft).toBe(false);
    expect(sendRes.body.data.remainingContentVerified).toBe(false);
    expect(sendRes.body.data.correctionDiagram).toBeTruthy();
    expect(sendRes.body.data.version).toBe(3);

    // Test 3: Retry / duplicate send does NOT spam duplicate notifications
    const retrySendRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .send({
        action: 'send_feedback',
        issueCategory: 'wrong_figure',
        mistakeExplanation: 'The orbit figure belongs to Gravitation, not Optics.',
        correctedExplanation:
          'A triangular optical prism refracts white light twice at its two inclined plane faces.',
        expectedVersion: 3,
      });
    expect(retrySendRes.status).toBe(201);
    expect(retrySendRes.body.data.notificationCreated).toBe(false);

    const notifAfterSend = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', STUDENT_TOKEN);
    expect(notifAfterSend.status).toBe(200);
    expect(notifAfterSend.body.data.notifications).toHaveLength(1);
    expect(notifAfterSend.body.data.unreadCount).toBe(1);
  });

  it('Tests 4-8 & 11-12: Notification read persistence, intact original answer + diagram separation, resolve/reopen, partial verification & 409 conflict', async () => {
    const { convoId, aMsgId } = seedReportedPrismConversation();

    await request(app)
      .post(`/api/v1/conversations/${convoId}/messages/${aMsgId}/feedback`)
      .set('Authorization', STUDENT_TOKEN)
      .send({
        feedbackType: 'incorrect',
        reportCategory: 'incorrect_figure',
        comment: 'Orbit figure shown instead of prism.',
      });

    const resolveRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .field('action', 'resolve')
      .field('issueCategory', 'wrong_figure')
      .field('mistakeExplanation', 'Shown Fig 7.1(a) planet orbit instead of prism.')
      .field('correctedExplanation', 'Use dispersion through triangular glass prism diagram.')
      .attach('diagram', VALID_PNG, { filename: 'prism-fix.png', contentType: 'image/png' });

    expect(resolveRes.status).toBe(201);
    expect(resolveRes.body.data.reviewStatus).toBe('resolved');
    expect(resolveRes.body.data.remainingContentVerified).toBe(false); // Test 11: never auto-claimed verified
    const correctionId = resolveRes.body.data.id as string;

    // Test 7: Resolved item moves out of pending queue, stays in resolved history with evidence intact
    const pendingRes = await request(app)
      .get('/api/v1/teacher/flagged?status=queue')
      .set('Authorization', TEACHER_TOKEN);
    expect(pendingRes.status).toBe(200);
    expect(pendingRes.body.data).toHaveLength(0);

    const resolvedHistoryRes = await request(app)
      .get('/api/v1/teacher/flagged?status=resolved')
      .set('Authorization', TEACHER_TOKEN);
    expect(resolvedHistoryRes.status).toBe(200);
    expect(resolvedHistoryRes.body.data).toHaveLength(1);
    expect(resolvedHistoryRes.body.data[0].reportEvidences).toHaveLength(1);
    expect(resolvedHistoryRes.body.data[0].reportEvidences[0].visuals[0].figureLabel).toBe('Fig. 7.1(a)');

    // Test 4 & 13: Persistent notification visible across polls -> mark read -> persists unreadCount = 0
    const notifList = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', STUDENT_TOKEN);
    expect(notifList.body.data.unreadCount).toBe(1);
    const notifId = notifList.body.data.notifications[0].id as string;

    const markReadRes = await request(app)
      .patch(`/api/v1/notifications/${notifId}/read`)
      .set('Authorization', STUDENT_TOKEN);
    expect(markReadRes.status).toBe(200);

    const notifListAfterRead = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', STUDENT_TOKEN);
    expect(notifListAfterRead.body.data.unreadCount).toBe(0);
    expect(notifListAfterRead.body.data.notifications[0].isRead).toBe(true);

    // Test 5 & 6: Student chat keeps original AI content + wrong orbit visual intact AND attaches separate teacherCorrection + private diagram
    const convoRes = await request(app)
      .get(`/api/v1/conversations/${convoId}`)
      .set('Authorization', STUDENT_TOKEN);
    expect(convoRes.status).toBe(200);
    const assistantMsg = convoRes.body.data.messages[1];
    expect(assistantMsg.content).toContain('Original AI explanation about optical prism');
    expect(assistantMsg.visuals[0].figureLabel).toBe('Fig. 7.1(a)');
    expect(assistantMsg.teacherCorrection).toBeTruthy();
    expect(assistantMsg.teacherCorrection.correctionDiagram.url).toBe(
      `/api/v1/conversations/${convoId}/corrections/${correctionId}/diagram`
    );

    const diagramRes = await request(app)
      .get(`/api/v1/conversations/${convoId}/corrections/${correctionId}/diagram`)
      .set('Authorization', STUDENT_TOKEN);
    expect(diagramRes.status).toBe(200);
    expect(diagramRes.headers['content-type']).toContain('image/png');

    // Test 12: Stale expectedVersion returns 409 Conflict
    const conflictRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .send({
        action: 'reopen',
        expectedVersion: 99,
      });
    expect(conflictRes.status).toBe(409);

    // Test 8: Reopen returns item to pending queue and retains full review history
    const reopenRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .send({
        action: 'reopen',
        expectedVersion: 1,
      });
    expect(reopenRes.status).toBe(201);
    expect(reopenRes.body.data.reviewStatus).toBe('reopened');
    expect(reopenRes.body.data.version).toBe(2);

    const queueAfterReopen = await request(app)
      .get('/api/v1/teacher/flagged?status=queue')
      .set('Authorization', TEACHER_TOKEN);
    expect(queueAfterReopen.body.data).toHaveLength(1);
    expect(queueAfterReopen.body.data[0].reviewHistory.length).toBeGreaterThanOrEqual(2);
  });

  it('Tests 9-10 & 13: Cross-student & cross-school isolation + invalid spoofed diagram rejection', async () => {
    const { convoId, aMsgId } = seedReportedPrismConversation();

    await request(app)
      .post(`/api/v1/conversations/${convoId}/messages/${aMsgId}/feedback`)
      .set('Authorization', STUDENT_TOKEN)
      .send({
        feedbackType: 'incorrect',
        reportCategory: 'incorrect_explanation',
        comment: 'Check formulas',
      });

    // Reject spoofed non-PNG image buffer
    const badDiagramRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .field('action', 'send_feedback')
      .field('mistakeExplanation', 'Fix needed')
      .attach('diagram', Buffer.from('NOT_A_REAL_PNG'), {
        filename: 'fake.png',
        contentType: 'image/png',
      });
    expect(badDiagramRes.status).toBe(400);

    // Valid feedback with real PNG
    const validRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .field('action', 'send_feedback')
      .field('mistakeExplanation', 'Fixed prism ray directions.')
      .attach('diagram', VALID_PNG, { filename: 'valid.png', contentType: 'image/png' });
    expect(validRes.status).toBe(201);
    const correctionId = validRes.body.data.id as string;

    const notifList = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', STUDENT_TOKEN);
    const notifId = notifList.body.data.notifications[0].id as string;

    // Cross-student isolation (Test 9)
    const student2Notifs = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', STUDENT_2_TOKEN);
    expect(student2Notifs.status).toBe(200);
    expect(student2Notifs.body.data.notifications).toHaveLength(0);

    const student2MarkRead = await request(app)
      .patch(`/api/v1/notifications/${notifId}/read`)
      .set('Authorization', STUDENT_2_TOKEN);
    expect(student2MarkRead.status).toBe(403);

    const student2Diagram = await request(app)
      .get(`/api/v1/conversations/${convoId}/corrections/${correctionId}/diagram`)
      .set('Authorization', STUDENT_2_TOKEN);
    expect(student2Diagram.status).toBe(403);

    // Cross-school isolation (Test 10)
    const otherTeacherQueue = await request(app)
      .get('/api/v1/teacher/flagged')
      .set('Authorization', OTHER_SCHOOL_TEACHER_TOKEN);
    expect(otherTeacherQueue.status).toBe(200);
    expect(otherTeacherQueue.body.data).toHaveLength(0);

    const otherTeacherReview = await request(app)
      .post(`/api/v1/teacher/flagged/${convoId}/${aMsgId}/review`)
      .set('Authorization', OTHER_SCHOOL_TEACHER_TOKEN)
      .send({ action: 'start_review' });
    expect(otherTeacherReview.status).toBe(404);

    const otherTeacherDiagram = await request(app)
      .get(`/api/v1/conversations/${convoId}/corrections/${correctionId}/diagram`)
      .set('Authorization', OTHER_SCHOOL_TEACHER_TOKEN);
    expect(otherTeacherDiagram.status).toBe(403);
  });
});
