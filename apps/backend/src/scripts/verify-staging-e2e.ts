/**
 * Real Supabase Staging Security & End-to-End Verification Script.
 *
 * Executes live checks against Supabase PostgreSQL, RLS, Data API, Storage,
 * Express REST/SSE APIs, pgvector RPC, and Gemini (when enabled):
 * - Direct Supabase Data API tests using real signed-in Student, Teacher, Admin,
 *   and cross-school JWTs (NOT only Express API routes)
 * - Private storage `doubt-attachments` verification + Express image upload/403 check
 * - Non-self-approval DB trigger & RLS checks
 * - Live pgvector retrieval, Gemini SSE + `token_usage` + `totalMessages` verification
 *
 * Ephemeral test accounts & fixtures are isolated and deleted in `finally {}`
 * so existing staging school data remains untouched.
 *
 * Run from apps/backend:
 *   npm run verify:staging
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createSupabasePublicClient, getSupabaseKeyConfig, supabase } from '../db/client';
import { getDefaultAcademicYear } from '@doubtsolver/shared';
import { ragService } from '../services/rag/rag.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

interface CheckResult {
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED';
  detail: string;
}

const results: CheckResult[] = [];

function record(name: string, status: 'PASS' | 'FAIL' | 'BLOCKED', detail: string) {
  results.push({ name, status, detail });
  console.log(`[${status}] ${name}: ${detail}`);
}

function makeTempPassword(): string {
  return `Stg!${crypto.randomBytes(12).toString('base64url')}8`;
}

// 1x1 transparent PNG
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

async function createEphemeralUser(opts: {
  email: string;
  password: string;
  fullName: string;
  role: 'admin' | 'teacher' | 'student';
  schoolId: string;
  classLevel?: 11 | 12;
  assignedSubjects?: string[];
  assignedClasses?: number[];
}): Promise<{ id: string; jwt: string; client: SupabaseClient }> {
  const { data: created, error: createErr } = await supabase!.auth.admin.createUser({
    email: opts.email,
    password: opts.password,
    email_confirm: true,
  });
  if (createErr || !created.user) {
    throw createErr || new Error(`Could not create ephemeral user ${opts.email}`);
  }
  const userId = created.user.id;

  const { error: profErr } = await supabase!.from('profiles').insert({
    id: userId,
    school_id: opts.schoolId,
    role: opts.role,
    full_name: opts.fullName,
    language_preference: 'auto',
    is_active: true,
  });
  if (profErr) throw profErr;

  try {
    await supabase!
      .from('profiles')
      .update({
        email: opts.email.toLowerCase(),
        is_synthetic: true,
        synthetic_marker: 'verify-staging-e2e',
        ...(opts.assignedSubjects ? { assigned_subjects: opts.assignedSubjects } : {}),
        ...(opts.assignedClasses ? { assigned_classes: opts.assignedClasses } : {}),
      })
      .eq('id', userId);
  } catch {
    /* Optional Migration 010 synthetic columns */
  }

  if (opts.role === 'student') {
    const { error: spErr } = await supabase!.from('student_profiles').insert({
      id: userId,
      class_level: opts.classLevel || 11,
    });
    if (spErr) throw spErr;
  }

  const publicClient = createSupabasePublicClient();
  const { data: signedIn, error: signErr } = await publicClient!.auth.signInWithPassword({
    email: opts.email,
    password: opts.password,
  });
  if (signErr || !signedIn.session?.access_token) {
    throw signErr || new Error(`Sign-in failed for ${opts.email}`);
  }

  const jwt = signedIn.session.access_token;
  const userClient = createSupabasePublicClient(jwt)!;
  return { id: userId, jwt, client: userClient };
}

async function main(): Promise<void> {
  const cfg = getSupabaseKeyConfig();
  if (!supabase || !cfg.url || !cfg.publishableKey) {
    record('Environment', 'BLOCKED', 'Supabase credentials not configured in apps/backend/.env');
    process.exitCode = 1;
    return;
  }

  // Dynamic import after setting NODE_ENV=test so index.ts does not bind PORT 4000
  const { default: app } = await import('../index');

  const marker = crypto.randomBytes(4).toString('hex');
  const createdAuthIds: string[] = [];
  const createdSchoolIds: string[] = [];
  const createdStoragePaths: string[] = [];

  try {
    // ── 1. Check Migration 004 helpers & anon isolation ───────────────────────
    const anonClient = createClient(cfg.url, cfg.publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const anonSchools = await anonClient.from('schools').select('id').limit(1);
    const anonProfiles = await anonClient.from('profiles').select('id').limit(1);
    const anonRlsFn = await anonClient.rpc('app_current_user_school_id');

    const fnMissing = Boolean(anonRlsFn.error?.message?.includes('Could not find the function'));
    const mig004Active =
      anonSchools.error?.code === '42501' &&
      anonProfiles.error?.code === '42501' &&
      !fnMissing;

    if (!mig004Active) {
      record(
        'Migration 004 Security Hardening',
        'FAIL',
        fnMissing
          ? 'Migration 004 functions/policies not applied yet; apply apps/backend/src/db/migrations/004_security_hardening_rls.sql in Supabase SQL Editor.'
          : `Anon probe: schools=${anonSchools.error?.code || 'open'}, profiles=${anonProfiles.error?.code || 'open'}.`
      );
    } else {
      record(
        'Migration 004 Security Hardening',
        'PASS',
        `Anon Data API denied on schools (42501) & profiles (42501) and Migration 004 RLS helpers active.`
      );
    }

    // ── 2. Clean stale prior E2E runs & create isolated ephemeral E2E schools ─
    // Never pollute the primary pilot school with ephemeral E2E accounts.
    try {
      const { data: staleProfiles } = await supabase
        .from('profiles')
        .select('id')
        .eq('is_synthetic', true)
        .eq('synthetic_marker', 'verify-staging-e2e')
        .limit(500);
      for (const sp of staleProfiles || []) {
        await supabase.from('profiles').delete().eq('id', sp.id);
        await supabase.auth.admin.deleteUser(sp.id as string).catch(() => {});
      }
      await supabase.from('schools').delete().ilike('name', 'E2E Verification School %');
      await supabase.from('schools').delete().ilike('name', 'Isolated Test School %');
    } catch {
      /* Stale cleanup best-effort before Migration 010 */
    }

    const { data: primarySchoolRow, error: sErr } = await supabase
      .from('schools')
      .select('id, name, academic_year, strict_grounded_mode')
      .order('created_at', { ascending: true })
      .limit(1)
      .single();
    if (sErr || !primarySchoolRow) {
      throw new Error('No school record found; run bootstrap:staging first.');
    }

    const { data: e2eSchool1, error: s1Err } = await supabase
      .from('schools')
      .insert({
        name: `E2E Verification School ${marker}`,
        board: 'GSEB',
        medium: 'English',
        academic_year: primarySchoolRow.academic_year || getDefaultAcademicYear(),
        strict_grounded_mode: false,
        allowed_classes: [11, 12],
      })
      .select('id')
      .single();
    if (s1Err || !e2eSchool1) throw s1Err || new Error('Failed to create temp E2E school 1');
    const schoolId = e2eSchool1.id as string;
    createdSchoolIds.push(schoolId);

    const { data: physics11Sub, error: sub1Err } = await supabase
      .from('subjects')
      .insert({
        school_id: schoolId,
        name: 'Physics',
        class_level: 11,
        is_active: true,
      })
      .select('id, name, class_level')
      .single();
    if (sub1Err || !physics11Sub) {
      throw new Error('Failed to seed Physics Class 11 subject in temp E2E school.');
    }

    const { data: school2Row, error: s2Err } = await supabase
      .from('schools')
      .insert({
        name: `Isolated Test School ${marker}`,
        board: 'GSEB',
        medium: 'English',
        academic_year: primarySchoolRow.academic_year || getDefaultAcademicYear(),
        strict_grounded_mode: false,
        allowed_classes: [11, 12],
      })
      .select('id')
      .single();
    if (s2Err || !school2Row) throw s2Err || new Error('Failed to create temp school 2');
    const school2Id = school2Row.id as string;
    createdSchoolIds.push(school2Id);

    const { data: school2Sub } = await supabase
      .from('subjects')
      .insert({
        school_id: school2Id,
        name: 'Physics',
        class_level: 11,
        is_active: true,
      })
      .select('id')
      .single();

    // ── 3. Provision ephemeral test actors with runtime random passwords ──────
    const studentA = await createEphemeralUser({
      email: `e2e.student.a.${marker}@doubtsolver.local`,
      password: makeTempPassword(),
      fullName: 'E2E Student A',
      role: 'student',
      classLevel: 11,
      schoolId,
    });
    createdAuthIds.push(studentA.id);

    const studentB = await createEphemeralUser({
      email: `e2e.student.b.${marker}@doubtsolver.local`,
      password: makeTempPassword(),
      fullName: 'E2E Student B',
      role: 'student',
      classLevel: 12,
      schoolId,
    });
    createdAuthIds.push(studentB.id);

    const teacherA = await createEphemeralUser({
      email: `e2e.teacher.a.${marker}@doubtsolver.local`,
      password: makeTempPassword(),
      fullName: 'E2E Teacher Author',
      role: 'teacher',
      schoolId,
      assignedSubjects: ['Physics'],
      assignedClasses: [11, 12],
    });
    createdAuthIds.push(teacherA.id);

    const teacherB = await createEphemeralUser({
      email: `e2e.teacher.b.${marker}@doubtsolver.local`,
      password: makeTempPassword(),
      fullName: 'E2E Teacher Reviewer',
      role: 'teacher',
      schoolId,
      assignedSubjects: ['Physics'],
      assignedClasses: [11, 12],
    });
    createdAuthIds.push(teacherB.id);

    const adminTest = await createEphemeralUser({
      email: `e2e.admin.${marker}@doubtsolver.local`,
      password: makeTempPassword(),
      fullName: 'E2E Admin',
      role: 'admin',
      schoolId,
    });
    createdAuthIds.push(adminTest.id);

    const otherSchoolUser = await createEphemeralUser({
      email: `e2e.other.${marker}@doubtsolver.local`,
      password: makeTempPassword(),
      fullName: 'E2E School 2 Student',
      role: 'student',
      classLevel: 11,
      schoolId: school2Id,
    });
    createdAuthIds.push(otherSchoolUser.id);

    // ── 4. Direct Supabase Data API Authorization Tests ──────────────────────
    const { data: convoA, error: convCreateErr } = await studentA.client
      .from('conversations')
      .insert({
        student_id: studentA.id,
        school_id: schoolId,
        subject_id: physics11Sub.id,
        title: `Direct API Test ${marker}`,
        language: 'english',
      })
      .select('id')
      .single();

    if (convCreateErr || !convoA) {
      record('Direct Data API: Conversation Ownership', 'FAIL', convCreateErr?.message || 'Student A create failed');
    } else {
      const crossSchoolConv = await studentA.client.from('conversations').insert({
        student_id: studentA.id,
        school_id: schoolId,
        subject_id: school2Sub!.id,
        title: 'Cross School Subject Spoof',
        language: 'english',
      });
      const studentBRead = await studentB.client
        .from('conversations')
        .select('id')
        .eq('id', convoA.id);
      const otherSchoolRead = await otherSchoolUser.client
        .from('conversations')
        .select('id')
        .eq('id', convoA.id);

      const ownershipOk =
        Boolean(crossSchoolConv.error) &&
        (studentBRead.data?.length ?? 0) === 0 &&
        (otherSchoolRead.data?.length ?? 0) === 0;
      record(
        'Direct Data API: School & Conversation Ownership',
        ownershipOk ? 'PASS' : 'FAIL',
        ownershipOk
          ? 'Student A created own convo; cross-school subject insert denied and Student B / School 2 reads returned 0 rows.'
          : 'Cross-tenant or cross-student conversation access was not blocked.'
      );

      // Message integrity tests (assistant messages must be server-controlled)
      const spoofAssistant = await studentA.client.from('messages').insert({
        conversation_id: convoA.id,
        role: 'assistant',
        content: 'Forged AI answer',
      });
      const spoofGrounding = await studentA.client.from('messages').insert({
        conversation_id: convoA.id,
        role: 'user',
        content: 'Forged grounding',
        grounding_status: 'approved_school_sources',
      });
      const spoofFlagged = await studentA.client.from('messages').insert({
        conversation_id: convoA.id,
        role: 'user',
        content: 'Forged flag',
        is_flagged: true,
      });

      const validUserMsg = await studentA.client
        .from('messages')
        .insert({
          conversation_id: convoA.id,
          role: 'user',
          content: 'Genuine student question',
        })
        .select('id')
        .single();

      const updateContentAttempt = validUserMsg.data
        ? await studentA.client
            .from('messages')
            .update({ content: 'Tampered content' })
            .eq('id', validUserMsg.data.id)
        : { error: { message: 'skipped' } };

      const deleteAttempt = validUserMsg.data
        ? await studentA.client
            .from('messages')
            .delete()
            .eq('id', validUserMsg.data.id)
            .select('id')
        : { data: [], error: null };

      const msgIntegrityOk =
        Boolean(spoofAssistant.error) &&
        Boolean(spoofGrounding.error) &&
        Boolean(spoofFlagged.error) &&
        !validUserMsg.error &&
        Boolean(updateContentAttempt.error) &&
        (Boolean(deleteAttempt.error) || (deleteAttempt.data?.length ?? 0) === 0);

      record(
        'Direct Data API: Student Message Integrity & Server-Controlled Assistant',
        msgIntegrityOk ? 'PASS' : 'FAIL',
        msgIntegrityOk
          ? 'Blocked assistant role spoof, grounding_status spoof, arbitrary content UPDATE, and DELETE.'
          : `spoofAssistantErr=${Boolean(spoofAssistant.error)}, spoofGroundingErr=${Boolean(spoofGrounding.error)}, spoofFlaggedErr=${Boolean(spoofFlagged.error)}, validUserMsgErr=${validUserMsg.error?.message || 'none'}, updateContentErr=${Boolean(updateContentAttempt.error)}, deleteBlocked=${Boolean(deleteAttempt.error) || (deleteAttempt.data?.length ?? 0) === 0}`
      );

      // Attachment path integrity test
      if (validUserMsg.data) {
        const spoofPath = await studentA.client.from('message_attachments').insert({
          school_id: schoolId,
          student_id: studentA.id,
          conversation_id: convoA.id,
          message_id: validUserMsg.data.id,
          mime_type: 'image/png',
          size_bytes: TINY_PNG_BUFFER.length,
          storage_path: `${school2Id}/forged/leak.png`,
        });
        const traversalPath = await studentA.client.from('message_attachments').insert({
          school_id: schoolId,
          student_id: studentA.id,
          conversation_id: convoA.id,
          message_id: validUserMsg.data.id,
          mime_type: 'image/png',
          size_bytes: TINY_PNG_BUFFER.length,
          storage_path: `${schoolId}/${convoA.id}/../escape.png`,
        });
        const attIntegrityOk = Boolean(spoofPath.error) && Boolean(traversalPath.error);
        record(
          'Direct Data API: Attachment Path Integrity',
          attIntegrityOk ? 'PASS' : 'FAIL',
          attIntegrityOk
            ? 'Rejected forged cross-school and traversal storage_path inserts.'
            : 'Forged storage_path insert succeeded.'
        );
      }
    }

    // Profiles & Governance Tables Direct Access Tests
    const studentReadsProfiles = await studentA.client.from('profiles').select('id, role');
    const studentReadsTokens = await studentA.client.from('token_usage').select('id');
    const studentReadsAudit = await studentA.client.from('audit_logs').select('id');
    const teacherReadsAudit = await teacherA.client.from('audit_logs').select('id');
    const adminReadsAudit = await adminTest.client.from('audit_logs').select('id').limit(5);

    const profileOk =
      (studentReadsProfiles.data?.length ?? 99) <= 1 &&
      Boolean(studentReadsTokens.error) &&
      (studentReadsAudit.data?.length ?? 0) === 0 &&
      (teacherReadsAudit.data?.length ?? 0) === 0 &&
      !adminReadsAudit.error;

    record(
      'Direct Data API: Profiles Policy Dependencies & Least-Privilege Grants',
      profileOk ? 'PASS' : 'FAIL',
      profileOk
        ? 'Student sees only own profile; token_usage denied; audit_logs restricted to school admin SELECT only.'
        : 'Unexpected direct read access on profiles, token_usage, or audit_logs.'
    );

    // Role-scoped Document Approval Direct Data API Test
    const directApprovedInsert = await teacherA.client.from('learning_documents').insert({
      school_id: schoolId,
      uploaded_by: teacherA.id,
      class_level: 11,
      subject_name: 'Physics',
      title: `Self-Approved Spoof ${marker}`,
      source_type: 'ncert_textbook',
      content_hash: `spoof-${marker}`,
      mime_type: 'text/plain',
      size_bytes: 20,
      processing_status: 'indexed',
      approval_status: 'approved',
    });

    const directPendingInsert = await teacherA.client
      .from('learning_documents')
      .insert({
        school_id: schoolId,
        uploaded_by: teacherA.id,
        class_level: 11,
        subject_name: 'Physics',
        title: `Direct Pending ${marker}`,
        source_type: 'teacher_notes',
        content_hash: `pending-${marker}`,
        mime_type: 'text/plain',
        size_bytes: 20,
        processing_status: 'indexed',
        approval_status: 'pending',
      })
      .select('id')
      .single();

    // Migration 005 blocks approving a 0-chunk document even by a peer teacher
    const zeroChunkPeerAttempt = directPendingInsert.data
      ? await teacherB.client
          .from('learning_documents')
          .update({
            approval_status: 'approved',
            reviewed_by: teacherB.id,
            reviewed_at: new Date().toISOString(),
          })
          .eq('id', directPendingInsert.data.id)
          .select('id')
      : { error: { message: 'skipped' }, data: [] };

    // Simulate backend indexing of 1 chunk before peer teacher approval
    if (directPendingInsert.data?.id) {
      await supabase.from('document_chunks').insert({
        document_id: directPendingInsert.data.id,
        school_id: schoolId,
        class_level: 11,
        subject_name: 'Physics',
        chunk_index: 0,
        chunk_text: 'Seeded chunk for Direct API peer approval test.',
        embedding: `[${new Array(768).fill(0.01).join(',')}]`,
        approval_status: 'pending',
      });
      await supabase
        .from('learning_documents')
        .update({ chunk_count: 1, processing_status: 'indexed' })
        .eq('id', directPendingInsert.data.id);
    }

    const selfApproveUpdate = directPendingInsert.data
      ? await teacherA.client
          .from('learning_documents')
          .update({
            approval_status: 'approved',
            reviewed_by: teacherA.id,
            reviewed_at: new Date().toISOString(),
          })
          .eq('id', directPendingInsert.data.id)
          .select('id')
      : { error: null, data: [] };

    const peerApproveUpdate = directPendingInsert.data
      ? await teacherB.client
          .from('learning_documents')
          .update({
            approval_status: 'approved',
            reviewed_by: teacherB.id,
            reviewed_at: new Date().toISOString(),
          })
          .eq('id', directPendingInsert.data.id)
          .select('id, approval_status')
      : { error: { message: 'skipped' }, data: [] };

    const chunkTamper = await teacherA.client.from('document_chunks').insert({
      document_id: directPendingInsert.data?.id || '00000000-0000-0000-0000-000000000000',
      school_id: schoolId,
      class_level: 11,
      subject_name: 'Physics',
      chunk_index: 1,
      chunk_text: 'Tampered chunk',
      embedding: `[${new Array(768).fill(0.01).join(',')}]`,
      approval_status: 'approved',
    });

    const docRlsOk =
      Boolean(directApprovedInsert.error) &&
      !directPendingInsert.error &&
      (Boolean(zeroChunkPeerAttempt.error) || (zeroChunkPeerAttempt.data?.length ?? 0) === 0) &&
      (Boolean(selfApproveUpdate.error) || (selfApproveUpdate.data?.length ?? 0) === 0) &&
      !peerApproveUpdate.error &&
      peerApproveUpdate.data?.[0]?.approval_status === 'approved' &&
      Boolean(chunkTamper.error);

    if (directPendingInsert.data?.id) {
      await supabase.from('learning_documents').delete().eq('id', directPendingInsert.data.id);
    }

    // Migration 005 Direct Data API Role-Scoped Official Source Protection:
    // Even when indexed with chunk_count=1, a teacher must NOT approve an official ncert_textbook/gseb_syllabus doc.
    const officialPendingInsert = await adminTest.client
      .from('learning_documents')
      .insert({
        school_id: schoolId,
        uploaded_by: adminTest.id,
        class_level: 11,
        subject_name: 'Physics',
        title: `Official NCERT Guard ${marker}`,
        source_type: 'ncert_textbook',
        content_hash: `ncert-guard-${marker}`,
        mime_type: 'text/plain',
        size_bytes: 20,
        processing_status: 'indexed',
        approval_status: 'pending',
      })
      .select('id')
      .single();

    if (officialPendingInsert.data?.id) {
      await supabase
        .from('learning_documents')
        .update({ chunk_count: 1, processing_status: 'indexed' })
        .eq('id', officialPendingInsert.data.id);
    }

    const teacherOfficialApproveAttempt = officialPendingInsert.data
      ? await teacherB.client
          .from('learning_documents')
          .update({
            approval_status: 'approved',
            reviewed_by: teacherB.id,
            reviewed_at: new Date().toISOString(),
          })
          .eq('id', officialPendingInsert.data.id)
          .select('id')
      : { error: { message: 'setup failed' }, data: [] };

    if (officialPendingInsert.data?.id) {
      await supabase.from('learning_documents').delete().eq('id', officialPendingInsert.data.id);
    }

    const officialGuardOk =
      !officialPendingInsert.error &&
      (Boolean(teacherOfficialApproveAttempt.error) ||
        (teacherOfficialApproveAttempt.data?.length ?? 0) === 0);

    record(
      'Direct Data API: Role-Scoped Document Approval & Chunk Protection',
      docRlsOk && officialGuardOk ? 'PASS' : 'FAIL',
      docRlsOk && officialGuardOk
        ? 'Blocked pre-approved doc insert, 0-chunk approval (005), self-approval, teacher approval of official NCERT/GSEB doc (005), and direct chunk writes; allowed indexed peer approval.'
        : `docRlsOk=${docRlsOk}, zeroChunkBlocked=${Boolean(zeroChunkPeerAttempt.error) || (zeroChunkPeerAttempt.data?.length ?? 0) === 0}, peerErr=${peerApproveUpdate.error?.message || 'none'}, officialGuardOk=${officialGuardOk}`
    );

    // ── 5. Real Express + Storage + RAG pgvector + Gemini Live E2E Tests ─────
    const { data: buckets } = await supabase.storage.listBuckets();
    const attBucket = (buckets || []).find((b) => b.name === 'doubt-attachments');
    if (!attBucket || attBucket.public) {
      record('Private Storage Bucket', 'FAIL', 'doubt-attachments missing or marked public');
    } else {
      const publicUrlRes = await fetch(
        `${cfg.url.replace(/\/$/, '')}/storage/v1/object/public/doubt-attachments/nonexistent.png`
      );
      record(
        'Private Storage Bucket',
        !publicUrlRes.ok ? 'PASS' : 'FAIL',
        `doubt-attachments is private; anonymous /public/ fetch returned HTTP ${publicUrlRes.status}.`
      );
    }

    // Teacher A uploads Class 11 Physics notes via Express, Teacher B approves, Student A queries via pgvector
    const uniqueFormulaTag = `E2E_VECTOR_TAG_${marker}`;
    const upRes = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${teacherA.jwt}`)
      .field('title', `Staging Vector Physics Notes ${marker}`)
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('chapterName', 'Laws of Motion')
      .field('sourceType', 'teacher_notes')
      .attach(
        'file',
        Buffer.from(
          `GSEB Class 11 Physics Laws of Motion (${uniqueFormulaTag}): Newton second law formula F = dp/dt = ma defines force in Newtons.`,
          'utf8'
        ),
        { filename: `laws-${marker}.txt`, contentType: 'text/plain' }
      );

    if (upRes.status !== 201 || upRes.body.data.approvalStatus !== 'pending') {
      record('Express RAG Upload & Pending Default', 'FAIL', `status=${upRes.status}`);
    } else {
      const docId = upRes.body.data.id as string;
      const selfApp = await request(app)
        .patch(`/api/v1/documents/${docId}/approval`)
        .set('Authorization', `Bearer ${teacherA.jwt}`)
        .send({ approvalStatus: 'approved' });

      const nonReviewerPeerApp = await request(app)
        .patch(`/api/v1/documents/${docId}/approval`)
        .set('Authorization', `Bearer ${teacherB.jwt}`)
        .send({ approvalStatus: 'approved', reviewerNotes: 'Attempt before reviewer permission' });

      const grantReviewerRes = await request(app)
        .patch(`/api/v1/admin/users/${teacherB.id}/permissions`)
        .set('Authorization', `Bearer ${adminTest.jwt}`)
        .send({
          isAcademicReviewer: true,
          assignedSubjects: ['Physics'],
          assignedClasses: [11, 12],
        });

      const peerApp = await request(app)
        .patch(`/api/v1/documents/${docId}/approval`)
        .set('Authorization', `Bearer ${teacherB.jwt}`)
        .send({ approvalStatus: 'approved', reviewerNotes: 'Verified for E2E' });

      const adminUploadDenied = await request(app)
        .post('/api/v1/documents')
        .set('Authorization', `Bearer ${adminTest.jwt}`)
        .field('title', 'Admin Upload Denied Check')
        .field('classLevel', '11')
        .field('subjectName', 'Physics')
        .field('sourceType', 'ncert_textbook')
        .attach('file', Buffer.from('Should deny admin upload.', 'utf8'), {
          filename: `admin-denied-${marker}.txt`,
          contentType: 'text/plain',
        });

      const approvedDeleteDenied = await request(app)
        .delete(`/api/v1/documents/${docId}`)
        .set('Authorization', `Bearer ${teacherA.jwt}`);

      record(
        'Express Non-Self-Approval & Reviewer-Scoped Peer Approval',
        selfApp.status === 403 &&
          nonReviewerPeerApp.status === 403 &&
          grantReviewerRes.status === 200 &&
          peerApp.status === 200 &&
          adminUploadDenied.status === 403 &&
          approvedDeleteDenied.status === 403
          ? 'PASS'
          : 'FAIL',
        `Self=${selfApp.status}, NonReviewerPeer=${nonReviewerPeerApp.status}, GrantReviewer=${grantReviewerRes.status}, ReviewerPeer=${peerApp.status}, AdminUploadDenied=${adminUploadDenied.status}, TeacherDeleteApprovedDenied=${approvedDeleteDenied.status}.`
      );

      // Verify live pgvector retrieval directly via match_document_chunks RPC
      const liveRag = await ragService.retrieveRelevantContext({
        schoolId,
        classLevel: 11,
        subjectName: 'Physics',
        chapterName: 'Laws of Motion',
        query: `Newton second law formula F = ma ${uniqueFormulaTag}`,
      });
      const directPgvectorOk =
        liveRag.groundingStatus === 'approved_school_sources' &&
        liveRag.citations.some((c) => c.documentId === docId);

      // Student A creates conversation and sends image + question triggering live pgvector + Storage + Gemini
      const convExp = await request(app)
        .post('/api/v1/conversations')
        .set('Authorization', `Bearer ${studentA.jwt}`)
        .send({
          subjectId: physics11Sub.id,
          language: 'english',
          title: `Live E2E Image + RAG ${marker}`,
        });

      const expConvId = convExp.body.data.id as string;
      let msgRes = await request(app)
        .post(`/api/v1/conversations/${expConvId}/messages`)
        .set('Authorization', `Bearer ${studentA.jwt}`)
        .send({
          content: `State Newton second law formula F = ma for ${uniqueFormulaTag}`,
          explanationMode: 'simple',
          imageBase64: `data:image/png;base64,${TINY_PNG_BUFFER.toString('base64')}`,
          clientRequestId: `e2e-${marker}-1`,
        });

      let aiDone = msgRes.text.includes('"done":true');
      let has503 =
        msgRes.text.includes('"errorCategory":"provider_error"') ||
        msgRes.text.includes('temporarily unavailable');

      if (!aiDone && has503) {
        await new Promise((r) => setTimeout(r, 2000));
        msgRes = await request(app)
          .post(`/api/v1/conversations/${expConvId}/messages`)
          .set('Authorization', `Bearer ${studentA.jwt}`)
          .send({
            content: `State Newton second law formula F = ma for ${uniqueFormulaTag}`,
            explanationMode: 'simple',
            imageBase64: `data:image/png;base64,${TINY_PNG_BUFFER.toString('base64')}`,
            clientRequestId: `e2e-${marker}-2`,
          });
        aiDone = msgRes.text.includes('"done":true');
        has503 =
          msgRes.text.includes('"errorCategory":"provider_error"') ||
          msgRes.text.includes('temporarily unavailable');
      }

      const fetchedMsgs = await request(app)
        .get(`/api/v1/conversations/${expConvId}`)
        .set('Authorization', `Bearer ${studentA.jwt}`);
      const convMessages = (fetchedMsgs.body.data?.messages || []) as Array<{
        imageUrl?: string;
        attachment?: { id: string };
      }>;

      if (!aiDone && has503) {
        // Verify atomic orphan rollback deleted failed message + attachment BEFORE SSE stream ended
        record(
          'Atomic Orphan Rollback on Upstream 503',
          convMessages.length === 0 ? 'PASS' : 'FAIL',
          convMessages.length === 0
            ? 'Failed SSE turn left zero orphan user messages or broken image links.'
            : `Expected 0 messages after failed turn, found ${convMessages.length}.`
        );

        // Verify real private storage persistence & ownership isolation independently of Gemini capacity
        const isoAttId = crypto.randomUUID();
        const isoMsgId = crypto.randomUUID();
        const isoStoragePath = `${schoolId}/${expConvId}/${isoAttId}.png`;
        await supabase.storage
          .from('doubt-attachments')
          .upload(isoStoragePath, TINY_PNG_BUFFER, { contentType: 'image/png', upsert: false });
        createdStoragePaths.push(isoStoragePath);

        await supabase.from('messages').insert({
          id: isoMsgId,
          conversation_id: expConvId,
          role: 'user',
          content: 'Persisted image ownership probe',
          image_url: `/api/v1/attachments/${isoAttId}`,
        });
        await supabase.from('message_attachments').insert({
          id: isoAttId,
          school_id: schoolId,
          student_id: studentA.id,
          conversation_id: expConvId,
          message_id: isoMsgId,
          mime_type: 'image/png',
          size_bytes: TINY_PNG_BUFFER.length,
          storage_path: isoStoragePath,
        });

        const attOwner = await request(app)
          .get(`/api/v1/attachments/${isoAttId}`)
          .set('Authorization', `Bearer ${studentA.jwt}`);
        const attOther = await request(app)
          .get(`/api/v1/attachments/${isoAttId}`)
          .set('Authorization', `Bearer ${studentB.jwt}`);

        record(
          'Real Image Persistence & Ownership Isolation',
          attOwner.status === 200 && attOther.status === 403 ? 'PASS' : 'FAIL',
          `Owner fetch HTTP=${attOwner.status}, Other-student fetch HTTP=${attOther.status}.`
        );
      } else {
        const userMsg = convMessages[0];
        if (userMsg?.attachment?.id) {
          const { data: attRow } = await supabase
            .from('message_attachments')
            .select('storage_path')
            .eq('id', userMsg.attachment.id)
            .single();
          if (attRow?.storage_path) createdStoragePaths.push(attRow.storage_path as string);
        }

        const attOwner = userMsg?.imageUrl
          ? await request(app).get(userMsg.imageUrl).set('Authorization', `Bearer ${studentA.jwt}`)
          : { status: 0, headers: {} };
        const attOther = userMsg?.imageUrl
          ? await request(app).get(userMsg.imageUrl).set('Authorization', `Bearer ${studentB.jwt}`)
          : { status: 0 };

        record(
          'Real Image Persistence & Ownership Isolation',
          attOwner.status === 200 && attOther.status === 403 ? 'PASS' : 'FAIL',
          `Owner fetch HTTP=${attOwner.status}, Other-student fetch HTTP=${attOther.status}.`
        );
      }

      const ragHit = msgRes.text.includes('"groundingStatus":"approved_school_sources"');
      record(
        'Live pgvector Retrieval (match_document_chunks)',
        directPgvectorOk ? 'PASS' : 'FAIL',
        directPgvectorOk
          ? `match_document_chunks matched doc ${docId} (${liveRag.citations.length} citations).`
          : `groundingStatus=${liveRag.groundingStatus}, citations=${liveRag.citations.length}`
      );
      record(
        'Live pgvector RAG + Gemini SSE Turn',
        aiDone && ragHit ? 'PASS' : has503 ? 'BLOCKED' : 'FAIL',
        aiDone && ragHit
          ? 'Live pgvector matched approved school source and Gemini streamed complete SSE response.'
          : has503
            ? 'Upstream Gemini returned transient capacity error during live check.'
            : `SSE response status=${msgRes.status}, ragHit=${ragHit}, done=${aiDone}.`
      );

      // Verify Admin overview real totalMessages count (>0)
      const adminOverview = await request(app)
        .get('/api/v1/admin/overview')
        .set('Authorization', `Bearer ${adminTest.jwt}`);
      const totalMsgs = adminOverview.body.data?.stats?.totalMessages ?? 0;
      record(
        'Real-Mode Admin Overview totalMessages',
        adminOverview.status === 200 && totalMsgs > 0 ? 'PASS' : 'FAIL',
        `Admin overview totalMessages=${totalMsgs}`
      );

      // Cleanup ephemeral conversation + doc
      await supabase.from('conversations').delete().eq('id', expConvId);
      await supabase.from('learning_documents').delete().eq('id', docId);
    }

    const outArg = process.argv.slice(2).find((a) => a.startsWith('--out='));
    if (outArg) {
      const outPath = path.resolve(outArg.split('=')[1]);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(
        outPath,
        JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2),
        'utf8'
      );
    }
  } finally {
    if (createdStoragePaths.length > 0) {
      try {
        await supabase!.storage.from('doubt-attachments').remove(createdStoragePaths);
      } catch { /* ignore */ }
    }
    for (const uid of createdAuthIds) {
      try {
        await supabase!.from('profiles').delete().eq('id', uid);
        await supabase!.auth.admin.deleteUser(uid);
      } catch { /* ignore */ }
    }
    for (const sid of createdSchoolIds) {
      try {
        await supabase!.from('schools').delete().eq('id', sid);
      } catch { /* ignore */ }
    }
  }

  const failedCount = results.filter((r) => r.status === 'FAIL').length;
  console.log(
    `\nSummary: ${results.filter((r) => r.status === 'PASS').length} PASS, ${failedCount} FAIL, ${
      results.filter((r) => r.status === 'BLOCKED').length
    } BLOCKED`
  );
  if (failedCount > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[verify-staging error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
