import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { demoStore } from '../demo/data';
import { ragService } from '../services/rag/rag.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT_TOKEN = 'Bearer demo-student-token-001';
const TEACHER_TOKEN = 'Bearer demo-teacher-token-001';
const OTHER_TEACHER_TOKEN = 'Bearer demo-teacher-token-other-school';
const ADMIN_TOKEN = 'Bearer demo-admin-token-001';

function buildMinimalValidPdf(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefStart = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

afterEach(() => {
  vi.restoreAllMocks();
  demoStore.documents.length = 0;
  demoStore.chunks.length = 0;
  demoStore.documentFiles.clear();
  demoStore.curriculumTopics.length = 0;
  demoStore.conversations.length = 0;
  demoStore.attachments.clear();
  demoStore.savedAnswers.length = 0;
  demoStore.teacherCorrections.length = 0;
  demoStore.auditLogs.length = 0;
  demoStore.tokenUsage.length = 0;
  demoStore.schoolSettings.name = 'Gyanmanjari Vidyapith (Demo)';
  demoStore.schoolSettings.academicYear = '2025-2026';
  demoStore.schoolSettings.strictGroundedMode = false;
  demoStore.schoolSettings.allowedClasses = [11, 12];
  demoStore.schoolSettings.activeSubjects = ['Physics', 'Chemistry', 'Mathematics', 'Biology'];
  demoStore.schoolSettings.dailyQuotaTokens = 500_000;

  for (const u of demoStore.users) {
    u.isActive = true;
    if (u.id === 'demo-student-001') u.classLevel = 11;
  }
});

describe('Version 8 Stabilization & Pilot Acceptance Suite', () => {
  it('verifies additive migration 005 contains strict non-admin official-doc RLS/trigger guards, archive exclusions, private bucket & quota columns', () => {
    const migrationPath = path.resolve(__dirname, '../db/migrations/005_stabilization_rag_quotas.sql');
    expect(fs.existsSync(migrationPath)).toBe(true);
    const sql = fs.readFileSync(migrationPath, 'utf8');

    expect(sql).toContain('daily_quota_tokens');
    expect(sql).toContain('active_subjects');
    expect(sql).toContain('learning-materials');
    expect(sql).toContain('indexing_version');
    expect(sql).toContain('replaced_by_document_id');
    expect(sql).toContain('archived_at');
    expect(sql).toContain('guard_learning_documents_integrity');
    expect(sql).toContain("source_type IN ('ncert_textbook', 'gseb_syllabus')");
    expect(sql).toContain('get_school_daily_token_usage');
    expect(sql).toContain('get_student_daily_token_usage');
    expect(sql).toContain('archived_at IS NULL');
  });

  it('Scenario 1, 3 & 4: automatic PDF upload -> processing -> preview -> approval -> instant English/Gujarati/Roman-Gujarati retrieval with real citations & no restart', async () => {
    const pdfBuf = buildMinimalValidPdf(
      'GSEB Class 11 Physics Laws of Motion. Impulse equals change in momentum J = F * dt = dp.'
    );

    const uploadRes = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'GSEB Ch5 Impulse & Momentum Module')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('chapterName', 'Laws of Motion')
      .field('sourceType', 'teacher_notes')
      .field('language', 'english')
      .attach('file', pdfBuf, { filename: 'ch5-impulse.pdf', contentType: 'application/pdf' });

    expect(uploadRes.status).toBe(201);
    const docId = uploadRes.body.data.id as string;
    expect(uploadRes.body.data.approvalStatus).toBe('pending');
    expect(uploadRes.body.data.processingStatus).toBe('indexed');
    expect(uploadRes.body.data.chunkCount).toBeGreaterThan(0);

    // Before approval: unretrieved ('general_ai' when non-strict, 'unverified' when strictGroundedMode=true)
    const preApprovalRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Laws of Motion',
      query: 'What is impulse formula J = dp?',
    });
    expect(preApprovalRag.citations).toHaveLength(0);
    expect(preApprovalRag.groundingStatus).toBe('general_ai');

    demoStore.schoolSettings.strictGroundedMode = true;
    const preApprovalStrict = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Laws of Motion',
      query: 'What is impulse formula J = dp?',
    });
    expect(preApprovalStrict.groundingStatus).toBe('unverified');
    demoStore.schoolSettings.strictGroundedMode = false;

    // Teacher preview endpoint works
    const previewRes = await request(app)
      .get(`/api/v1/documents/${docId}/preview`)
      .set('Authorization', TEACHER_TOKEN);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.chunks.length).toBeGreaterThan(0);
    expect(previewRes.body.data.document.title).toBe('GSEB Ch5 Impulse & Momentum Module');

    // Admin approves -> instant retrieval works without restart
    const approveRes = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved', reviewerNotes: 'Verified Class 11 Physics note' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.approvalStatus).toBe('approved');

    const englishRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Laws of Motion',
      query: 'State the formula for impulse and change in momentum',
    });
    expect(englishRag.groundingStatus).toBe('approved_school_sources');
    expect(englishRag.citations.length).toBeGreaterThan(0);
    expect(englishRag.citations[0].documentTitle).toBe('GSEB Ch5 Impulse & Momentum Module');
    expect(englishRag.citations[0].pageNumber).toBe(1);
    expect(englishRag.citations[0].excerpt).toContain('Impulse');

    // Upload a bilingual / momentum note and test Gujarati + Roman Gujarati cross-lingual expansion
    const gujNote = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Physics Motion Force Reference')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('chapterName', 'Laws of Motion')
      .field('sourceType', 'teacher_notes')
      .attach(
        'file',
        Buffer.from('Newton second law force mass acceleration momentum p = m*v.', 'utf8'),
        { filename: 'guj-bridge.txt', contentType: 'text/plain' }
      );
    expect(gujNote.status).toBe(201);
    await request(app)
      .patch(`/api/v1/documents/${gujNote.body.data.id}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved' });

    const gujRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Laws of Motion',
      query: 'વેગમાન અને બળ નો સંબંધ સમજાવો',
    });
    expect(gujRag.citations.length).toBeGreaterThan(0);

    const romanGujRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Laws of Motion',
      query: 'vegman ane bal no samikaran samjavo',
    });
    expect(romanGujRag.citations.length).toBeGreaterThan(0);
  });

  it('Scenario 2 & 5: version replace auto-archives prior doc, archive excludes chunks, reprocess resets pending, & startup recovers stuck jobs', async () => {
    // Version 1
    const v1 = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Organic Basics')
      .field('classLevel', '11')
      .field('subjectName', 'Chemistry')
      .field('chapterName', 'Organic Chemistry')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from('V1 unique token OLD_CARBOCATION_RULE.', 'utf8'), {
        filename: 'org-v1.txt',
        contentType: 'text/plain',
      });
    expect(v1.status).toBe(201);
    const v1Id = v1.body.data.id as string;

    await request(app)
      .patch(`/api/v1/documents/${v1Id}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved' });

    // Identical content without allowNewVersion=true returns 409 Conflict
    const dupConflict = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Organic Basics')
      .field('classLevel', '11')
      .field('subjectName', 'Chemistry')
      .field('chapterName', 'Organic Chemistry')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from('V1 unique token OLD_CARBOCATION_RULE.', 'utf8'), {
        filename: 'org-v1.txt',
        contentType: 'text/plain',
      });
    expect(dupConflict.status).toBe(409);

    const v2 = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Organic Basics')
      .field('classLevel', '11')
      .field('subjectName', 'Chemistry')
      .field('chapterName', 'Organic Chemistry')
      .field('sourceType', 'teacher_notes')
      .field('allowNewVersion', 'true')
      .attach('file', Buffer.from('V2 unique token NEW_HYPERCONJUGATION_RULE.', 'utf8'), {
        filename: 'org-v2.txt',
        contentType: 'text/plain',
      });
    expect(v2.status).toBe(201);
    const v2Id = v2.body.data.id as string;
    expect(v2.body.data.version).toBe(2);

    // Approving v2 automatically archives v1
    await request(app)
      .patch(`/api/v1/documents/${v2Id}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved' });

    const v1Doc = demoStore.documents.find((d) => d.id === v1Id)!;
    expect(v1Doc.approvalStatus).toBe('archived');
    expect(v1Doc.replacedByDocumentId).toBe(v2Id);

    // Reprocess v2 bumps indexingVersion and reverts approvalStatus to pending
    const reproc = await request(app)
      .post(`/api/v1/documents/${v2Id}/reprocess`)
      .set('Authorization', ADMIN_TOKEN);
    expect(reproc.status).toBe(200);
    expect(reproc.body.data.indexingVersion).toBe(2);
    expect(reproc.body.data.approvalStatus).toBe('pending');

    // After re-approving, archiving removes from active retrieval
    await request(app)
      .patch(`/api/v1/documents/${v2Id}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved' });
    const archRes = await request(app)
      .post(`/api/v1/documents/${v2Id}/archive`)
      .set('Authorization', ADMIN_TOKEN);
    expect(archRes.status).toBe(200);
    expect(archRes.body.data.approvalStatus).toBe('archived');

    const postArchiveRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Chemistry',
      chapterName: 'Organic Chemistry',
      query: 'NEW_HYPERCONJUGATION_RULE',
    });
    expect(postArchiveRag.citations).toHaveLength(0);

    // Stuck processing job recovery on restart:
    // 1) Document with retained private storage buffer recovers cleanly to indexed
    const stuckWithFileId = uuidv4();
    demoStore.documentFiles.set(
      stuckWithFileId,
      Buffer.from('GSEB Physics Thermal Conductivity K formula recovery check.', 'utf8')
    );
    demoStore.documents.push({
      id: stuckWithFileId,
      schoolId: 'demo-school-001',
      uploadedBy: 'demo-teacher-001',
      classLevel: 11,
      subjectName: 'Physics',
      board: 'GSEB',
      curriculumBasis: 'GSEB / NCERT 2025-26',
      academicYear: '2025-2026',
      title: 'Stuck Recoverable Job',
      sourceType: 'teacher_notes',
      sourceAuthority: 'Teacher',
      contentHash: 'stuck-recoverable-hash',
      language: 'english',
      version: 1,
      mimeType: 'text/plain',
      sizeBytes: 58,
      processingStatus: 'processing',
      approvalStatus: 'pending',
      chunkCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    // 2) Document missing stored buffer marks safely as failed rather than hanging in 'processing'
    const stuckMissingId = uuidv4();
    demoStore.documents.push({
      id: stuckMissingId,
      schoolId: 'demo-school-001',
      uploadedBy: 'demo-teacher-001',
      classLevel: 11,
      subjectName: 'Physics',
      board: 'GSEB',
      curriculumBasis: 'GSEB / NCERT 2025-26',
      academicYear: '2025-2026',
      title: 'Stuck Missing-File Job',
      sourceType: 'teacher_notes',
      sourceAuthority: 'Teacher',
      contentHash: 'stuck-missing-hash',
      language: 'english',
      version: 1,
      mimeType: 'text/plain',
      sizeBytes: 10,
      processingStatus: 'processing',
      approvalStatus: 'pending',
      chunkCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const rec = await ragService.recoverInterruptedJobs();
    expect(rec.recovered).toBe(1);
    expect(rec.failed).toBe(1);
    expect(demoStore.documents.find((d) => d.id === stuckWithFileId)?.processingStatus).toBe('indexed');
    const stuckMissing = demoStore.documents.find((d) => d.id === stuckMissingId)!;
    expect(stuckMissing.processingStatus).toBe('failed');
    expect(stuckMissing.errorMessage).toContain('Interrupted job');
  });

  it('Scenario 6: blocks School Admin upload API and enforces admin-only governance for official ncert_textbook docs', async () => {
    // Phase 3: School Admin CANNOT call teacher-only material-upload API directly
    const adminUploadAttempt = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', ADMIN_TOKEN)
      .field('title', 'Admin Direct Upload Attempt')
      .field('classLevel', '12')
      .field('subjectName', 'Physics')
      .field('sourceType', 'ncert_textbook')
      .attach('file', Buffer.from('Coulomb law inverse square force.', 'utf8'), {
        filename: 'ncert-electro.txt',
        contentType: 'text/plain',
      });
    expect(adminUploadAttempt.status).toBe(403);

    // Teacher uploads official draft -> starts pending
    const ncertUpload = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'NCERT Class 12 Electrostatics')
      .field('classLevel', '12')
      .field('subjectName', 'Physics')
      .field('sourceType', 'ncert_textbook')
      .attach('file', Buffer.from('Coulomb law inverse square force.', 'utf8'), {
        filename: 'ncert-electro.txt',
        contentType: 'text/plain',
      });
    expect(ncertUpload.status).toBe(201);
    const docId = ncertUpload.body.data.id as string;

    // Teacher CANNOT approve official ncert_textbook even if uploaded by someone else
    const teacherAttempt = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', TEACHER_TOKEN)
      .send({ approvalStatus: 'approved' });
    expect(teacherAttempt.status).toBe(403);

    // Admin approves official doc
    const adminApprove = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved' });
    expect(adminApprove.status).toBe(200);
  });

  it('Scenario 7 & 8: persists school settings/quotas, filters subjects by activeSubjects, enforces student/school 429 quota, & verifies admin stats', async () => {
    const patchSettings = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', ADMIN_TOKEN)
      .send({
        dailyQuotaTokens: 1200,
        activeSubjects: ['Physics', 'Mathematics'],
        strictGroundedMode: true,
        academicYear: '2026-2027',
      });
    expect(patchSettings.status).toBe(200);
    expect(patchSettings.body.data.dailyQuotaTokens).toBe(1200);
    expect(patchSettings.body.data.activeSubjects).toEqual(['Physics', 'Mathematics']);
    expect(patchSettings.body.data.academicYear).toBe('2026-2027');

    // Subjects endpoint honors activeSubjects filter
    const subRes = await request(app)
      .get('/api/v1/subjects')
      .set('Authorization', STUDENT_TOKEN);
    expect(subRes.status).toBe(200);
    const subjectNames = Array.from(new Set((subRes.body.data as Array<{ name: string }>).map((s) => s.name)));
    expect(subjectNames).toEqual(['Physics', 'Mathematics']);

    // Create conversation & hit school daily quota
    const conv = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_TOKEN)
      .send({ subjectId: 'demo-physics-11', language: 'english' });
    const convId = conv.body.data.id as string;

    demoStore.tokenUsage.push({
      id: uuidv4(),
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      conversationId: convId,
      promptTokens: 750,
      completionTokens: 500,
      model: 'gemini-3.5-flash-lite',
      createdAt: new Date().toISOString(),
    });

    const quotaBlocked = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ content: 'Solve kinematics problem', explanationMode: 'simple' });
    expect(quotaBlocked.status).toBe(429);
    expect(quotaBlocked.body.error).toContain('quota');

    // Admin overview reports real dailyTokensUsed and settings
    const overview = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', ADMIN_TOKEN);
    expect(overview.status).toBe(200);
    expect(overview.body.data.stats.dailyTokensUsed).toBe(1250);
    expect(overview.body.data.settings.dailyQuotaTokens).toBe(1200);
  });

  it('Scenario 9 & 10: rejects deactivated student/teacher immediately, validates auth/me class updates, & checks recovery confirm safety', async () => {
    // Student profile classLevel update via /auth/me
    const patchMe = await request(app)
      .patch('/api/v1/auth/me')
      .set('Authorization', STUDENT_TOKEN)
      .send({ classLevel: 12 });
    expect(patchMe.status).toBe(200);
    expect(patchMe.body.data.classLevel).toBe(12);

    // Deactivate student -> immediate 403 on login and API
    const student = demoStore.users.find((u) => u.id === 'demo-student-001')!;
    student.isActive = false;

    const studentMeBlocked = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', STUDENT_TOKEN);
    expect(studentMeBlocked.status).toBe(403);

    const studentLoginBlocked = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'student@demo.school', password: 'demo1234' });
    expect(studentLoginBlocked.status).toBe(403);

    // Deactivate teacher -> immediate 403 on teacher portal routes
    const teacher = demoStore.users.find((u) => u.id === 'demo-teacher-001')!;
    teacher.isActive = false;
    const teacherRouteBlocked = await request(app)
      .get('/api/v1/teacher/flagged')
      .set('Authorization', TEACHER_TOKEN);
    expect(teacherRouteBlocked.status).toBe(403);

    // Recovery confirmation cannot bypass normal password check in demo mode
    const recoveryRes = await request(app)
      .post('/api/v1/auth/reset-password-confirm')
      .send({ accessToken: 'regular-token', newPassword: 'NewPassword123!' });
    expect(recoveryRes.status).toBe(400);
  });

  it('Scenario 11, 12, 13 & 14: multi-flagged teacher review, user-msg block, audit logs, cleanup on delete, 409 saved dup, /ready & CORS', async () => {
    const convRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_TOKEN)
      .send({ subjectId: 'demo-physics-11', language: 'english' });
    const convId = convRes.body.data.id as string;
    const convo = demoStore.conversations.find((c) => c.id === convId)!;

    const attId = uuidv4();
    const uMsgId = uuidv4();
    const aMsg1 = uuidv4();
    const aMsg2 = uuidv4();

    demoStore.attachments.set(attId, {
      id: attId,
      schoolId: 'demo-school-001',
      studentId: 'demo-student-001',
      conversationId: convId,
      messageId: uMsgId,
      mimeType: 'image/png',
      sizeBytes: 8,
      buffer: Buffer.from('89504e470d0a1a0a', 'hex'),
      createdAt: new Date().toISOString(),
    });

    convo.messages.push(
      {
        id: uMsgId,
        conversationId: convId,
        role: 'user',
        content: 'Question with diagram',
        imageUrl: `/api/v1/attachments/${attId}`,
        isFlagged: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: aMsg1,
        conversationId: convId,
        role: 'assistant',
        replyToMessageId: uMsgId,
        content: 'First answer',
        isFlagged: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: aMsg2,
        conversationId: convId,
        role: 'assistant',
        replyToMessageId: uMsgId,
        content: 'Second answer',
        isFlagged: false,
        createdAt: new Date().toISOString(),
      }
    );

    // Flagging a user message is blocked
    const flagUserMsg = await request(app)
      .patch(`/api/v1/conversations/${convId}/messages/${uMsgId}/flag`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ reason: 'Invalid flag target' });
    expect(flagUserMsg.status).toBe(400);

    // Flag BOTH assistant answers
    await request(app)
      .patch(`/api/v1/conversations/${convId}/messages/${aMsg1}/flag`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ reason: 'Wrong unit in step 1' });
    await request(app)
      .patch(`/api/v1/conversations/${convId}/messages/${aMsg2}/flag`)
      .set('Authorization', STUDENT_TOKEN)
      .send({ reason: 'Missing vector sign' });

    const flaggedRes = await request(app)
      .get('/api/v1/teacher/flagged')
      .set('Authorization', TEACHER_TOKEN);
    expect(flaggedRes.status).toBe(200);
    expect(flaggedRes.body.data).toHaveLength(1);
    const flaggedEntry = flaggedRes.body.data[0];
    const flaggedAssistantMsgs = (flaggedEntry.messages as Array<{ role: string; isFlagged: boolean }>).filter(
      (m) => m.role === 'assistant' && m.isFlagged
    );
    expect(flaggedAssistantMsgs).toHaveLength(2);
    expect(flaggedEntry.messages.some((m: { imageUrl?: string }) => m.imageUrl === `/api/v1/attachments/${attId}`)).toBe(true);

    // Teacher submits correction -> writes audit log & attaches to flagged payload
    const corrRes = await request(app)
      .post(`/api/v1/teacher/flagged/${convId}/${aMsg1}/review`)
      .set('Authorization', TEACHER_TOKEN)
      .send({ status: 'corrected', correctedExplanation: 'Use SI unit N*s instead of kg.' });
    expect(corrRes.status).toBe(201);

    const otherTeacherAttempt = await request(app)
      .post(`/api/v1/teacher/flagged/${convId}/${aMsg1}/review`)
      .set('Authorization', OTHER_TEACHER_TOKEN)
      .send({ status: 'corrected', correctedExplanation: 'Cross-school tamper attempt' });
    expect(otherTeacherAttempt.status).toBe(404);

    // Audit log check
    const logsRes = await request(app)
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', ADMIN_TOKEN);
    expect(logsRes.status).toBe(200);
    expect(
      (logsRes.body.data as Array<{ action: string }>).some((l) => l.action === 'teacher.review.corrected')
    ).toBe(true);

    // Duplicate saved answer returns 409 Conflict instead of 500
    const save1 = await request(app)
      .post('/api/v1/saved')
      .set('Authorization', STUDENT_TOKEN)
      .send({ messageId: aMsg1, note: 'Revise before board exam' });
    expect(save1.status).toBe(201);

    const saveDup = await request(app)
      .post('/api/v1/saved')
      .set('Authorization', STUDENT_TOKEN)
      .send({ messageId: aMsg1 });
    expect(saveDup.status).toBe(409);

    // Deleting conversation removes associated attachments & saved answers cleanly
    const delConv = await request(app)
      .delete(`/api/v1/conversations/${convId}`)
      .set('Authorization', STUDENT_TOKEN);
    expect(delConv.status).toBe(200);
    expect(demoStore.attachments.has(attId)).toBe(false);
    expect(demoStore.savedAnswers).toHaveLength(0);

    // Ready check & unauthorized CORS origin -> 403
    const readyRes = await request(app).get('/ready');
    expect(readyRes.status).toBe(200);
    expect(JSON.stringify(readyRes.body)).not.toContain('AIza');

    const corsRes = await request(app)
      .get('/health')
      .set('Origin', 'https://malicious.example.com');
    expect(corsRes.status).toBe(403);
  });
});
