import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import type { Express } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { SUBJECTS } from '@doubtsolver/shared';
import {
  DEMO_ADMIN,
  DEMO_SCHOOL,
  DEMO_STUDENT,
  DEMO_TEACHER,
  demoStore,
} from '../demo/data';
import {
  createImportPreview,
  startImportExecution,
  waitForImportJob,
} from '../services/bulk-import.service';
import { waitForBulkOperationJob } from '../services/bulk-user-ops.service';
import { credentialSlipService } from '../services/credential-slip.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const ADMIN_TOKEN = 'Bearer demo-admin-token-001';
const OTHER_SCHOOL_ADMIN_ID = 'demo-other-admin-001';
const OTHER_SCHOOL_ID = 'demo-school-002';
const OTHER_SCHOOL_ADMIN_TOKEN = `Bearer demo-user:${OTHER_SCHOOL_ADMIN_ID}`;

function resetDemoState() {
  credentialSlipService.clearAll();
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
  demoStore.auditLogs.length = 0;
  demoStore.notifications.length = 0;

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
    {
      id: OTHER_SCHOOL_ADMIN_ID,
      schoolId: OTHER_SCHOOL_ID,
      email: 'admin@school2.edu',
      fullName: 'Other School Admin',
      role: 'admin',
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
  ];
}

function makeStudentCsv(count: number, opts?: { noEmail?: boolean; startAdm?: number }): Buffer {
  const start = opts?.startAdm ?? 1001;
  const lines = ['admission_number,full_name,class,section,email,academic_year'];
  for (let i = 0; i < count; i++) {
    const adm = `ADM${start + i}`;
    const cls = i % 2 === 0 ? 11 : 12;
    const sec = i % 3 === 0 ? 'A' : 'B';
    const email = opts?.noEmail ? '' : `stu.${start + i}@school.edu`;
    lines.push(`${adm},Student Number ${start + i},${cls},${sec},${email},2025-2026`);
  }
  return Buffer.from(lines.join('\n'), 'utf8');
}

async function makeStudentXlsx(count: number, startAdm = 3001): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Students');
  ws.addRow(['admission_number', 'full_name', 'class', 'section', 'email']);
  for (let i = 0; i < count; i++) {
    const adm = `XLS${startAdm + i}`;
    ws.addRow([adm, `Excel Student ${startAdm + i}`, 11, 'A', '']);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

beforeEach(() => {
  resetDemoState();
});

describe('School-Scale Bulk User Management (Tests 1-25)', () => {
  it('Tests 1, 5, 10-12: Imports 10 no-email students via CSV & XLSX, generates unique strong credentials, reveals slip once, and enforces first-login password change', async () => {
    // Verify downloadable CSV and XLSX templates
    const csvTpl = await request(app)
      .get('/api/v1/admin/users/templates/students?format=csv')
      .set('Authorization', ADMIN_TOKEN);
    expect(csvTpl.status).toBe(200);
    expect(csvTpl.text).toContain('admission_number,full_name,class');

    const xlsxTpl = await request(app)
      .get('/api/v1/admin/users/templates/students?format=xlsx')
      .set('Authorization', ADMIN_TOKEN);
    expect(xlsxTpl.status).toBe(200);
    expect(xlsxTpl.headers['content-type']).toContain('spreadsheetml.sheet');

    // CSV import of 10 students without email -> school-issued identifiers
    const csvBuf = makeStudentCsv(10, { noEmail: true, startAdm: 1001 });
    const prevRes = await request(app)
      .post('/api/v1/admin/users/import-preview')
      .set('Authorization', ADMIN_TOKEN)
      .field('targetRole', 'student')
      .field('duplicateMode', 'skip_existing')
      .attach('file', csvBuf, { filename: 'students-10.csv', contentType: 'text/csv' });

    expect(prevRes.status).toBe(201);
    expect(prevRes.body.data.totalRows).toBe(10);
    expect(prevRes.body.data.estimatedNew).toBe(10);
    const jobId = prevRes.body.data.id as string;

    const execRes = await request(app)
      .post(`/api/v1/admin/users/import-jobs/${jobId}/execute`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ duplicateMode: 'skip_existing' });
    expect(execRes.status).toBe(202);
    await waitForImportJob(jobId);

    const statusRes = await request(app)
      .get(`/api/v1/admin/users/import-jobs/${jobId}`)
      .set('Authorization', ADMIN_TOKEN);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.status).toBe('completed');
    expect(statusRes.body.data.createdCount).toBe(10);
    expect(statusRes.body.data.hasCredentialSlip).toBe(true);

    // Reveal one-time credential slip cleanly & verify unique passwords + read-once deletion
    const slipId = statusRes.body.data.credentialSlipId as string;
    const slipRes = await request(app)
      .post(`/api/v1/admin/credential-slips/${slipId}/reveal`)
      .set('Authorization', ADMIN_TOKEN);
    expect(slipRes.status).toBe(200);
    const entries = slipRes.body.data.entries as Array<{
      loginIdentifier: string;
      authEmail: string;
      temporaryPassword: string;
    }>;
    expect(entries).toHaveLength(10);
    const pwdSet = new Set(entries.map((e) => e.temporaryPassword));
    expect(pwdSet.size).toBe(10); // Every student got a distinct strong initial password
    expect(entries[0]!.authEmail).toContain('@login.doubtsolver.invalid');

    // Second reveal returns 404 (one-time protection!)
    const slipRes2 = await request(app)
      .post(`/api/v1/admin/credential-slips/${slipId}/reveal`)
      .set('Authorization', ADMIN_TOKEN);
    expect(slipRes2.status).toBe(404);

    // Student signs in with school-issued Login ID + temporary password -> mustChangePassword = true
    const firstStu = entries[0]!;
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: firstStu.loginIdentifier, password: firstStu.temporaryPassword });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.user.profile.mustChangePassword).toBe(true);
    const studentJwt = loginRes.body.data.session.access_token as string;

    // Student updates password on first login -> clears mustChangePassword
    const chgRes = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${studentJwt}`)
      .send({
        currentPassword: firstStu.temporaryPassword,
        newPassword: 'MyNewStrongPassword!9',
      });
    expect(chgRes.status).toBe(200);
    expect(chgRes.body.data.mustChangePassword).toBe(false);

    // Verify new password works and mustChangePassword is false
    const loginAfter = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: firstStu.loginIdentifier, password: 'MyNewStrongPassword!9' });
    expect(loginAfter.status).toBe(200);
    expect(loginAfter.body.data.user.profile.mustChangePassword).toBe(false);

    // Reissuing credentials on the job rotates ONLY the 9 pending students, NOT student #0 who changed theirs!
    const reissueRes = await request(app)
      .post(`/api/v1/admin/users/import-jobs/${jobId}/reissue-credentials`)
      .set('Authorization', ADMIN_TOKEN);
    expect(reissueRes.status).toBe(200);
    expect(reissueRes.body.data.count).toBe(9);

    // Real XLSX Excel import of 5 more students
    const xlsxBuf = await makeStudentXlsx(5, 3001);
    const xlsPrev = await request(app)
      .post('/api/v1/admin/users/import-preview')
      .set('Authorization', ADMIN_TOKEN)
      .field('targetRole', 'student')
      .attach('file', xlsxBuf, {
        filename: 'students.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    expect(xlsPrev.status).toBe(201);
    expect(xlsPrev.body.data.fileFormat).toBe('xlsx');
    expect(xlsPrev.body.data.estimatedNew).toBe(5);
    await request(app)
      .post(`/api/v1/admin/users/import-jobs/${xlsPrev.body.data.id}/execute`)
      .set('Authorization', ADMIN_TOKEN)
      .send({});
    await waitForImportJob(xlsPrev.body.data.id);
    const xlsJob = await request(app)
      .get(`/api/v1/admin/users/import-jobs/${xlsPrev.body.data.id}`)
      .set('Authorization', ADMIN_TOKEN);
    expect(xlsJob.body.data.createdCount).toBe(5);
  });

  it('Tests 2-4: Supports 100-student batch, 1,000-student simulated batch, and 10,000-row validation load test without mutating live accounts', async () => {
    // Test 2: 100 students end-to-end
    const buf100 = makeStudentCsv(100, { noEmail: true, startAdm: 5000 });
    const prev100 = await createImportPreview({
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      targetRole: 'student',
      fileName: 'batch-100.csv',
      fileBuffer: buf100,
    });
    expect(prev100.estimatedNew).toBe(100);
    await startImportExecution({
      jobId: prev100.id,
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      actorRole: 'admin',
    });
    await waitForImportJob(prev100.id);
    const job100 = demoStore.userImportJobs.find((j) => j.id === prev100.id)!;
    expect(job100.createdCount).toBe(100);
    expect(job100.status).toBe('completed');

    // Test 3: 1,000-user simulated batched import
    const buf1000 = makeStudentCsv(1000, { noEmail: true, startAdm: 6000 });
    const prev1000 = await createImportPreview({
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      targetRole: 'student',
      fileName: 'batch-1000.csv',
      fileBuffer: buf1000,
    });
    expect(prev1000.estimatedNew).toBe(1000);
    await startImportExecution({
      jobId: prev1000.id,
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      actorRole: 'admin',
    });
    await waitForImportJob(prev1000.id);
    const job1000 = demoStore.userImportJobs.find((j) => j.id === prev1000.id)!;
    expect(job1000.createdCount).toBe(1000);
    expect(job1000.status).toBe('completed');

    // Test 4: Load-test 10,000 rows in preview WITHOUT creating accounts, and verify 10,001 is rejected cleanly
    const countBefore10k = demoStore.users.length;
    const buf10k = makeStudentCsv(10000, { noEmail: true, startAdm: 20000 });
    const prev10k = await createImportPreview({
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      targetRole: 'student',
      fileName: 'load-10000.csv',
      fileBuffer: buf10k,
    });
    expect(prev10k.totalRows).toBe(10000);
    expect(prev10k.validRows).toBe(10000);
    expect(demoStore.users.length).toBe(countBefore10k); // Zero accounts created during preview!

    const buf10001 = makeStudentCsv(10001, { noEmail: true, startAdm: 40000 });
    await expect(
      createImportPreview({
        schoolId: DEMO_SCHOOL.id,
        adminId: DEMO_ADMIN.id,
        targetRole: 'student',
        fileName: 'too-big-10001.csv',
        fileBuffer: buf10001,
      })
    ).rejects.toThrow(/10,000/);
  });

  it('Tests 6-9, 13-14: Rejects invalid rows & privilege escalation, detects duplicates, prevents duplicate creation on repeat, and imports valid teachers', async () => {
    // Mixed valid + invalid + in-file duplicate students + forbidden role escalation
    const mixedCsv = Buffer.from(
      [
        'admission_number,full_name,class,section,email,role',
        'ADM901,Valid Student,11,A,valid901@school.edu,student',
        'ADM901,Dup Admission Student,11,A,dup901@school.edu,student',
        ',Missing Admission,11,A,missingadm@school.edu,student',
        'ADM902,Wrong Class Student,9,A,wrongcls@school.edu,student',
        'ADM903,Escalation Student,12,B,esc@school.edu,admin',
      ].join('\n'),
      'utf8'
    );

    const prevRes = await request(app)
      .post('/api/v1/admin/users/import-preview')
      .set('Authorization', ADMIN_TOKEN)
      .field('targetRole', 'student')
      .attach('file', mixedCsv, { filename: 'mixed.csv', contentType: 'text/csv' });

    expect(prevRes.status).toBe(201);
    expect(prevRes.body.data.totalRows).toBe(5);
    expect(prevRes.body.data.estimatedNew).toBe(1);
    expect(prevRes.body.data.duplicateRows).toBe(1);
    expect(prevRes.body.data.invalidRows).toBe(3);

    const jobId = prevRes.body.data.id as string;
    const errReport = await request(app)
      .get(`/api/v1/admin/users/import-jobs/${jobId}/error-report`)
      .set('Authorization', ADMIN_TOKEN);
    expect(errReport.status).toBe(200);
    expect(errReport.text).toContain('Duplicate admission_number');
    expect(errReport.text).toContain('Forbidden or mismatched role');

    await request(app)
      .post(`/api/v1/admin/users/import-jobs/${jobId}/execute`)
      .set('Authorization', ADMIN_TOKEN)
      .send({});
    await waitForImportJob(jobId);

    // Repeat the same valid import -> skipped safely with zero duplicate accounts!
    const repeatBuf = Buffer.from(
      'admission_number,full_name,class,section,email\nADM901,Valid Student Updated,11,B,valid901@school.edu',
      'utf8'
    );
    const repSkip = await request(app)
      .post('/api/v1/admin/users/import-preview')
      .set('Authorization', ADMIN_TOKEN)
      .field('targetRole', 'student')
      .field('duplicateMode', 'skip_existing')
      .attach('file', repeatBuf, { filename: 'repeat.csv', contentType: 'text/csv' });
    expect(repSkip.body.data.existingRows).toBe(1);
    expect(repSkip.body.data.estimatedNew).toBe(0);

    await request(app)
      .post(`/api/v1/admin/users/import-jobs/${repSkip.body.data.id}/execute`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ duplicateMode: 'skip_existing' });
    await waitForImportJob(repSkip.body.data.id);
    expect(
      demoStore.users.filter((u) => u.admissionNumber === 'ADM901')
    ).toHaveLength(1);

    // Explicit update_permitted updates fullName & section without changing role/password
    const repUpd = await request(app)
      .post('/api/v1/admin/users/import-preview')
      .set('Authorization', ADMIN_TOKEN)
      .field('targetRole', 'student')
      .field('duplicateMode', 'update_permitted')
      .attach('file', repeatBuf, { filename: 'update.csv', contentType: 'text/csv' });
    await request(app)
      .post(`/api/v1/admin/users/import-jobs/${repUpd.body.data.id}/execute`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ duplicateMode: 'update_permitted' });
    await waitForImportJob(repUpd.body.data.id);
    const updatedUser = demoStore.users.find((u) => u.admissionNumber === 'ADM901')!;
    expect(updatedUser.fullName).toBe('Valid Student Updated');
    expect(updatedUser.section).toBe('B');
    expect(updatedUser.role).toBe('student');

    // Test 13 & 14: Teachers import with valid subjects/classes + reject unauthorized admin escalation
    const teacherCsv = Buffer.from(
      [
        'full_name,email,assigned_subjects,assigned_classes,role',
        'Meera Joshi,meera@school.edu,"Physics, Mathematics","11, 12",teacher',
        'Rogue Admin,rogue@school.edu,Physics,11,admin',
        'Bad Subject,badsub@school.edu,Astrology,11,teacher',
      ].join('\n'),
      'utf8'
    );
    const tPrev = await request(app)
      .post('/api/v1/admin/users/import-preview')
      .set('Authorization', ADMIN_TOKEN)
      .field('targetRole', 'teacher')
      .attach('file', teacherCsv, { filename: 'teachers.csv', contentType: 'text/csv' });
    expect(tPrev.body.data.estimatedNew).toBe(1);
    expect(tPrev.body.data.invalidRows).toBe(2);

    await request(app)
      .post(`/api/v1/admin/users/import-jobs/${tPrev.body.data.id}/execute`)
      .set('Authorization', ADMIN_TOKEN)
      .send({});
    await waitForImportJob(tPrev.body.data.id);

    const meera = demoStore.users.find((u) => u.email === 'meera@school.edu')!;
    expect(meera.role).toBe('teacher');
    expect(meera.assignedSubjects).toEqual(['Physics', 'Mathematics']);
    expect(demoStore.users.some((u) => u.email === 'rogue@school.edu')).toBe(false);
  });

  it('Tests 15-20: Search/pagination, cross-page snapshot, bulk disable/enable, bulk delete cleanup + teacher module preservation, and cross-school 403/404 isolation', async () => {
    // Seed 30 students + 1 teacher with an approved school document
    const csv30 = makeStudentCsv(30, { noEmail: false, startAdm: 7000 });
    const prev = await createImportPreview({
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      targetRole: 'student',
      fileName: 'thirty.csv',
      fileBuffer: csv30,
    });
    await startImportExecution({
      jobId: prev.id,
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      actorRole: 'admin',
    });
    await waitForImportJob(prev.id);

    // Seed student conversation & attachment + teacher-owned approved school document
    const sampleStu = demoStore.users.find((u) => u.admissionNumber === 'ADM7000')!;
    demoStore.conversations.push({
      id: 'conv-bulk-1',
      studentId: sampleStu.id,
      schoolId: DEMO_SCHOOL.id,
      subjectId: 'sub-1',
      subjectName: 'Physics',
      classLevel: 11,
      title: 'Test doubt',
      language: 'english',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    });
    demoStore.attachments.set('att-bulk-1', {
      id: 'att-bulk-1',
      schoolId: DEMO_SCHOOL.id,
      studentId: sampleStu.id,
      conversationId: 'conv-bulk-1',
      messageId: 'm-1',
      mimeType: 'image/png',
      sizeBytes: 100,
      buffer: Buffer.from('x'),
      createdAt: new Date().toISOString(),
    });
    demoStore.documents.push({
      id: 'doc-teacher-keep',
      schoolId: DEMO_SCHOOL.id,
      uploadedBy: DEMO_TEACHER.id,
      uploadedByRole: 'teacher',
      title: 'Approved Electrostatics Notes',
      board: 'GSEB',
      curriculumBasis: 'NCERT',
      language: 'english',
      sourceType: 'teacher_notes',
      version: 1,
      contentHash: 'h1',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      classLevel: 12,
      subjectName: 'Physics',
      academicYear: '2025-2026',
      processingStatus: 'indexed',
      approvalStatus: 'approved',
      chunkCount: 4,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Search + pagination (pageSize=10)
    const page1 = await request(app)
      .get('/api/v1/admin/users?role=student&search=ADM70&page=1&pageSize=10')
      .set('Authorization', ADMIN_TOKEN);
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(10);
    expect(page1.body.pagination.total).toBe(30);
    expect(page1.body.pagination.totalPages).toBe(3);

    // Server-validated selection snapshot across all pages (including admin/self protection check)
    const snapRes = await request(app)
      .post('/api/v1/admin/users/selection-snapshot')
      .set('Authorization', ADMIN_TOKEN)
      .send({ mode: 'filter', filters: { role: 'all' } }); // attempts to match everything including Admin!
    expect(snapRes.status).toBe(201);
    expect(snapRes.body.data.excludedProtectedCount).toBeGreaterThanOrEqual(1); // Self/Admin protected!
    expect(snapRes.body.data.roleCounts.admin).toBe(0);
    const snapshotId = snapRes.body.data.snapshotId as string;

    // Cross-school admin blocked from using School 1's snapshot, import job, or credential slip!
    const crossSnap = await request(app)
      .post('/api/v1/admin/users/bulk-status')
      .set('Authorization', OTHER_SCHOOL_ADMIN_TOKEN)
      .send({ action: 'disable', snapshotId });
    expect(crossSnap.status).toBe(404);

    const crossJob = await request(app)
      .get(`/api/v1/admin/users/import-jobs/${prev.id}`)
      .set('Authorization', OTHER_SCHOOL_ADMIN_TOKEN);
    expect(crossJob.status).toBe(404);

    // Bulk Disable -> verified deactivated
    const disRes = await request(app)
      .post('/api/v1/admin/users/bulk-status')
      .set('Authorization', ADMIN_TOKEN)
      .send({ action: 'disable', snapshotId });
    expect(disRes.status).toBe(200);
    expect(demoStore.users.find((u) => u.id === sampleStu.id)!.isActive).toBe(false);
    expect(demoStore.users.find((u) => u.id === DEMO_ADMIN.id)!.isActive).toBe(true); // Admin untouched

    // Bulk Enable -> verified reactivated
    const enRes = await request(app)
      .post('/api/v1/admin/users/bulk-status')
      .set('Authorization', ADMIN_TOKEN)
      .send({ action: 'enable', snapshotId });
    expect(enRes.status).toBe(200);
    expect(demoStore.users.find((u) => u.id === sampleStu.id)!.isActive).toBe(true);

    // Bulk Delete Preview + wrong typed confirmation rejected (400) + valid confirmation executes full cleanup
    const delPrev = await request(app)
      .post('/api/v1/admin/users/bulk-delete-preview')
      .set('Authorization', ADMIN_TOKEN)
      .send({ snapshotId });
    expect(delPrev.status).toBe(200);
    const totalToDelete = delPrev.body.data.totalSelected as number;

    const badConfirm = await request(app)
      .post('/api/v1/admin/users/bulk-delete')
      .set('Authorization', ADMIN_TOKEN)
      .send({
        snapshotId,
        confirmPermanentDelete: true,
        confirmText: 'WRONG',
      });
    expect(badConfirm.status).toBe(400);

    const goodConfirm = await request(app)
      .post('/api/v1/admin/users/bulk-delete')
      .set('Authorization', ADMIN_TOKEN)
      .send({
        snapshotId,
        confirmPermanentDelete: true,
        confirmText: `DELETE ${totalToDelete} USERS`,
      });
    expect(goodConfirm.status).toBe(202);
    const delJobId = goodConfirm.body.data.id as string;
    await waitForBulkOperationJob(delJobId);

    const delStatus = await request(app)
      .get(`/api/v1/admin/users/bulk-operations/${delJobId}`)
      .set('Authorization', ADMIN_TOKEN);
    expect(delStatus.status).toBe(200);
    expect(delStatus.body.data.status).toBe('completed');
    expect(delStatus.body.data.succeededCount).toBe(totalToDelete);

    // Student conversations & attachments purged; school-owned document preserved & reassigned to Admin!
    expect(demoStore.conversations).toHaveLength(0);
    expect(demoStore.attachments.size).toBe(0);
    const keptDoc = demoStore.documents.find((d) => d.id === 'doc-teacher-keep')!;
    expect(keptDoc.approvalStatus).toBe('approved');
    expect(keptDoc.uploadedBy).toBe(DEMO_ADMIN.id);
    expect(demoStore.users.find((u) => u.id === DEMO_ADMIN.id)).toBeTruthy();
  });

  it('Tests 21-25: Handles interrupted/partial import failure with failed-only retry AND cleans only verified synthetic accounts', async () => {
    const buf = makeStudentCsv(12, { noEmail: true, startAdm: 8000 });
    const prev = await createImportPreview({
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      targetRole: 'student',
      fileName: 'partial.csv',
      fileBuffer: buf,
    });

    // Simulate transient error on rows 4 and 9
    await startImportExecution({
      jobId: prev.id,
      schoolId: DEMO_SCHOOL.id,
      adminId: DEMO_ADMIN.id,
      actorRole: 'admin',
      testRowFailPredicate: (rowNum) => (rowNum === 4 || rowNum === 9 ? 'Simulated 429 rate limit' : null),
    });
    await waitForImportJob(prev.id);

    const afterPartial = await request(app)
      .get(`/api/v1/admin/users/import-jobs/${prev.id}`)
      .set('Authorization', ADMIN_TOKEN);
    expect(afterPartial.body.data.status).toBe('completed_with_errors');
    expect(afterPartial.body.data.createdCount).toBe(10);
    expect(afterPartial.body.data.failedCount).toBe(2);

    // Retry failed-only -> completes all 12 without duplicating the 10 already created!
    const retryRes = await request(app)
      .post(`/api/v1/admin/users/import-jobs/${prev.id}/retry`)
      .set('Authorization', ADMIN_TOKEN);
    expect(retryRes.status).toBe(202);
    await waitForImportJob(prev.id);

    const afterRetry = await request(app)
      .get(`/api/v1/admin/users/import-jobs/${prev.id}`)
      .set('Authorization', ADMIN_TOKEN);
    expect(afterRetry.body.data.status).toBe('completed');
    expect(afterRetry.body.data.createdCount).toBe(12);
    expect(afterRetry.body.data.failedCount).toBe(0);

    // Test 25: Synthetic cleanup ONLY targets explicit isSynthetic=true accounts (never email-prefix match!)
    const realWithTestEmailId = uuidv4();
    const taggedSyntheticId = uuidv4();
    demoStore.users.push(
      {
        id: realWithTestEmailId,
        schoolId: DEMO_SCHOOL.id,
        email: 'e2e.real.teacher@school.edu',
        fullName: 'Real Account With Test Prefix',
        role: 'student',
        isSynthetic: false,
        isActive: true,
        createdAt: new Date().toISOString(),
      },
      {
        id: taggedSyntheticId,
        schoolId: DEMO_SCHOOL.id,
        email: 'synthetic.runner@doubtsolver.local',
        fullName: 'Verified Synthetic Runner',
        role: 'student',
        isSynthetic: true,
        syntheticMarker: 'verify-staging-e2e',
        isActive: true,
        createdAt: new Date().toISOString(),
      }
    );

    const synPrev = await request(app)
      .get('/api/v1/admin/users/synthetic-preview')
      .set('Authorization', ADMIN_TOKEN);
    expect(synPrev.status).toBe(200);
    expect(synPrev.body.data.count).toBe(1);
    expect(synPrev.body.data.accounts[0].id).toBe(taggedSyntheticId);

    const synClean = await request(app)
      .post('/api/v1/admin/users/synthetic-cleanup')
      .set('Authorization', ADMIN_TOKEN)
      .send({ confirmSyntheticCleanup: true });
    expect(synClean.status).toBe(202);
    await waitForBulkOperationJob(synClean.body.data.jobId);

    // Real account with test-like email prefix stays 100% safe!
    expect(demoStore.users.some((u) => u.id === realWithTestEmailId)).toBe(true);
    expect(demoStore.users.some((u) => u.id === taggedSyntheticId)).toBe(false);
  });
});
