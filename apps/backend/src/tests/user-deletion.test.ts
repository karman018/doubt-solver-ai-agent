import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import {
  DEMO_ADMIN,
  DEMO_SCHOOL,
  DEMO_STUDENT,
  DEMO_TEACHER,
  demoStore,
} from '../demo/data';
import { SUBJECTS } from '@doubtsolver/shared';
import { userDeletionService } from '../services/user-deletion.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const ADMIN_TOKEN = 'Bearer demo-admin-token-001';
const TEACHER_TOKEN = 'Bearer demo-teacher-token-001';
const STUDENT_TOKEN = 'Bearer demo-student-token-001';
const OTHER_TEACHER_TOKEN = 'Bearer demo-teacher-token-other-school';

function resetDemoUsersAndStores() {
  demoStore.users = [
    {
      id: DEMO_STUDENT.id,
      schoolId: DEMO_SCHOOL.id,
      email: DEMO_STUDENT.email,
      fullName: DEMO_STUDENT.fullName,
      role: 'student',
      classLevel: 12,
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: DEMO_TEACHER.id,
      schoolId: DEMO_SCHOOL.id,
      email: DEMO_TEACHER.email,
      fullName: DEMO_TEACHER.fullName,
      role: 'teacher',
      assignedSubjects: [...SUBJECTS],
      assignedClasses: [11, 12],
      permissions: ['all_subjects'],
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: DEMO_ADMIN.id,
      schoolId: DEMO_SCHOOL.id,
      email: DEMO_ADMIN.email,
      fullName: DEMO_ADMIN.fullName,
      role: 'admin',
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
  ];
  demoStore.deletedUserIds.clear();
  demoStore.deletionJobs.length = 0;
  demoStore.conversations.length = 0;
  demoStore.attachments.clear();
  demoStore.savedAnswers.length = 0;
  demoStore.feedbacks.length = 0;
  demoStore.reportEvidences.length = 0;
  demoStore.tokenUsage.length = 0;
  demoStore.documents.length = 0;
  demoStore.chunks.length = 0;
  demoStore.figures.length = 0;
  demoStore.teacherCorrections.length = 0;
  demoStore.auditLogs.length = 0;
}

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

beforeEach(() => {
  resetDemoUsersAndStores();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetDemoUsersAndStores();
});

describe('Admin Safe & Complete User Deletion (Tests 1-14)', () => {
  it('Tests 1-5 & 14: permanently deletes a synthetic student with chats, saved answers, reports, and Storage attachments while preserving unrelated school data', async () => {
    // Provision a synthetic student + an unrelated bystander student in the same school
    const sRes = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', ADMIN_TOKEN)
      .send({
        email: 'synthetic.student.del@demo.school',
        fullName: 'Synthetic Student One',
        role: 'student',
        classLevel: 11,
        password: 'TempPass_1234!',
      });
    expect(sRes.status).toBe(201);
    const targetStudentId = sRes.body.data.id as string;

    // Seed target student's personal chat history, attachment blob, saved answer, feedback, report evidence, and usage
    demoStore.conversations.push(
      {
        id: 'conv-target-1',
        studentId: targetStudentId,
        schoolId: DEMO_SCHOOL.id,
        subjectId: 'demo-physics-11',
        subjectName: 'Physics',
        classLevel: 11,
        title: 'Kepler Doubt',
        language: 'english',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [
          {
            id: 'm-user-1',
            conversationId: 'conv-target-1',
            role: 'user',
            content: 'Explain Kepler First Law',
            referenceAttachmentId: 'att-target-1',
            isFlagged: false,
            createdAt: new Date().toISOString(),
          },
          {
            id: 'm-asst-1',
            conversationId: 'conv-target-1',
            role: 'assistant',
            content: 'Orbital ellipse explanation.',
            isFlagged: true,
            replyToMessageId: 'm-user-1',
            createdAt: new Date().toISOString(),
          },
        ],
      },
      {
        id: 'conv-unrelated-other',
        studentId: DEMO_STUDENT.id,
        schoolId: DEMO_SCHOOL.id,
        subjectId: 'demo-physics-12',
        subjectName: 'Physics',
        classLevel: 12,
        title: 'Unrelated Student Convo',
        language: 'english',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [
          {
            id: 'm-other-1',
            conversationId: 'conv-unrelated-other',
            role: 'user',
            content: 'Unrelated question',
            isFlagged: false,
            createdAt: new Date().toISOString(),
          },
        ],
      }
    );

    demoStore.attachments.set('att-target-1', {
      id: 'att-target-1',
      schoolId: DEMO_SCHOOL.id,
      studentId: targetStudentId,
      conversationId: 'conv-target-1',
      messageId: 'm-user-1',
      mimeType: 'image/png',
      sizeBytes: 128,
      buffer: Buffer.from([137, 80, 78, 71]),
      createdAt: new Date().toISOString(),
    });
    demoStore.attachments.set('att-unrelated-other', {
      id: 'att-unrelated-other',
      schoolId: DEMO_SCHOOL.id,
      studentId: DEMO_STUDENT.id,
      conversationId: 'conv-unrelated-other',
      messageId: 'm-other-1',
      mimeType: 'image/png',
      sizeBytes: 64,
      buffer: Buffer.from([137, 80, 78, 71]),
      createdAt: new Date().toISOString(),
    });

    demoStore.savedAnswers.push({
      id: 'save-target-1',
      studentId: targetStudentId,
      messageId: 'm-asst-1',
      note: 'Revise formula',
      createdAt: new Date().toISOString(),
    });
    demoStore.feedbacks.push({
      id: 'fb-target-1',
      messageId: 'm-asst-1',
      conversationId: 'conv-target-1',
      studentId: targetStudentId,
      schoolId: DEMO_SCHOOL.id,
      feedbackType: 'incorrect',
      createdAt: new Date().toISOString(),
    });
    demoStore.reportEvidences.push({
      id: 'ev-target-1',
      schoolId: DEMO_SCHOOL.id,
      conversationId: 'conv-target-1',
      messageId: 'm-asst-1',
      studentId: targetStudentId,
      answerContent: 'Orbital ellipse explanation.',
      answerCreatedAt: new Date().toISOString(),
      reportCategory: 'incorrect_explanation',
      reportedAt: new Date().toISOString(),
    } as unknown as (typeof demoStore.reportEvidences)[number]);
    demoStore.tokenUsage.push({
      id: 'tok-target-1',
      schoolId: DEMO_SCHOOL.id,
      studentId: targetStudentId,
      conversationId: 'conv-target-1',
      promptTokens: 100,
      completionTokens: 200,
      model: 'gemini-3.5-flash-lite',
      createdAt: new Date().toISOString(),
    });

    // Delete preview shows accurate counts BEFORE confirming
    const previewRes = await request(app)
      .get(`/api/v1/admin/users/${targetStudentId}/delete-preview`)
      .set('Authorization', ADMIN_TOKEN);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.affectedCounts.conversations).toBe(1);
    expect(previewRes.body.data.affectedCounts.messages).toBe(2);
    expect(previewRes.body.data.affectedCounts.storageObjects).toBe(1);
    expect(previewRes.body.data.affectedCounts.savedAnswers).toBe(1);

    // Requires explicit confirmation
    const missingConfirm = await request(app)
      .delete(`/api/v1/admin/users/${targetStudentId}`)
      .set('Authorization', ADMIN_TOKEN)
      .send({});
    expect(missingConfirm.status).toBe(400);

    // Execute permanent deletion
    const delRes = await request(app)
      .delete(`/api/v1/admin/users/${targetStudentId}`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(delRes.status).toBe(200);
    expect(delRes.body.status).toBe('completed');

    // Verify account, profile, chats, attachments, saved answers, feedback, and usage removed
    expect(demoStore.users.some((u) => u.id === targetStudentId)).toBe(false);
    expect(demoStore.conversations.some((c) => c.studentId === targetStudentId)).toBe(false);
    expect(demoStore.attachments.has('att-target-1')).toBe(false);
    expect(demoStore.savedAnswers.some((s) => s.studentId === targetStudentId)).toBe(false);
    expect(demoStore.feedbacks.some((f) => f.studentId === targetStudentId)).toBe(false);
    expect(demoStore.reportEvidences.some((ev) => ev.conversationId === 'conv-target-1')).toBe(false);
    expect(demoStore.tokenUsage.some((t) => t.studentId === targetStudentId)).toBe(false);

    // Test 5: Deleted student with unexpired token is strictly rejected (401)
    const deletedStudentToken = `Bearer demo-user:${targetStudentId}`;
    const blockedReq = await request(app).get('/api/v1/conversations').set('Authorization', deletedStudentToken);
    expect(blockedReq.status).toBe(401);

    // Test 12: Refresh admin dashboard listUsers & deletion jobs reflects permanent removal + Completed job
    const usersListAfter = await request(app).get('/api/v1/admin/users').set('Authorization', ADMIN_TOKEN);
    expect(usersListAfter.body.data.some((u: { id: string }) => u.id === targetStudentId)).toBe(false);
    const jobsRes = await request(app).get('/api/v1/admin/user-deletions').set('Authorization', ADMIN_TOKEN);
    expect(jobsRes.body.data[0].status).toBe('completed');

    // Test 14: Unrelated bystander student's conversation & Storage attachment remain intact
    expect(demoStore.conversations.some((c) => c.id === 'conv-unrelated-other')).toBe(true);
    expect(demoStore.attachments.has('att-unrelated-other')).toBe(true);
  });

  it('Tests 6-7 & 14: deleting a teacher preserves approved school documents by reassigning ownership to school admin and anonymizes personal review attribution', async () => {
    const tRes = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', ADMIN_TOKEN)
      .send({
        email: 'synthetic.teacher.del@demo.school',
        fullName: 'Synthetic Physics Teacher',
        role: 'teacher',
        password: 'TempPass_1234!',
      });
    expect(tRes.status).toBe(201);
    const targetTeacherId = tRes.body.data.id as string;

    demoStore.documents.push({
      id: 'doc-teacher-approved-1',
      schoolId: DEMO_SCHOOL.id,
      uploadedBy: targetTeacherId,
      uploadedByRole: 'teacher',
      reviewedBy: DEMO_ADMIN.id,
      board: 'GSEB',
      curriculumBasis: 'NCERT',
      academicYear: '2025-2026',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      language: 'english',
      title: 'Approved Kepler Notes',
      sourceType: 'teacher_notes',
      version: 1,
      contentHash: 'hash-1',
      mimeType: 'application/pdf',
      sizeBytes: 2048,
      processingStatus: 'indexed',
      approvalStatus: 'approved',
      chunkCount: 5,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    demoStore.documents.push({
      id: 'doc-teacher-reviewed-1',
      schoolId: DEMO_SCHOOL.id,
      uploadedBy: DEMO_ADMIN.id,
      uploadedByRole: 'admin',
      reviewedBy: targetTeacherId,
      board: 'GSEB',
      curriculumBasis: 'NCERT',
      academicYear: '2025-2026',
      classLevel: 11,
      subjectName: 'Chemistry',
      language: 'english',
      title: 'Chemistry Solutions',
      sourceType: 'school_material',
      version: 1,
      contentHash: 'hash-2',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      processingStatus: 'indexed',
      approvalStatus: 'approved',
      chunkCount: 3,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    demoStore.teacherCorrections.push({
      id: 'corr-1',
      schoolId: DEMO_SCHOOL.id,
      conversationId: 'conv-other',
      messageId: 'msg-other',
      teacherId: targetTeacherId,
      correctedExplanation: 'Use g = GM/R^2 on the surface.',
      status: 'corrected',
      createdAt: new Date().toISOString(),
    });

    const previewRes = await request(app)
      .get(`/api/v1/admin/users/${targetTeacherId}/delete-preview`)
      .set('Authorization', ADMIN_TOKEN);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.affectedCounts.schoolDocumentsToReassign).toBe(1);
    expect(previewRes.body.data.affectedCounts.schoolDocumentReviewsToClear).toBe(1);
    expect(previewRes.body.data.affectedCounts.correctionsToAnonymize).toBe(1);

    const delRes = await request(app)
      .delete(`/api/v1/admin/users/${targetTeacherId}`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(delRes.status).toBe(200);
    expect(delRes.body.status).toBe('completed');

    // Teacher account removed & blocked
    expect(demoStore.users.some((u) => u.id === targetTeacherId)).toBe(false);
    const blockedReq = await request(app)
      .get('/api/v1/teacher/flagged')
      .set('Authorization', `Bearer demo-user:${targetTeacherId}`);
    expect(blockedReq.status).toBe(401);

    // School-owned approved documents preserved & reassigned to school admin
    const preservedDoc = demoStore.documents.find((d) => d.id === 'doc-teacher-approved-1');
    expect(preservedDoc).toBeDefined();
    expect(preservedDoc?.approvalStatus).toBe('approved');
    expect(preservedDoc?.uploadedBy).toBe(DEMO_ADMIN.id);

    const reviewedDoc = demoStore.documents.find((d) => d.id === 'doc-teacher-reviewed-1');
    expect(reviewedDoc?.reviewedBy).toBeUndefined();

    // Teacher correction scientific text preserved with teacher PII removed
    const corr = demoStore.teacherCorrections.find((c) => c.id === 'corr-1');
    expect(corr?.correctedExplanation).toContain('GM/R^2');
    expect(corr?.teacherId).toBe('');
  });

  it('Tests 8-10: enforces strict cross-school isolation, student/teacher denial, and admin self-delete / last-admin protection', async () => {
    // Test 8: Other school user in demo-school-002 cannot be viewed or deleted by School 1 admin, nor can other-school actor delete School 1 student
    demoStore.users.push({
      id: 'other-school-student-1',
      schoolId: 'demo-school-002',
      email: 'other.school@demo.school',
      fullName: 'Other School Student',
      role: 'student',
      classLevel: 11,
      isActive: true,
      createdAt: new Date().toISOString(),
    });
    const crossPreview = await request(app)
      .get('/api/v1/admin/users/other-school-student-1/delete-preview')
      .set('Authorization', ADMIN_TOKEN);
    expect(crossPreview.status).toBe(404);
    const crossDelete = await request(app)
      .delete('/api/v1/admin/users/other-school-student-1')
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(crossDelete.status).toBe(404);
    expect(demoStore.users.some((u) => u.id === 'other-school-student-1')).toBe(true);

    const otherTeacherAttempt = await request(app)
      .delete(`/api/v1/admin/users/${DEMO_STUDENT.id}`)
      .set('Authorization', OTHER_TEACHER_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(otherTeacherAttempt.status).toBe(403);

    // Test 9: Student or teacher attempting deletion is strictly denied (403)
    const studentAttempt = await request(app)
      .delete(`/api/v1/admin/users/${DEMO_STUDENT.id}`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(studentAttempt.status).toBe(403);

    const teacherAttempt = await request(app)
      .delete(`/api/v1/admin/users/${DEMO_STUDENT.id}`)
      .set('Authorization', TEACHER_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(teacherAttempt.status).toBe(403);

    // Test 10: Admin self-deletion & secondary/last-admin deletion are denied
    const selfAttempt = await request(app)
      .delete(`/api/v1/admin/users/${DEMO_ADMIN.id}`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(selfAttempt.status).toBe(400);

    // Adding a second active admin tests that admin deletion route is locked to student/teacher only
    demoStore.users.push({
      id: 'second-admin-002',
      schoolId: DEMO_SCHOOL.id,
      email: 'admin2@demo.school',
      fullName: 'Second Admin',
      role: 'admin',
      isActive: true,
      createdAt: new Date().toISOString(),
    });
    const adminTargetAttempt = await request(app)
      .delete('/api/v1/admin/users/second-admin-002')
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(adminTargetAttempt.status).toBe(403);
  });

  it('Tests 11 & 13: simulates Storage failure with Failed job lock & safe idempotent retry, and confirms Disable does not delete data', async () => {
    // Test 13: Disable preserves student chat history cleanly & blocks access; re-enable restores it
    demoStore.conversations.push({
      id: 'conv-disable-check',
      studentId: DEMO_STUDENT.id,
      schoolId: DEMO_SCHOOL.id,
      subjectId: 'demo-physics-12',
      subjectName: 'Physics',
      classLevel: 12,
      title: 'Preserve On Disable',
      language: 'english',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    });

    const disableRes = await request(app)
      .patch(`/api/v1/admin/users/${DEMO_STUDENT.id}/status`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ isActive: false });
    expect(disableRes.status).toBe(200);
    expect(demoStore.conversations.some((c) => c.id === 'conv-disable-check')).toBe(true);

    const disabledAccess = await request(app).get('/api/v1/conversations').set('Authorization', STUDENT_TOKEN);
    expect(disabledAccess.status).toBe(403);

    const reenableRes = await request(app)
      .patch(`/api/v1/admin/users/${DEMO_STUDENT.id}/status`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ isActive: true });
    expect(reenableRes.status).toBe(200);
    const restoredAccess = await request(app).get('/api/v1/conversations').set('Authorization', STUDENT_TOKEN);
    expect(restoredAccess.status).toBe(200);

    // Test 11: Provision synthetic student with attachment -> fail Storage once -> verify Failed job & lock -> retry succeeds cleanly
    const sRes = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', ADMIN_TOKEN)
      .send({
        email: 'retry.student@demo.school',
        fullName: 'Retry Student',
        role: 'student',
        classLevel: 11,
        password: 'RetryPass_1234!',
      });
    const retryStudentId = sRes.body.data.id as string;
    demoStore.attachments.set('att-retry-1', {
      id: 'att-retry-1',
      schoolId: DEMO_SCHOOL.id,
      studentId: retryStudentId,
      conversationId: 'conv-retry-1',
      messageId: 'm-retry-1',
      mimeType: 'image/png',
      sizeBytes: 64,
      buffer: Buffer.from([137, 80, 78, 71]),
      createdAt: new Date().toISOString(),
    });

    const storageSpy = vi
      .spyOn(userDeletionService, 'removeAttachmentBlobs')
      .mockRejectedValueOnce(new Error('Simulated Storage API 503 outage'));

    const failedDel = await request(app)
      .delete(`/api/v1/admin/users/${retryStudentId}`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(failedDel.status).toBe(500);
    expect(failedDel.body.status).toBe('failed');
    expect(failedDel.body.job.status).toBe('failed');

    // Account MUST remain blocked while cleanup failed, and cannot be re-enabled by status toggle
    const retryStudentReq = await request(app)
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer demo-user:${retryStudentId}`);
    expect(retryStudentReq.status).toBe(401);

    const reactivateBlocked = await request(app)
      .patch(`/api/v1/admin/users/${retryStudentId}/status`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ isActive: true });
    expect(reactivateBlocked.status).toBe(409);

    // Attachment still exists for retry
    expect(demoStore.attachments.has('att-retry-1')).toBe(true);

    // Restore Storage & retry safely -> completes cleanup
    storageSpy.mockRestore();
    const retryDel = await request(app)
      .delete(`/api/v1/admin/users/${retryStudentId}`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmPermanentDelete: true });
    expect(retryDel.status).toBe(200);
    expect(retryDel.body.status).toBe('completed');
    expect(demoStore.attachments.has('att-retry-1')).toBe(false);
    expect(demoStore.users.some((u) => u.id === retryStudentId)).toBe(false);
  });
});
