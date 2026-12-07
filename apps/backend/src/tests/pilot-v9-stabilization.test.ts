import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { v4 as uuidv4 } from 'uuid';
import { getDefaultAcademicYear } from '@doubtsolver/shared';
import { DEMO_ADMIN, DEMO_SCHOOL, DEMO_STUDENT, DEMO_TEACHER, demoStore } from '../demo/data';
import { syncSupabaseUserActiveStatus } from '../services/auth-status-sync.service';
import {
  querySchoolUsers,
  recoverInterruptedBulkOperationJobs,
  sanitizePostgrestFilterTerm,
  waitForBulkOperationJob,
} from '../services/bulk-user-ops.service';
import {
  buildTemplateCsv,
  reissueCredentialsForImportJob,
} from '../services/bulk-import.service';
import { credentialSlipService } from '../services/credential-slip.service';
import { ragService } from '../services/rag/rag.service';
import { embedText } from '../services/rag/embedder';
import { resetPilotTelemetryForTests } from '../services/pilot-telemetry.service';
import { buildSystemPrompt } from '../services/ai/prompt.builder';
import { aiService, writeSseEvent, endSseStream } from '../services/ai/ai.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT_TOKEN = 'Bearer demo-student-token-001';
const TEACHER_TOKEN = 'Bearer demo-teacher-token-001';
const ADMIN_TOKEN = 'Bearer demo-admin-token-001';

function resetState() {
  credentialSlipService.clearAll();
  resetPilotTelemetryForTests();
  demoStore.deletedUserIds.clear();
  demoStore.deletionJobs.length = 0;
  demoStore.userImportJobs.length = 0;
  demoStore.userImportRows.length = 0;
  demoStore.bulkOperationJobs.length = 0;
  demoStore.bulkOperationItems.clear();
  demoStore.selectionSnapshots.clear();
  demoStore.demoPasswords.clear();
  demoStore.conversations.length = 0;
  demoStore.attachments.clear();
  demoStore.documents.length = 0;
  demoStore.chunks.length = 0;
  demoStore.figures.length = 0;
  demoStore.figureFiles.clear();
  demoStore.documentFiles.clear();
  demoStore.curriculumTopics.length = 0;
  demoStore.teacherCorrections.length = 0;
  demoStore.reportEvidences.length = 0;
  demoStore.reportReviewHistory.length = 0;
  demoStore.notifications.length = 0;
  demoStore.auditLogs.length = 0;
  demoStore.tokenUsage.length = 0;
  demoStore.schoolSettings.academicYear = getDefaultAcademicYear();
  demoStore.schoolSettings.strictGroundedMode = false;
  demoStore.schoolSettings.dailyQuotaTokens = 500_000;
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
      assignedSubjects: ['Physics', 'Chemistry', 'Mathematics', 'Biology'],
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
}

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.MAX_STUDENT_DAILY_QUESTIONS;
  resetState();
});

describe('Version 9 Pilot Stabilization & Security Gates', () => {
  it('D: enforces server-side first-login password change on protected endpoints until password updated', async () => {
    resetState();
    const uid = 'demo-forced-pw-student-1';
    demoStore.users.push({
      id: uid,
      schoolId: DEMO_SCHOOL.id,
      email: 'adm9001@pilot.school.edu',
      fullName: 'Pilot First Login Student',
      role: 'student',
      classLevel: 11,
      admissionNumber: 'ADM9001',
      loginIdentifier: 'ADM9001',
      mustChangePassword: true,
      isActive: true,
      createdAt: new Date().toISOString(),
    });
    demoStore.demoPasswords.set(uid, 'TempPass#9001');

    const bearer = `Bearer demo-user:${uid}`;

    const convRes = await request(app).get('/api/v1/conversations').set('Authorization', bearer);
    expect(convRes.status).toBe(403);
    expect(convRes.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const subjRes = await request(app).get('/api/v1/subjects').set('Authorization', bearer);
    expect(subjRes.status).toBe(403);
    expect(subjRes.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const patchMeBlocked = await request(app)
      .patch('/api/v1/auth/me')
      .set('Authorization', bearer)
      .send({ classLevel: 12 });
    expect(patchMeBlocked.status).toBe(403);
    expect(patchMeBlocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const meRes = await request(app).get('/api/v1/auth/me').set('Authorization', bearer);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.mustChangePassword).toBe(true);

    const chgRes = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', bearer)
      .send({ currentPassword: 'TempPass#9001', newPassword: 'NewStrongPass#2026' });
    expect(chgRes.status).toBe(200);
    expect(chgRes.body.data.mustChangePassword).toBe(false);

    const convAfter = await request(app).get('/api/v1/conversations').set('Authorization', bearer);
    expect(convAfter.status).toBe(200);
  });

  it('E: rolls back profiles.is_active cleanly when Supabase Auth updateUserById returns error or rejects', async () => {
    let persistedIsActive = true;
    const mockClient = {
      from: vi.fn().mockImplementation(() => {
        let pendingUpdate: { is_active?: boolean } | null = null;
        const chain: Record<string, any> = {
          select: vi.fn(() => chain),
          update: vi.fn((payload: { is_active?: boolean }) => {
            pendingUpdate = payload;
            if (payload.is_active !== undefined) {
              persistedIsActive = payload.is_active;
            }
            return chain;
          }),
          eq: vi.fn(() => chain),
          neq: vi.fn(() => chain),
          maybeSingle: vi.fn(async () => ({
            data: {
              id: 'u-1',
              school_id: 's-1',
              role: 'student',
              full_name: 'Rollback Student',
              is_active: persistedIsActive,
              created_at: '2026-01-01T00:00:00Z',
            },
            error: null,
          })),
          single: vi.fn(async () => ({
            data: {
              id: 'u-1',
              school_id: 's-1',
              role: 'student',
              full_name: 'Rollback Student',
              is_active: pendingUpdate?.is_active ?? persistedIsActive,
              created_at: '2026-01-01T00:00:00Z',
            },
            error: null,
          })),
        };
        return chain;
      }),
      auth: {
        admin: {
          updateUserById: vi.fn(async () => ({
            data: { user: null },
            error: { message: 'Upstream Auth ban failed' },
          })),
        },
      },
    } as unknown as SupabaseClient;

    const res1 = await syncSupabaseUserActiveStatus(mockClient, {
      schoolId: 's-1',
      targetUserId: 'u-1',
      isActive: false,
    });
    expect(res1.ok).toBe(false);
    expect(res1.statusCode).toBe(502);
    expect(res1.rolledBack).toBe(true);
    expect(persistedIsActive).toBe(true);

    (mockClient.auth.admin.updateUserById as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Network reset')
    );
    const res2 = await syncSupabaseUserActiveStatus(mockClient, {
      schoolId: 's-1',
      targetUserId: 'u-1',
      isActive: false,
    });
    expect(res2.ok).toBe(false);
    expect(res2.rolledBack).toBe(true);
    expect(persistedIsActive).toBe(true);
  });

  it('A: paginates and filters >50 school users deterministically and sanitizes PostgREST filter terms', async () => {
    resetState();
    for (let i = 1; i <= 55; i++) {
      demoStore.users.push({
        id: `demo-page-student-${i}`,
        schoolId: DEMO_SCHOOL.id,
        email: `stud${i}@pilot.edu`,
        fullName: i % 2 === 0 ? `Even Patel ${i}` : `Odd Shah ${i}`,
        role: 'student',
        classLevel: i <= 30 ? 11 : 12,
        section: i % 3 === 0 ? 'A' : 'B',
        admissionNumber: `ADM-${String(i).padStart(4, '0')}`,
        isActive: i !== 10,
        createdAt: new Date(Date.now() + i * 1000).toISOString(),
      });
    }

    const page1 = await querySchoolUsers(DEMO_SCHOOL.id, {
      role: 'student',
      search: 'Patel',
      page: 1,
      pageSize: 10,
    });
    expect(page1.users.length).toBe(10);
    expect(page1.pagination.total).toBe(28); // DEMO_STUDENT (Aarav Patel) + 27 synthetic Even Patel rows
    expect(page1.pagination.totalPages).toBe(3);

    const page3 = await querySchoolUsers(DEMO_SCHOOL.id, {
      role: 'student',
      search: 'Patel',
      page: 3,
      pageSize: 10,
    });
    expect(page3.users.length).toBe(8);

    expect(sanitizePostgrestFilterTerm('a,role.eq.admin,(%test_1)')).toBe('a role.eq.admin \\%test\\_1');
  });

  it('B: recovers interrupted bulk deletion jobs idempotently and finalizes stuck status jobs', async () => {
    resetState();
    const u1 = 'demo-rec-del-1';
    const u2 = 'demo-rec-del-2';
    demoStore.users.push(
      {
        id: u1,
        schoolId: DEMO_SCHOOL.id,
        email: 'recdel1@pilot.edu',
        fullName: 'Recover Delete One',
        role: 'student',
        classLevel: 11,
        isActive: true,
        createdAt: new Date().toISOString(),
      },
      {
        id: u2,
        schoolId: DEMO_SCHOOL.id,
        email: 'recdel2@pilot.edu',
        fullName: 'Recover Delete Two',
        role: 'student',
        classLevel: 11,
        isActive: true,
        createdAt: new Date().toISOString(),
      }
    );

    const delJobId = uuidv4();
    demoStore.bulkOperationJobs.push({
      id: delJobId,
      schoolId: DEMO_SCHOOL.id,
      createdBy: DEMO_ADMIN.id,
      operationType: 'delete',
      status: 'processing',
      totalTargets: 2,
      processedCount: 1,
      succeededCount: 1,
      failedCount: 0,
      skippedCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    demoStore.bulkOperationItems.set(delJobId, [
      {
        id: uuidv4(),
        targetUserId: u1,
        targetName: 'Recover Delete One',
        targetRole: 'student',
        status: 'succeeded',
      },
      {
        id: uuidv4(),
        targetUserId: u2,
        targetName: 'Recover Delete Two',
        targetRole: 'student',
        status: 'pending',
      },
    ]);

    const statusJobId = uuidv4();
    demoStore.bulkOperationJobs.push({
      id: statusJobId,
      schoolId: DEMO_SCHOOL.id,
      createdBy: DEMO_ADMIN.id,
      operationType: 'disable',
      status: 'processing',
      totalTargets: 1,
      processedCount: 0,
      succeededCount: 0,
      failedCount: 0,
      skippedCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    demoStore.bulkOperationItems.set(statusJobId, [
      {
        id: uuidv4(),
        targetUserId: u1,
        targetName: 'Recover Delete One',
        targetRole: 'student',
        status: 'pending',
      },
    ]);

    const summary = await recoverInterruptedBulkOperationJobs();
    expect(summary.resumed).toBe(1);
    expect(summary.finalized).toBe(1);

    await waitForBulkOperationJob(delJobId);
    const recoveredDel = demoStore.bulkOperationJobs.find((j) => j.id === delJobId)!;
    expect(recoveredDel.status).toBe('completed');
    expect(recoveredDel.succeededCount).toBe(2);
    expect(demoStore.users.some((u) => u.id === u2)).toBe(false);

    const recoveredStatus = demoStore.bulkOperationJobs.find((j) => j.id === statusJobId)!;
    expect(recoveredStatus.status).toBe('failed');
    expect(recoveredStatus.failedCount).toBe(1);
  });

  it('C: reissues credentials across >500 created import rows without 500-row truncation and skips activated accounts', async () => {
    resetState();
    const jobId = uuidv4();
    const now = new Date().toISOString();
    demoStore.userImportJobs.push({
      id: jobId,
      schoolId: DEMO_SCHOOL.id,
      createdBy: DEMO_ADMIN.id,
      targetRole: 'student',
      fileFormat: 'csv',
      duplicateMode: 'skip_existing',
      fileName: 'large-batch.csv',
      status: 'completed',
      totalRows: 525,
      validRows: 525,
      invalidRows: 0,
      existingRows: 0,
      duplicateRows: 0,
      estimatedNew: 525,
      processedRows: 525,
      createdCount: 525,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      idempotencyKey: `idem-${jobId}`,
      createdAt: now,
      updatedAt: now,
    });

    for (let i = 1; i <= 525; i++) {
      const uid = `demo-reissue-${i}`;
      demoStore.users.push({
        id: uid,
        schoolId: DEMO_SCHOOL.id,
        email: `r${i}@pilot.edu`,
        fullName: `Batch Student ${i}`,
        role: 'student',
        classLevel: 11,
        mustChangePassword: i !== 1,
        isActive: true,
        createdAt: now,
      });
      demoStore.userImportRows.push({
        id: uuidv4(),
        jobId,
        schoolId: DEMO_SCHOOL.id,
        rowNumber: i,
        loginIdentifier: `ADM${i}`,
        fullName: `Batch Student ${i}`,
        rowStatus: 'created',
        validationErrors: [],
        createdUserId: uid,
        rawData: {},
        normalizedData: {},
      });
    }

    const fullSlip = await reissueCredentialsForImportJob({
      jobId,
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      actorRole: 'admin',
    });
    expect(fullSlip.count).toBe(524);
    expect(fullSlip.totalCreated).toBe(525);
    expect(fullSlip.hasMore).toBe(false);

    const pageSlice = await reissueCredentialsForImportJob({
      jobId,
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      actorRole: 'admin',
      offset: 0,
      limit: 200,
    });
    expect(pageSlice.count).toBe(199);
    expect(pageSlice.hasMore).toBe(true);
    expect(pageSlice.nextOffset).toBe(200);
  });

  it('F: computes current academic year dynamically instead of stale 2025-2026 fallback', () => {
    expect(getDefaultAcademicYear(new Date('2026-12-06T12:00:00Z'))).toBe('2026-2027');
    expect(getDefaultAcademicYear(new Date('2027-02-15T12:00:00Z'))).toBe('2026-2027');
    expect(getDefaultAcademicYear(new Date('2027-04-01T12:00:00Z'))).toBe('2027-2028');
    const csvTemplate = buildTemplateCsv('student');
    expect(csvTemplate).toContain(getDefaultAcademicYear());
  });

  it('Phase 6: enforces MAX_STUDENT_DAILY_QUESTIONS fair-use limit and surfaces telemetry in admin overview', async () => {
    resetState();
    process.env.MAX_STUDENT_DAILY_QUESTIONS = '2';

    vi.spyOn(aiService, 'streamResponse').mockImplementation(async (params, res) => {
      const mockResult = {
        content: 'Mock verified explanation.',
        promptTokens: 120,
        completionTokens: 80,
        model: 'gemini-test-mock',
        isDemo: true,
        finishReason: 'STOP' as const,
      };
      writeSseEvent(res, { delta: mockResult.content });
      await params.onBeforeEnd?.(mockResult);
      endSseStream(res, 'STOP', { groundingStatus: 'general_ai', citations: [] });
      return mockResult;
    });

    const subjList = await request(app).get('/api/v1/subjects').set('Authorization', STUDENT_TOKEN);
    const physics12 = (subjList.body.data as Array<{ id: string; name: string; classLevel: number }>).find(
      (s) => s.name === 'Physics' && s.classLevel === 12
    )!;

    const conv = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_TOKEN)
      .send({ subjectId: physics12.id });
    expect(conv.status).toBe(201);
    const convId = conv.body.data.id as string;

    const r1 = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ content: 'Question 1 about Gauss law' });
    expect(r1.status).toBe(200);

    const r2 = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ content: 'Question 2 about electric flux' });
    expect(r2.status).toBe(200);

    const r3 = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ content: 'Question 3 exceeds fair use' });
    expect(r3.status).toBe(429);
    expect(r3.body.quotaScope).toBe('student_questions');

    const overviewRes = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', ADMIN_TOKEN);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.data.stats.telemetry.todayQuestionsCount).toBe(2);
    expect(overviewRes.body.data.stats.telemetry.aiCallsSucceeded).toBe(2);
    expect(overviewRes.body.data.stats.telemetry.dailyQuestionQuotaPerStudent).toBe(2);
  });

  it('TEST A, TEST B & TEST C: isolates prism doubts from Kepler orbit PDF figures, shows real prism diagrams when uploaded, and preserves immutable report evidence', async () => {
    resetState();
    const yr = getDefaultAcademicYear();
    demoStore.schoolSettings.academicYear = yr;
    const now = new Date().toISOString();

    const gravDocId = uuidv4();
    const gravText =
      'Kepler First Law: All planets move in elliptical orbits with the Sun situated at one of the foci (Fig. 7.1(a) perihelion P and aphelion A).';
    const gravVec = (await embedText(gravText)).vector;

    demoStore.documents.push({
      id: gravDocId,
      schoolId: DEMO_SCHOOL.id,
      uploadedBy: DEMO_ADMIN.id,
      reviewedBy: DEMO_ADMIN.id,
      board: 'GSEB',
      curriculumBasis: 'NCERT / GSEB',
      title: 'NCERT Class 11 Gravitation',
      sourceType: 'ncert_textbook',
      sourceAuthority: 'NCERT Official',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      language: 'english',
      academicYear: yr,
      contentHash: `hash-${gravDocId}`,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      processingStatus: 'indexed',
      approvalStatus: 'approved',
      allowFigureDisplay: true,
      version: 1,
      chunkCount: 1,
      figureCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    demoStore.chunks.push({
      id: uuidv4(),
      documentId: gravDocId,
      schoolId: DEMO_SCHOOL.id,
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      academicYear: yr,
      language: 'english',
      pageNumber: 128,
      chunkIndex: 0,
      chunkText: gravText,
      embedding: gravVec,
      approvalStatus: 'approved',
      createdAt: now,
    });
    const keplerFigId = uuidv4();
    demoStore.figures.push({
      id: keplerFigId,
      documentId: gravDocId,
      schoolId: DEMO_SCHOOL.id,
      academicYear: yr,
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      pageNumber: 128,
      figureLabel: 'Fig. 7.1(a)',
      caption: 'An ellipse traced out by a planet around the sun',
      altText: 'Elliptical planetary orbit showing Sun at focus F and perihelion P',
      keywords: ['kepler', 'orbit', 'ellipse', 'sun', 'perihelion', 'gravitation'],
      visualType: 'raster',
      mimeType: 'image/png',
      imageUrl: `/api/v1/documents/figures/${keplerFigId}`,
      embedding: gravVec,
      version: 1,
      approvalStatus: 'approved',
      createdAt: now,
    });

    // TEST A: Ask about optical prism WITHOUT uploading any image while only Gravitation PDF exists
    const ragA = await ragService.retrieveRelevantContext({
      schoolId: DEMO_SCHOOL.id,
      classLevel: 11,
      subjectName: 'Physics',
      query: 'What is prizm explain with diagram',
    });
    const visualsA = await ragService.retrieveRelevantVisuals({
      schoolId: DEMO_SCHOOL.id,
      classLevel: 11,
      subjectName: 'Physics',
      query: 'What is prizm explain with diagram',
      citations: ragA.citations,
      groundingStatus: ragA.groundingStatus,
      strictGroundedMode: false,
    });
    expect(visualsA.visuals.some((v) => v.figureLabel === 'Fig. 7.1(a)')).toBe(false);

    const promptNoImg = buildSystemPrompt({
      classLevel: 11,
      subjectName: 'Physics',
      language: 'english',
      explanationMode: 'detailed',
      hasImage: false,
      visualGuides: visualsA.visuals.map((v) => ({
        id: v.id,
        title: v.title,
        kind: v.kind,
        sourceTitle: v.sourceTitle,
        pageNumber: v.pageNumber,
        caption: v.caption,
      })),
    });
    expect(promptNoImg).not.toContain('The student has uploaded an image');

    // TEST B: Approved Ray Optics / Prism document exists -> retrieves Prism figure, NEVER Kepler
    const prismDocId = uuidv4();
    const prismText =
      'Refraction through a triangular glass prism produces angle of deviation delta = i + e - A and dispersion into VIBGYOR spectrum.';
    const prismVec = (await embedText(prismText)).vector;

    demoStore.documents.push({
      id: prismDocId,
      schoolId: DEMO_SCHOOL.id,
      uploadedBy: DEMO_ADMIN.id,
      reviewedBy: DEMO_ADMIN.id,
      board: 'GSEB',
      curriculumBasis: 'NCERT / GSEB',
      title: 'NCERT Ray Optics Prism Module',
      sourceType: 'ncert_textbook',
      sourceAuthority: 'NCERT Official',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Ray Optics and Optical Instruments',
      language: 'english',
      academicYear: yr,
      contentHash: `hash-${prismDocId}`,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      processingStatus: 'indexed',
      approvalStatus: 'approved',
      allowFigureDisplay: true,
      version: 1,
      chunkCount: 1,
      figureCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    demoStore.chunks.push({
      id: uuidv4(),
      documentId: prismDocId,
      schoolId: DEMO_SCHOOL.id,
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Ray Optics and Optical Instruments',
      academicYear: yr,
      language: 'english',
      pageNumber: 42,
      chunkIndex: 0,
      chunkText: prismText,
      embedding: prismVec,
      approvalStatus: 'approved',
      createdAt: now,
    });
    const prismFigId = uuidv4();
    demoStore.figures.push({
      id: prismFigId,
      documentId: prismDocId,
      schoolId: DEMO_SCHOOL.id,
      academicYear: yr,
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Ray Optics and Optical Instruments',
      pageNumber: 42,
      figureLabel: 'Fig. 9.21',
      caption: 'Refraction of light through a triangular glass prism ABC showing angle of deviation',
      altText: 'Triangular glass prism refracting light ray',
      keywords: ['prism', 'prizm', 'refraction', 'deviation', 'ray', 'optics'],
      visualType: 'raster',
      mimeType: 'image/png',
      imageUrl: `/api/v1/documents/figures/${prismFigId}`,
      embedding: prismVec,
      version: 1,
      approvalStatus: 'approved',
      createdAt: now,
    });

    const ragB = await ragService.retrieveRelevantContext({
      schoolId: DEMO_SCHOOL.id,
      classLevel: 11,
      subjectName: 'Physics',
      query: 'Explain refraction through a triangular glass prism with diagram',
    });
    const visualsB = await ragService.retrieveRelevantVisuals({
      schoolId: DEMO_SCHOOL.id,
      classLevel: 11,
      subjectName: 'Physics',
      query: 'Explain refraction through a triangular glass prism with diagram',
      citations: ragB.citations,
      groundingStatus: ragB.groundingStatus,
      strictGroundedMode: false,
    });
    expect(visualsB.visuals.length).toBeGreaterThan(0);
    expect(visualsB.visuals[0].figureLabel).toBe('Fig. 9.21');
    expect(visualsB.visuals.some((v) => v.figureLabel === 'Fig. 7.1(a)')).toBe(false);

    // TEST C: Reported answer snapshot preserves exact Markdown, LaTeX & historical visual for teacher review
    const subjListC = await request(app).get('/api/v1/subjects').set('Authorization', STUDENT_TOKEN);
    const physics11 = (subjListC.body.data as Array<{ id: string; name: string; classLevel: number }>).find(
      (s) => s.name === 'Physics' && s.classLevel === 11
    )!;

    const convRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_TOKEN)
      .send({ subjectId: physics11.id });
    expect(convRes.status).toBe(201);
    const convId = convRes.body.data.id as string;

    const convo = demoStore.conversations.find((c) => c.id === convId)!;
    const qId = uuidv4();
    const aId = uuidv4();
    convo.messages.push(
      {
        id: qId,
        conversationId: convId,
        role: 'user',
        content: 'what is prizm explain with diagram',
        isFlagged: false,
        createdAt: now,
      },
      {
        id: aId,
        conversationId: convId,
        role: 'assistant',
        content: '### Optical Prism\n[[visual:fig.1]]\n$$\\delta = i + e - A$$',
        replyToMessageId: qId,
        groundingStatus: 'approved_school_sources',
        visuals: [
          {
            id: 'fig.1',
            kind: 'extracted_figure',
            figureId: prismFigId,
            title: 'Refraction through triangular prism',
            caption: 'Refraction through triangular prism',
            figureLabel: 'Fig. 9.21',
            sourceTitle: 'NCERT Ray Optics Prism Module',
            pageNumber: 42,
            sourceType: 'ncert_textbook',
            sourceAuthority: 'NCERT Official',
            imageUrl: `/api/v1/documents/figures/${prismFigId}`,
            attributionLabel: 'NCERT Ray Optics Prism Module · p. 42',
            altText: 'Triangular glass prism diagram',
          },
        ],
        isFlagged: false,
        createdAt: now,
      }
    );

    const reportRes = await request(app)
      .post(`/api/v1/conversations/${convId}/messages/${aId}/feedback`)
      .set('Authorization', STUDENT_TOKEN)
      .send({
        feedbackType: 'incorrect',
        reportCategory: 'incorrect_figure',
        comment: 'Diagram mismatch check',
      });
    expect(reportRes.status).toBe(201);

    const teacherQueue = await request(app)
      .get('/api/v1/teacher/flagged?status=queue')
      .set('Authorization', TEACHER_TOKEN);
    expect(teacherQueue.status).toBe(200);
    const evidenceItem = teacherQueue.body.data[0]?.reportEvidences?.find(
      (x: { messageId: string }) => x.messageId === aId
    );
    expect(evidenceItem).toBeDefined();
    expect(evidenceItem.answerContent).toContain('$$\\delta = i + e - A$$');
    expect(evidenceItem.visuals?.[0]?.id).toBe('fig.1');
    expect(evidenceItem.visuals?.[0]?.figureLabel).toBe('Fig. 9.21');
  });
});
