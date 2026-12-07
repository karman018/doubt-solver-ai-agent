import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { getDefaultAcademicYear } from '@doubtsolver/shared';
import {
  DEMO_ADMIN,
  DEMO_PLATFORM_OWNER,
  DEMO_SCHOOL,
  DEMO_STUDENT,
  DEMO_TEACHER,
  DEFAULT_PLATFORM_AI_SETTINGS,
  demoStore,
} from '../demo/data';
import { credentialSlipService } from '../services/credential-slip.service';
import { resetPilotTelemetryForTests } from '../services/pilot-telemetry.service';
import {
  getPlatformAiSettings,
  invalidatePlatformAiCache,
} from '../services/platform-config.service';
import { buildSystemPrompt } from '../services/ai/prompt.builder';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const OWNER_TOKEN = 'Bearer demo-owner-token-001';
const ADMIN_A_TOKEN = 'Bearer demo-admin-token-001';
const TEACHER_A_TOKEN = 'Bearer demo-teacher-token-001';
const STUDENT_A1_TOKEN = 'Bearer demo-student-token-001';

// Synthetic multi-school matrix IDs
const SCHOOL_B_ID = 'demo-school-b-002';
const ADMIN_B_ID = 'synth-admin-b-001';
const REVIEWER_A_ID = 'synth-reviewer-a-001';
const TEACHER_A_CHEM_ID = 'synth-teacher-a-chem';
const STUDENT_A2_ID = 'synth-student-a2';
const STUDENT_B1_ID = 'synth-student-b1';
const STUDENT_B2_ID = 'synth-student-b2';

function tokenFor(userId: string) {
  return `Bearer demo-user:${userId}`;
}

function resetSaasMatrixState() {
  credentialSlipService.clearAll();
  resetPilotTelemetryForTests();
  invalidatePlatformAiCache();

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
  demoStore.providerErrorEvents.length = 0;
  demoStore.platformAiConfigVersions.length = 0;
  demoStore.schoolMemberships.length = 0;

  demoStore.platformOwnerIds = new Set([DEMO_PLATFORM_OWNER.id]);
  demoStore.platformAiSettings = {
    ...DEFAULT_PLATFORM_AI_SETTINGS,
    featureFlags: { ...DEFAULT_PLATFORM_AI_SETTINGS.featureFlags },
  };

  demoStore.schools = [
    {
      id: DEMO_SCHOOL.id,
      name: 'Gyanmanjari Vidyapith (Demo)',
      board: 'GSEB',
      medium: 'English',
      schoolCode: 'GMV-001',
      academicYear: getDefaultAcademicYear(),
      strictGroundedMode: false,
      allowedClasses: [11, 12],
      activeSubjects: ['Physics', 'Chemistry', 'Mathematics', 'Biology'],
      dailyQuotaTokens: 500_000,
      status: 'active',
      aiPaused: false,
      planTier: 'pilot_v1',
      licensedStudentLimit: 50,
      maxDailyQuotaTokens: 500_000,
      maxStudentDailyQuestions: 60,
      maxStudentDailyImages: 25,
      featureFlags: {},
      subscriptionMeta: {},
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: SCHOOL_B_ID,
      name: 'Sardar Patel Science School',
      board: 'GSEB',
      medium: 'English',
      schoolCode: 'SPSS-002',
      academicYear: getDefaultAcademicYear(),
      strictGroundedMode: false,
      allowedClasses: [11, 12],
      activeSubjects: ['Physics', 'Chemistry', 'Mathematics', 'Biology'],
      dailyQuotaTokens: 400_000,
      status: 'active',
      aiPaused: false,
      planTier: 'standard',
      licensedStudentLimit: 100,
      maxDailyQuotaTokens: 500_000,
      maxStudentDailyQuestions: 60,
      maxStudentDailyImages: 25,
      featureFlags: {},
      subscriptionMeta: {},
      createdAt: DEMO_SCHOOL.createdAt,
    },
  ];
  demoStore.schoolSettings = demoStore.schools[0];

  demoStore.users = [
    {
      id: DEMO_PLATFORM_OWNER.id,
      schoolId: DEMO_SCHOOL.id,
      email: DEMO_PLATFORM_OWNER.email,
      fullName: DEMO_PLATFORM_OWNER.fullName,
      role: 'platform_owner',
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
      id: ADMIN_B_ID,
      schoolId: SCHOOL_B_ID,
      email: 'admin.schoolb@synthetic.edu',
      fullName: 'School B Admin',
      role: 'school_admin',
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: REVIEWER_A_ID,
      schoolId: DEMO_SCHOOL.id,
      email: 'reviewer.physics@synthetic.edu',
      fullName: 'Physics HOD Reviewer',
      role: 'teacher',
      isAcademicReviewer: true,
      permissions: ['academic_reviewer'],
      assignedSubjects: ['Physics'],
      assignedClasses: [11, 12],
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: DEMO_TEACHER.id,
      schoolId: DEMO_SCHOOL.id,
      email: DEMO_TEACHER.email,
      fullName: DEMO_TEACHER.fullName,
      role: 'teacher',
      isAcademicReviewer: false,
      assignedSubjects: ['Physics', 'Mathematics'],
      assignedClasses: [11, 12],
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: TEACHER_A_CHEM_ID,
      schoolId: DEMO_SCHOOL.id,
      email: 'teacher.chem@synthetic.edu',
      fullName: 'Chemistry Teacher',
      role: 'teacher',
      isAcademicReviewer: false,
      assignedSubjects: ['Chemistry'],
      assignedClasses: [12],
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: DEMO_STUDENT.id,
      schoolId: DEMO_SCHOOL.id,
      email: DEMO_STUDENT.email,
      fullName: DEMO_STUDENT.fullName,
      role: 'student',
      classLevel: 11,
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: STUDENT_A2_ID,
      schoolId: DEMO_SCHOOL.id,
      email: 'student.a2@synthetic.edu',
      fullName: 'Student A2',
      role: 'student',
      classLevel: 12,
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: STUDENT_B1_ID,
      schoolId: SCHOOL_B_ID,
      email: 'student.b1@synthetic.edu',
      fullName: 'Student B1',
      role: 'student',
      classLevel: 11,
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
    {
      id: STUDENT_B2_ID,
      schoolId: SCHOOL_B_ID,
      email: 'student.b2@synthetic.edu',
      fullName: 'Student B2',
      role: 'student',
      classLevel: 12,
      isActive: true,
      createdAt: DEMO_SCHOOL.createdAt,
    },
  ];
}

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
  resetSaasMatrixState();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetSaasMatrixState();
});

describe('SaaS Platform Owner Governance & Multi-School Role Matrix', () => {
  it('allows Platform Owner overview, multi-school registration with 1-time admin slip, and never exposes API keys', async () => {
    const ovRes = await request(app)
      .get('/api/v1/owner/overview')
      .set('Authorization', OWNER_TOKEN);
    expect(ovRes.status).toBe(200);
    expect(ovRes.body.data.summary.totalSchools).toBe(2);
    expect(ovRes.body.data.summary.costNote).toContain('billing & invoicing are disabled');
    // Must only return boolean key status, never actual key strings
    expect(typeof ovRes.body.data.providerKeyStatus.geminiConfigured).toBe('boolean');
    expect(JSON.stringify(ovRes.body.data)).not.toContain('AIza');

    const regRes = await request(app)
      .post('/api/v1/owner/schools')
      .set('Authorization', OWNER_TOKEN)
      .send({
        name: 'Bhavnagar Model High School',
        schoolCode: 'BMHS-03',
        board: 'GSEB',
        medium: 'Gujarati',
        planTier: 'pilot_v1',
        licensedStudentLimit: 30,
        maxDailyQuotaTokens: 250000,
        initialAdminEmail: 'principal.bmhs@synthetic.edu',
        initialAdminName: 'Principal Desai',
      });
    expect(regRes.status).toBe(201);
    expect(regRes.body.data.school.name).toBe('Bhavnagar Model High School');
    expect(regRes.body.data.initialAdminSlip?.slipId).toBeTruthy();

    const slipRes = await request(app)
      .post(`/api/v1/owner/credential-slips/${regRes.body.data.initialAdminSlip.slipId}/reveal`)
      .set('Authorization', OWNER_TOKEN);
    expect(slipRes.status).toBe(200);
    expect(slipRes.body.data.entries[0].temporaryPassword.length).toBeGreaterThanOrEqual(8);

    // One-time reveal is consumed
    const slipReplay = await request(app)
      .post(`/api/v1/owner/credential-slips/${regRes.body.data.initialAdminSlip.slipId}/reveal`)
      .set('Authorization', OWNER_TOKEN);
    expect(slipReplay.status).toBe(404);
  });

  it('enforces Platform Owner AI Control Center cost-confirmation, versioning, rollback, kill switch & live runtime prompt', async () => {
    // Switching to high-cost gemini-2.5-pro without confirmation requires 409 confirmation
    const unconfirmed = await request(app)
      .patch('/api/v1/owner/ai-config')
      .set('Authorization', OWNER_TOKEN)
      .send({ activeModel: 'gemini-2.5-pro' });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.requiresCostConfirmation).toBe(true);

    // Confirmed high-cost update creates version snapshot & wires into buildSystemPrompt
    const confirmed = await request(app)
      .patch('/api/v1/owner/ai-config')
      .set('Authorization', OWNER_TOKEN)
      .send({
        activeModel: 'gemini-2.5-pro',
        fallbackEnabled: true,
        fallbackModel: 'gemini-2.5-flash-lite',
        temperature: 0.4,
        maxOutputTokens: 2200,
        maxInputLengthChars: 500,
        groundingPolicy: 'always_strict',
        defaultVisualMode: 'source_only',
        globalSystemInstructions: 'OWNER_SAFETY_DIRECTIVE: Always ask students to verify units.',
        confirmCostIncrease: true,
        changeReason: 'Testing deep reasoning pro model with strict grounding',
      });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.settings.activeModel).toBe('gemini-2.5-pro');
    expect(confirmed.body.data.versionNumber).toBe(1);

    const latestPlatformAi = await getPlatformAiSettings();
    const promptText = buildSystemPrompt({
      subjectName: 'Physics',
      classLevel: 11,
      language: 'english',
      explanationMode: 'simple',
      globalSystemInstructions: latestPlatformAi.globalSystemInstructions,
      groundingStatus: 'approved_school_sources',
    });
    expect(promptText).toContain('OWNER_SAFETY_DIRECTIVE: Always ask students to verify units.');
    expect(promptText).toContain('Platform Teaching & Safety Rules');

    // Enforce global maxInputLengthChars in live doubt flow
    const convRes = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', STUDENT_A1_TOKEN)
      .send({ subjectId: 'demo-physics-11', title: 'Test' });
    expect(convRes.status).toBe(201);
    const convId = convRes.body.data.id;

    const tooLong = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_A1_TOKEN)
      .send({ content: 'A'.repeat(550) });
    expect(tooLong.status).toBe(400);

    // Activate Global Kill Switch -> blocks student AI with 503 AI_PAUSED_BY_PLATFORM
    const killRes = await request(app)
      .patch('/api/v1/owner/ai-config')
      .set('Authorization', OWNER_TOKEN)
      .send({ aiKillSwitchEnabled: true, changeReason: 'Emergency stop drill' });
    expect(killRes.status).toBe(200);

    const blockedMsg = await request(app)
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', STUDENT_A1_TOKEN)
      .send({ content: 'What is Newton second law?' });
    expect(blockedMsg.status).toBe(503);
    expect(blockedMsg.body.code).toBe('AI_PAUSED_BY_PLATFORM');

    // Rollback to v1 (kill switch false, pro model)
    const rollbackRes = await request(app)
      .post('/api/v1/owner/ai-config/rollback/1')
      .set('Authorization', OWNER_TOKEN)
      .send({ reason: 'Restore v1 after kill switch drill' });
    expect(rollbackRes.status).toBe(200);
    expect(rollbackRes.body.data.settings.aiKillSwitchEnabled).toBe(false);
    expect(rollbackRes.body.data.settings.activeModel).toBe('gemini-2.5-pro');
  });

  it('suspends & reactivates school, pauses school AI, and protects last active school admin', async () => {
    // Suspend School B
    const suspRes = await request(app)
      .patch(`/api/v1/owner/schools/${SCHOOL_B_ID}`)
      .set('Authorization', OWNER_TOKEN)
      .send({ status: 'suspended', suspendedReason: 'Pilot term paused' });
    expect(suspRes.status).toBe(200);

    // School B Admin and Student get 403 SCHOOL_SUSPENDED
    const adminBSusp = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', tokenFor(ADMIN_B_ID));
    expect(adminBSusp.status).toBe(403);
    expect(adminBSusp.body.code).toBe('SCHOOL_SUSPENDED');

    const studentBSusp = await request(app)
      .get('/api/v1/conversations')
      .set('Authorization', tokenFor(STUDENT_B1_ID));
    expect(studentBSusp.status).toBe(403);

    // School A Admin & Platform Owner remain unaffected
    const adminAOk = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', ADMIN_A_TOKEN);
    expect(adminAOk.status).toBe(200);

    // Reactivate School B and test AI Pause only
    await request(app)
      .patch(`/api/v1/owner/schools/${SCHOOL_B_ID}`)
      .set('Authorization', OWNER_TOKEN)
      .send({ status: 'active', aiPaused: true });

    // School B Admin CAN load dashboard when aiPaused is true
    const adminBAiPaused = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', tokenFor(ADMIN_B_ID));
    expect(adminBAiPaused.status).toBe(200);

    // Last active school admin cannot be revoked by Owner
    const revokeLast = await request(app)
      .delete(`/api/v1/owner/schools/${SCHOOL_B_ID}/admins/${ADMIN_B_ID}`)
      .set('Authorization', OWNER_TOKEN);
    expect(revokeLast.status).toBe(409);

    // Assign a second admin, then revoking the first succeeds
    const addSecond = await request(app)
      .post(`/api/v1/owner/schools/${SCHOOL_B_ID}/admins`)
      .set('Authorization', OWNER_TOKEN)
      .send({ email: 'second.admin.b@synthetic.edu', fullName: 'Second Admin B' });
    expect(addSecond.status).toBe(201);

    const revokeFirst = await request(app)
      .delete(`/api/v1/owner/schools/${SCHOOL_B_ID}/admins/${ADMIN_B_ID}`)
      .set('Authorization', OWNER_TOKEN);
    expect(revokeFirst.status).toBe(200);
  });

  it('enforces School Admin quota ceilings, grounding policy lock, non-owner boundary, and Material Coverage honesty', async () => {
    // School A Admin forbidden on /owner/*
    const ownerProbe = await request(app)
      .get('/api/v1/owner/schools')
      .set('Authorization', ADMIN_A_TOKEN);
    expect(ownerProbe.status).toBe(403);

    // School A Admin cannot exceed owner maxDailyQuotaTokens (500,000)
    const exceedQuota = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', ADMIN_A_TOKEN)
      .send({ dailyQuotaTokens: 900_000 });
    expect(exceedQuota.status).toBe(403);

    // Lock groundingPolicy at platform level -> School Admin cannot toggle strictGroundedMode
    await request(app)
      .patch('/api/v1/owner/ai-config')
      .set('Authorization', OWNER_TOKEN)
      .send({ groundingPolicy: 'always_strict' });

    const toggleStrict = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', ADMIN_A_TOKEN)
      .send({ strictGroundedMode: false });
    expect(toggleStrict.status).toBe(403);

    // School Admin cannot manage School B student
    const crossSchoolDel = await request(app)
      .get(`/api/v1/admin/users/${STUDENT_B1_ID}/delete-preview`)
      .set('Authorization', ADMIN_A_TOKEN);
    expect(crossSchoolDel.status).toBe(404);

    // Material Coverage endpoint returns honest "No Uploaded Material Yet" label
    const covRes = await request(app)
      .get('/api/v1/documents/coverage')
      .set('Authorization', ADMIN_A_TOKEN);
    expect(covRes.status).toBe(200);
    expect(covRes.body.data.totals.chaptersWithMissingMaterial).toBeGreaterThan(0);
    expect(covRes.body.data.chapters.some((c: { statusLabel: string }) => c.statusLabel === 'No Uploaded Material Yet')).toBe(true);
    expect(JSON.stringify(covRes.body.data)).not.toContain('Out of Syllabus');
  });

  it('enforces Academic Reviewer permission vs Standard Teacher, subject scoping, and student cross-school privacy', async () => {
    // Seed a pending school_material uploaded by DEMO_TEACHER (Physics)
    const nowIso = new Date().toISOString();
    const docId = uuidv4();
    demoStore.documents.push({
      id: docId,
      schoolId: DEMO_SCHOOL.id,
      board: 'GSEB',
      curriculumBasis: 'NCERT_GSEB',
      title: 'Laws of Motion Summary',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Laws of Motion',
      language: 'english',
      academicYear: getDefaultAcademicYear(),
      sourceType: 'school_material',
      contentHash: 'hash-school-material-1',
      mimeType: 'text/plain',
      sizeBytes: 256,
      processingStatus: 'indexed',
      approvalStatus: 'pending',
      uploadedBy: DEMO_TEACHER.id,
      version: 1,
      indexingVersion: 1,
      chunkCount: 2,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    // Self-upload approval by uploader fails
    const selfApprove = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', TEACHER_A_TOKEN)
      .send({ approvalStatus: 'approved' });
    expect(selfApprove.status).toBe(403);

    // Standard non-reviewer peer (Chemistry teacher) cannot approve
    const nonReviewerApprove = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', tokenFor(TEACHER_A_CHEM_ID))
      .send({ approvalStatus: 'approved' });
    expect(nonReviewerApprove.status).toBe(403);

    // Designated Academic Reviewer in Physics approves peer material cleanly!
    const reviewerApprove = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', tokenFor(REVIEWER_A_ID))
      .send({ approvalStatus: 'approved', reviewerNotes: 'Verified against GSEB syllabus.' });
    expect(reviewerApprove.status).toBe(200);
    expect(reviewerApprove.body.data.approvalStatus).toBe('approved');

    // Designated Academic Reviewer CANNOT approve official NCERT document (Admin-only)
    const officialId = uuidv4();
    demoStore.documents.push({
      id: officialId,
      schoolId: DEMO_SCHOOL.id,
      board: 'GSEB',
      curriculumBasis: 'NCERT_GSEB',
      title: 'NCERT Physics Part 1',
      classLevel: 11,
      subjectName: 'Physics',
      language: 'english',
      academicYear: getDefaultAcademicYear(),
      sourceType: 'ncert_textbook',
      contentHash: 'hash-ncert-1',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      processingStatus: 'indexed',
      approvalStatus: 'pending',
      uploadedBy: DEMO_TEACHER.id,
      version: 1,
      indexingVersion: 1,
      chunkCount: 5,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const reviewerOfficial = await request(app)
      .patch(`/api/v1/documents/${officialId}/approval`)
      .set('Authorization', tokenFor(REVIEWER_A_ID))
      .send({ approvalStatus: 'approved' });
    expect(reviewerOfficial.status).toBe(403);

    // Subject scope check: Chemistry teacher cannot upload Physics document
    const wrongSubjUpload = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', tokenFor(TEACHER_A_CHEM_ID))
      .field('title', 'Unauthorized Physics Upload')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from('Newton laws notes text content here.'), {
        filename: 'notes.txt',
        contentType: 'text/plain',
      });
    expect(wrongSubjUpload.status).toBe(403);

    // Student cross-school isolation: Student A1 cannot view Student B1 conversation
    const convB = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', tokenFor(STUDENT_B1_ID))
      .send({ subjectId: 'demo-physics-11', title: 'Private B1 Doubt' });
    // Note: in Demo mode subjects use findDemoSubject or demoStore.subjects; ensure School B convo exists directly
    const privateBId = uuidv4();
    demoStore.conversations.push({
      id: privateBId,
      studentId: STUDENT_B1_ID,
      schoolId: SCHOOL_B_ID,
      subjectId: 'subj-b',
      subjectName: 'Physics',
      classLevel: 11,
      title: 'School B Student Private Chat',
      language: 'english',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    });
    const crossRead = await request(app)
      .get(`/api/v1/conversations/${privateBId}`)
      .set('Authorization', STUDENT_A1_TOKEN);
    expect([403, 404]).toContain(crossRead.status);
    expect(convB.status).toBeLessThan(500);
  });

  it('PASS 3 Adversarial Security Review: blocks role escalation, spoofed owner/school_admin deletion, and unauthorized school switching', async () => {
    // 1. Forged role escalation via /admin/users or /permissions fails
    const createOwnerAttempt = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', ADMIN_A_TOKEN)
      .send({
        email: 'evil.owner@synthetic.edu',
        fullName: 'Evil Escalator',
        role: 'platform_owner',
      });
    expect(createOwnerAttempt.status).toBe(400);

    // 2. Removing owner from platformOwnerIds immediately rejects demo-owner-token-001
    demoStore.platformOwnerIds.delete(DEMO_PLATFORM_OWNER.id);
    const spoofedOwner = await request(app)
      .get('/api/v1/owner/overview')
      .set('Authorization', OWNER_TOKEN);
    expect(spoofedOwner.status).toBe(403);
    demoStore.platformOwnerIds.add(DEMO_PLATFORM_OWNER.id);

    // 3. School Admin cannot disable or delete Platform Owner
    const disableOwner = await request(app)
      .patch(`/api/v1/admin/users/${DEMO_PLATFORM_OWNER.id}/status`)
      .set('Authorization', ADMIN_A_TOKEN)
      .send({ isActive: false });
    expect([403, 404]).toContain(disableOwner.status);

    // 4. Unauthorized /auth/switch-school to School B rejected for School A Admin
    const switchAttempt = await request(app)
      .post('/api/v1/auth/switch-school')
      .set('Authorization', ADMIN_A_TOKEN)
      .send({ schoolId: SCHOOL_B_ID });
    expect(switchAttempt.status).toBe(403);

    // 5. Teacher cannot assign Academic Reviewer permission to self
    const selfReviewer = await request(app)
      .patch(`/api/v1/admin/users/${DEMO_TEACHER.id}/permissions`)
      .set('Authorization', TEACHER_A_TOKEN)
      .send({ isAcademicReviewer: true });
    expect(selfReviewer.status).toBe(403);
  });

  it('Version 10 Phases 1-8 Regression: owner admin list/replace, membership preservation, teacher-only upload, doc delete guards, default-deny scope, operation history & academic year coverage', async () => {
    // TEST 1 & 2: Owner sees exact assigned school admins + credential slip role is 'school_admin' + replace preserves primary account
    const schoolsRes = await request(app)
      .get('/api/v1/owner/schools')
      .set('Authorization', OWNER_TOKEN);
    expect(schoolsRes.status).toBe(200);
    const schoolB = schoolsRes.body.data.find((s: { id: string }) => s.id === SCHOOL_B_ID);
    expect(schoolB.admins.some((a: { fullName: string }) => a.fullName === 'School B Admin')).toBe(true);

    const adminsRes = await request(app)
      .get(`/api/v1/owner/schools/${SCHOOL_B_ID}/admins`)
      .set('Authorization', OWNER_TOKEN);
    expect(adminsRes.status).toBe(200);
    expect(adminsRes.body.data[0].fullName).toBe('School B Admin');

    // Cross-school reassignment of existing Student B1 into School A admin rejected with 409
    const reassignStudent = await request(app)
      .post(`/api/v1/owner/schools/${DEMO_SCHOOL.id}/admins`)
      .set('Authorization', OWNER_TOKEN)
      .send({ email: 'student.b1@synthetic.edu', fullName: 'Student B1' });
    expect(reassignStudent.status).toBe(409);

    // Assigning School B teacher/staff as multi-school admin preserves their primary schoolId
    const multiSchoolAssign = await request(app)
      .post(`/api/v1/owner/schools/${DEMO_SCHOOL.id}/admins`)
      .set('Authorization', OWNER_TOKEN)
      .send({ email: 'admin.schoolb@synthetic.edu', fullName: 'School B Admin' });
    expect(multiSchoolAssign.status).toBe(201);
    const schoolBAdminRecord = demoStore.users.find((u) => u.id === ADMIN_B_ID);
    expect(schoolBAdminRecord?.schoolId).toBe(SCHOOL_B_ID);

    // Replace School B admin safely -> assigns new admin with school_admin credential slip role & revokes old without deleting account
    const replaceRes = await request(app)
      .post(`/api/v1/owner/schools/${SCHOOL_B_ID}/admins/replace`)
      .set('Authorization', OWNER_TOKEN)
      .send({
        previousUserId: ADMIN_B_ID,
        replacementEmail: 'principal.new.b@synthetic.edu',
        replacementFullName: 'Principal New B',
      });
    expect(replaceRes.status).toBe(201);
    expect(replaceRes.body.data.slipId).toBeTruthy();
    const adminSlipRes = await request(app)
      .post(`/api/v1/owner/credential-slips/${replaceRes.body.data.slipId}/reveal`)
      .set('Authorization', OWNER_TOKEN);
    expect(adminSlipRes.status).toBe(200);
    expect(adminSlipRes.body.data.entries[0].role).toBe('school_admin');
    expect(demoStore.users.find((u) => u.id === ADMIN_B_ID)?.isActive).toBe(true);

    // TEST 3 & 4: School Admin cannot call teacher-only POST /api/v1/documents -> 403; Teacher uploads -> School Admin approves
    const adminUpload = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', ADMIN_A_TOKEN)
      .field('title', 'Blocked Admin Upload')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('sourceType', 'ncert_textbook')
      .attach('file', Buffer.from('Optics and Prism refraction law.'), {
        filename: 'prism.txt',
        contentType: 'text/plain',
      });
    expect(adminUpload.status).toBe(403);

    const teacherDraft = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_A_TOKEN)
      .field('title', 'Teacher Optics Draft')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('chapterName', 'Motion in a Plane')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from('Projectile motion equation y = x tan(theta) - g x^2 / (2 u^2 cos^2 theta).'), {
        filename: 'optics.txt',
        contentType: 'text/plain',
      });
    expect(teacherDraft.status).toBe(201);
    const draftId = teacherDraft.body.data.id as string;

    // TEST 5: Teacher CANNOT delete another teacher's doc or approved institutional material
    const peerDeleteAttempt = await request(app)
      .delete(`/api/v1/documents/${draftId}`)
      .set('Authorization', tokenFor(REVIEWER_A_ID));
    expect(peerDeleteAttempt.status).toBe(403);

    // Admin approves draft -> now even uploader teacher CANNOT hard-delete or reprocess approved institutional material
    const adminApprove = await request(app)
      .patch(`/api/v1/documents/${draftId}/approval`)
      .set('Authorization', ADMIN_A_TOKEN)
      .send({ approvalStatus: 'approved' });
    expect(adminApprove.status).toBe(200);

    const approvedDeleteByTeacher = await request(app)
      .delete(`/api/v1/documents/${draftId}`)
      .set('Authorization', TEACHER_A_TOKEN);
    expect(approvedDeleteByTeacher.status).toBe(403);

    const approvedReprocessByTeacher = await request(app)
      .post(`/api/v1/documents/${draftId}/reprocess`)
      .set('Authorization', TEACHER_A_TOKEN);
    expect(approvedReprocessByTeacher.status).toBe(403);

    // Pending draft uploaded by self CAN be deleted when unreferenced
    const selfDraft = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_A_TOKEN)
      .field('title', 'Disposable Self Draft')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from('Draft text to delete safely.'), {
        filename: 'draft.txt',
        contentType: 'text/plain',
      });
    expect(selfDraft.status).toBe(201);
    const delSelfDraft = await request(app)
      .delete(`/api/v1/documents/${selfDraft.body.data.id}`)
      .set('Authorization', TEACHER_A_TOKEN);
    expect(delSelfDraft.status).toBe(200);

    // TEST 6: Brand-new unassigned teacher has default-deny access (403 on upload) until Admin assigns scope
    const unassignedTeacherId = 'synth-unassigned-teacher';
    demoStore.users.push({
      id: unassignedTeacherId,
      schoolId: DEMO_SCHOOL.id,
      email: 'unassigned.teacher@synthetic.edu',
      fullName: 'New Unassigned Teacher',
      role: 'teacher',
      assignedSubjects: [],
      assignedClasses: [],
      permissions: [],
      isAcademicReviewer: false,
      isActive: true,
      createdAt: new Date().toISOString(),
    });
    const unassignedUpload = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', tokenFor(unassignedTeacherId))
      .field('title', 'Unassigned Scope Attempt')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from('Should be denied by default.'), {
        filename: 'denied.txt',
        contentType: 'text/plain',
      });
    expect(unassignedUpload.status).toBe(403);

    // Admin grants explicit allSubjectsAuthorized -> now upload succeeds
    const grantAll = await request(app)
      .patch(`/api/v1/admin/users/${unassignedTeacherId}/permissions`)
      .set('Authorization', ADMIN_A_TOKEN)
      .send({ allSubjectsAuthorized: true, assignedClasses: [11, 12] });
    expect(grantAll.status).toBe(200);

    const authorizedUpload = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', tokenFor(unassignedTeacherId))
      .field('title', 'Authorized After Scope Grant')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('sourceType', 'teacher_notes')
      .attach('file', Buffer.from('Now permitted cleanly.'), {
        filename: 'ok.txt',
        contentType: 'text/plain',
      });
    expect(authorizedUpload.status).toBe(201);

    // TEST 8 & 9: Operation History endpoint filters, paginates, and exposes zero passwords
    const histRes = await request(app)
      .get('/api/v1/admin/operation-history?category=audit&page=1&pageSize=10')
      .set('Authorization', ADMIN_A_TOKEN);
    expect(histRes.status).toBe(200);
    expect(histRes.body.data.length).toBeGreaterThan(0);
    expect(histRes.body.pagination.page).toBe(1);
    expect(JSON.stringify(histRes.body.data)).not.toContain('temporaryPassword');

    // TEST 15: Updating active academic year updates coverage target without overwriting historical docs
    const updYear = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', ADMIN_A_TOKEN)
      .send({ academicYear: '2027-2028' });
    expect(updYear.status).toBe(200);

    const covCurrentYear = await request(app)
      .get('/api/v1/documents/coverage')
      .set('Authorization', ADMIN_A_TOKEN);
    expect(covCurrentYear.status).toBe(200);
    expect(covCurrentYear.body.data.academicYear).toBe('2027-2028');
    expect(covCurrentYear.body.data.chapterMetadataSource).toContain('NCERT/GSEB');
    // Historical approved doc still exists under its original academicYear
    const histDoc = demoStore.documents.find((d) => d.id === draftId);
    expect(histDoc?.academicYear).not.toBe('2027-2028');
  });
});
