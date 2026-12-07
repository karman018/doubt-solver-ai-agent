import { v4 as uuidv4 } from 'uuid';
import {
  isSchoolAdminRole,
  type UserDeletionAffectedCounts,
  UserDeletionJob,
  UserDeletionPreview,
  UserRole,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';
import { isUuid } from '../middleware/validate.middleware';
import { recordAuditLog } from './audit.service';

const DOUBT_ATTACHMENTS_BUCKET = 'doubt-attachments';

// In-process blocklist catches unexpired short-lived JWTs immediately during or after deletion
const revokedDeletedUserIds = new Set<string>();

export function markUserRevoked(userId: string): void {
  revokedDeletedUserIds.add(userId);
}

export function isUserRevokedInMemory(userId: string): boolean {
  return revokedDeletedUserIds.has(userId) || demoStore.deletedUserIds.has(userId);
}

export class UserDeletionNotFoundError extends Error {
  constructor(message = 'User not found in your school') {
    super(message);
    this.name = 'UserDeletionNotFoundError';
  }
}

export class UserDeletionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserDeletionValidationError';
  }
}

export class UserDeletionForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserDeletionForbiddenError';
  }
}

function emptyCounts(): UserDeletionAffectedCounts {
  return {
    conversations: 0,
    messages: 0,
    savedAnswers: 0,
    attachments: 0,
    storageObjects: 0,
    feedbacks: 0,
    reportEvidences: 0,
    tokenUsageRecords: 0,
    schoolDocumentsToReassign: 0,
    schoolDocumentReviewsToClear: 0,
    correctionsToAnonymize: 0,
  };
}

function buildRetentionNote(role: UserRole): string {
  return role === 'teacher'
    ? 'School-owned approved curriculum documents remain intact under school administrator ownership with deleted teacher PII detached. Automated database backups age out strictly according to infrastructure backup retention windows and cannot selectively purge archived snapshots immediately.'
    : 'All student conversations, attachments, saved answers, personal progress, and reports are permanently purged from active storage and database tables. Automated database backups expire per standard cloud retention policy and cannot be selectively rewritten.';
}

function buildConsequences(role: UserRole, counts: UserDeletionAffectedCounts): string[] {
  if (role === 'student') {
    return [
      `Permanently removes this student's authentication account and profile.`,
      `Deletes ${counts.conversations} conversation(s), ${counts.messages} message(s), and ${counts.savedAnswers} saved answer(s).`,
      `Deletes ${counts.attachments} attachment record(s) and ${counts.storageObjects} private file(s) from Storage.`,
      `Removes ${counts.feedbacks} feedback/report entry(s), ${counts.reportEvidences} personal report evidence record(s), and ${counts.tokenUsageRecords} usage log(s).`,
      'This action is irreversible and the student can never sign in with this account again.',
    ];
  }
  return [
    `Permanently removes this teacher's authentication account and personal profile.`,
    `Preserves ${counts.schoolDocumentsToReassign} school-owned uploaded document(s) by transferring ownership to your school administrator account.`,
    `Clears personal reviewer attribution on ${counts.schoolDocumentReviewsToClear} reviewed document(s) while keeping approved curriculum intact.`,
    `Anonymizes ${counts.correctionsToAnonymize} teacher review correction(s) without keeping personal teacher identity.`,
    'This action is irreversible; school educational content will not be deleted.',
  ];
}

function mapSupabaseJobRow(row: Record<string, unknown>): UserDeletionJob {
  return {
    id: row.id as string,
    schoolId: row.school_id as string,
    targetUserId: row.target_user_id as string,
    targetRole: row.target_role as UserRole,
    targetName: row.target_name as string,
    requestedBy: (row.requested_by as string | null) || '',
    status: row.status as UserDeletionJob['status'],
    affectedCounts: (row.affected_counts as UserDeletionAffectedCounts) || emptyCounts(),
    stepsCompleted: Array.isArray(row.steps_completed) ? (row.steps_completed as string[]) : [],
    errorMessage: (row.error_message as string | null) ?? undefined,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    completedAt: (row.completed_at as string | null) ?? undefined,
  };
}

class UserDeletionService {
  /**
   * Exposed as an instance method so automated reliability tests can safely simulate
   * Storage failures and verify idempotent retries cleanly without mutating live cloud buckets.
   */
  async removeAttachmentBlobs(storagePaths: string[], demoAttachmentIds: string[]): Promise<void> {
    if (isDemoMode) {
      for (const attId of demoAttachmentIds) {
        demoStore.attachments.delete(attId);
      }
      return;
    }

    if (storagePaths.length === 0) return;
    // Remove in batches of 100 to obey Supabase Storage API limits
    for (let i = 0; i < storagePaths.length; i += 100) {
      const slice = storagePaths.slice(i, i + 100);
      const { error } = await supabase!.storage.from(DOUBT_ATTACHMENTS_BUCKET).remove(slice);
      if (error) {
        throw new Error(`Storage deletion failed: ${error.message}`);
      }
    }
  }

  private async validateTargetAndLoad(
    targetUserId: string,
    actingAdminId: string,
    schoolId: string
  ): Promise<{
    id: string;
    schoolId: string;
    role: UserRole;
    fullName: string;
    email?: string;
    classLevel?: 11 | 12;
    isActive: boolean;
  }> {
    if (targetUserId === actingAdminId) {
      throw new UserDeletionValidationError('Administrators cannot delete their own account.');
    }

    if (isDemoMode) {
      const user = demoStore.users.find((u) => u.id === targetUserId);
      if (!user || user.schoolId !== schoolId) {
        throw new UserDeletionNotFoundError('User not found in your school.');
      }
      if (user.role === 'platform_owner') {
        throw new UserDeletionForbiddenError('Platform owner accounts cannot be deleted.');
      }
      if (isSchoolAdminRole(user.role)) {
        const schoolAdmins = demoStore.users.filter(
          (u) => u.schoolId === schoolId && isSchoolAdminRole(u.role) && u.isActive
        );
        if (schoolAdmins.length <= 1) {
          throw new UserDeletionForbiddenError('Cannot delete the last school administrator account.');
        }
        throw new UserDeletionForbiddenError('Only student and teacher accounts can be deleted here.');
      }
      return {
        id: user.id,
        schoolId: user.schoolId,
        role: user.role,
        fullName: user.fullName,
        email: user.email,
        classLevel: user.classLevel,
        isActive: user.isActive,
      };
    }

    if (!isUuid(targetUserId)) {
      throw new UserDeletionNotFoundError('User not found in your school.');
    }

    const { data: profile, error } = await supabase!
      .from('profiles')
      .select('id, school_id, role, full_name, is_active, student_profiles(class_level)')
      .eq('id', targetUserId)
      .maybeSingle();

    if (error || !profile) {
      throw new UserDeletionNotFoundError('User not found in your school.');
    }

    if (profile.school_id !== schoolId) {
      throw new UserDeletionNotFoundError('User not found in your school.');
    }

    const role = profile.role as UserRole;
    if (role === 'platform_owner') {
      throw new UserDeletionForbiddenError('Platform owner accounts cannot be deleted.');
    }
    if (isSchoolAdminRole(role)) {
      const { count } = await supabase!
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .in('role', ['admin', 'school_admin'])
        .eq('is_active', true);

      if ((count ?? 0) <= 1) {
        throw new UserDeletionForbiddenError('Cannot delete the last school administrator account.');
      }
      throw new UserDeletionForbiddenError('Only student and teacher accounts can be deleted here.');
    }

    let email: string | undefined;
    try {
      const { data: authRes } = await supabase!.auth.admin.getUserById(targetUserId);
      email = authRes.user?.email ?? undefined;
    } catch {
      // Auth user may already have been deleted during a prior partial attempt being retried
    }

    const sp = profile.student_profiles as { class_level?: number } | Array<{ class_level?: number }> | null;
    const rawClass = Array.isArray(sp) ? sp[0]?.class_level : sp?.class_level;

    return {
      id: profile.id as string,
      schoolId: profile.school_id as string,
      role,
      fullName: profile.full_name as string,
      email,
      classLevel: rawClass === 11 || rawClass === 12 ? rawClass : undefined,
      isActive: Boolean(profile.is_active),
    };
  }

  private async computeAffectedCounts(
    targetUserId: string,
    role: UserRole,
    schoolId: string
  ): Promise<{
    counts: UserDeletionAffectedCounts;
    demoAttachmentIds: string[];
    storagePaths: string[];
    convoIds: string[];
  }> {
    const counts = emptyCounts();

    if (isDemoMode) {
      if (role === 'student') {
        const convos = demoStore.conversations.filter(
          (c) => c.studentId === targetUserId && c.schoolId === schoolId
        );
        const convoIds = convos.map((c) => c.id);
        const convoSet = new Set(convoIds);
        const messageCount = convos.reduce((acc, c) => acc + c.messages.length, 0);
        const atts = Array.from(demoStore.attachments.values()).filter(
          (a) => a.studentId === targetUserId || convoSet.has(a.conversationId)
        );
        counts.conversations = convos.length;
        counts.messages = messageCount;
        counts.savedAnswers = demoStore.savedAnswers.filter((s) => s.studentId === targetUserId).length;
        counts.attachments = atts.length;
        counts.storageObjects = atts.length;
        counts.feedbacks = demoStore.feedbacks.filter((f) => f.studentId === targetUserId).length;
        counts.reportEvidences = demoStore.reportEvidences.filter(
          (ev) => convoSet.has(ev.conversationId) && ev.schoolId === schoolId
        ).length;
        counts.tokenUsageRecords = demoStore.tokenUsage.filter(
          (t) => t.studentId === targetUserId && t.schoolId === schoolId
        ).length;
        return {
          counts,
          demoAttachmentIds: atts.map((a) => a.id),
          storagePaths: [],
          convoIds,
        };
      }

      counts.schoolDocumentsToReassign = demoStore.documents.filter(
        (d) => d.schoolId === schoolId && d.uploadedBy === targetUserId
      ).length;
      counts.schoolDocumentReviewsToClear = demoStore.documents.filter(
        (d) => d.schoolId === schoolId && d.reviewedBy === targetUserId
      ).length;
      counts.correctionsToAnonymize = demoStore.teacherCorrections.filter(
        (tc) => tc.schoolId === schoolId && tc.teacherId === targetUserId
      ).length;
      return { counts, demoAttachmentIds: [], storagePaths: [], convoIds: [] };
    }

    if (role === 'student') {
      const [{ data: convoRows }, { data: attRows }, savedRes, fbRes, tokenRes] = await Promise.all([
        supabase!
          .from('conversations')
          .select('id')
          .eq('student_id', targetUserId)
          .eq('school_id', schoolId),
        supabase!
          .from('message_attachments')
          .select('id, storage_path')
          .eq('student_id', targetUserId)
          .eq('school_id', schoolId),
        supabase!
          .from('saved_answers')
          .select('id', { count: 'exact', head: true })
          .eq('student_id', targetUserId),
        supabase!
          .from('answer_feedback')
          .select('id', { count: 'exact', head: true })
          .eq('student_id', targetUserId),
        supabase!
          .from('token_usage')
          .select('id', { count: 'exact', head: true })
          .eq('student_id', targetUserId)
          .eq('school_id', schoolId),
      ]);

      const convoIds = (convoRows || []).map((r: { id: string }) => r.id);
      const storagePaths = Array.from(
        new Set(
          (attRows || [])
            .map((a: { storage_path?: string | null }) => a.storage_path)
            .filter((p): p is string => Boolean(p))
        )
      );

      let msgCount = 0;
      if (convoIds.length > 0) {
        const { count } = await supabase!
          .from('messages')
          .select('id', { count: 'exact', head: true })
          .in('conversation_id', convoIds);
        msgCount = count ?? 0;
      }

      let repEvidenceCount = 0;
      try {
        const { count } = await supabase!
          .from('reported_answer_evidence')
          .select('id', { count: 'exact', head: true })
          .eq('student_id', targetUserId);
        repEvidenceCount = count ?? 0;
      } catch {
        // Optional if Migration 007 not present
      }

      counts.conversations = convoIds.length;
      counts.messages = msgCount;
      counts.savedAnswers = savedRes.count ?? 0;
      counts.attachments = (attRows || []).length;
      counts.storageObjects = storagePaths.length;
      counts.feedbacks = fbRes.count ?? 0;
      counts.reportEvidences = repEvidenceCount;
      counts.tokenUsageRecords = tokenRes.count ?? 0;

      return { counts, demoAttachmentIds: [], storagePaths, convoIds };
    }

    const [uploadedRes, reviewedRes, corrRes] = await Promise.all([
      supabase!
        .from('learning_documents')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .eq('uploaded_by', targetUserId),
      supabase!
        .from('learning_documents')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .eq('reviewed_by', targetUserId),
      supabase!
        .from('teacher_corrections')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .eq('teacher_id', targetUserId),
    ]);

    counts.schoolDocumentsToReassign = uploadedRes.count ?? 0;
    counts.schoolDocumentReviewsToClear = reviewedRes.count ?? 0;
    counts.correctionsToAnonymize = corrRes.count ?? 0;

    return { counts, demoAttachmentIds: [], storagePaths: [], convoIds: [] };
  }

  async getDeletionPreview(
    targetUserId: string,
    actingAdminId: string,
    schoolId: string
  ): Promise<UserDeletionPreview> {
    const target = await this.validateTargetAndLoad(targetUserId, actingAdminId, schoolId);
    const { counts } = await this.computeAffectedCounts(target.id, target.role, schoolId);

    return {
      userId: target.id,
      schoolId: target.schoolId,
      fullName: target.fullName,
      email: target.email,
      role: target.role,
      classLevel: target.classLevel,
      isActive: target.isActive,
      affectedCounts: counts,
      consequences: buildConsequences(target.role, counts),
      retentionNote: buildRetentionNote(target.role),
    };
  }

  async listDeletionJobs(schoolId: string): Promise<UserDeletionJob[]> {
    if (isDemoMode) {
      return [...demoStore.deletionJobs]
        .filter((j) => j.schoolId === schoolId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 30);
    }

    try {
      const { data, error } = await supabase!
        .from('user_deletion_jobs')
        .select('*')
        .eq('school_id', schoolId)
        .order('created_at', { ascending: false })
        .limit(30);
      if (error || !Array.isArray(data)) return [];
      return data.map((r) => mapSupabaseJobRow(r as Record<string, unknown>));
    } catch {
      return [];
    }
  }

  private async upsertJobState(job: UserDeletionJob): Promise<void> {
    if (isDemoMode) {
      const idx = demoStore.deletionJobs.findIndex((j) => j.id === job.id);
      if (idx >= 0) {
        demoStore.deletionJobs[idx] = { ...job };
      } else {
        demoStore.deletionJobs.unshift({ ...job });
      }
      return;
    }

    try {
      const { data: existing } = await supabase!
        .from('user_deletion_jobs')
        .select('id')
        .eq('id', job.id)
        .maybeSingle();

      if (existing) {
        await supabase!
          .from('user_deletion_jobs')
          .update({
            status: job.status,
            steps_completed: job.stepsCompleted,
            error_message: job.errorMessage ?? null,
            updated_at: job.updatedAt,
            completed_at: job.completedAt ?? null,
          })
          .eq('id', job.id);
      } else {
        await supabase!.from('user_deletion_jobs').insert({
          id: job.id,
          school_id: job.schoolId,
          target_user_id: job.targetUserId,
          target_role: job.targetRole,
          target_name: job.targetName,
          requested_by: job.requestedBy,
          status: job.status,
          affected_counts: job.affectedCounts,
          steps_completed: job.stepsCompleted,
          error_message: job.errorMessage ?? null,
          created_at: job.createdAt,
          updated_at: job.updatedAt,
          completed_at: job.completedAt ?? null,
        });
      }
    } catch {
      // Safe fallback when Migration 008 table is awaiting cloud approval
    }
  }

  async executePermanentUserDeletion(
    targetUserId: string,
    actingAdminId: string,
    schoolId: string
  ): Promise<UserDeletionJob> {
    const existingJobs = await this.listDeletionJobs(schoolId);
    const activeJob = existingJobs.find(
      (j) => j.targetUserId === targetUserId && (j.status === 'pending' || j.status === 'failed')
    );

    let targetRole: UserRole;
    let targetName: string;
    let profileStillExists = true;

    try {
      const target = await this.validateTargetAndLoad(targetUserId, actingAdminId, schoolId);
      targetRole = target.role;
      targetName = target.fullName;
    } catch (err) {
      // Idempotent retry: if profile was already deleted in a previous partial run whose Auth deletion failed,
      // recover targetRole/targetName from the open deletion job rather than returning 404.
      if (activeJob && err instanceof UserDeletionNotFoundError) {
        targetRole = activeJob.targetRole;
        targetName = activeJob.targetName;
        profileStillExists = false;
      } else {
        throw err;
      }
    }

    const { counts, demoAttachmentIds, storagePaths, convoIds } = await this.computeAffectedCounts(
      targetUserId,
      targetRole,
      schoolId
    );

    const nowIso = new Date().toISOString();
    const job: UserDeletionJob = activeJob
      ? {
          ...activeJob,
          status: 'pending',
          errorMessage: undefined,
          updatedAt: nowIso,
        }
      : {
          id: uuidv4(),
          schoolId,
          targetUserId,
          targetRole,
          targetName,
          requestedBy: actingAdminId,
          status: 'pending',
          affectedCounts: counts,
          stepsCompleted: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        };

    // Immediately lock account + block unexpired JWTs before touching any data or Storage
    markUserRevoked(targetUserId);
    await this.upsertJobState(job);

    try {
      if (isDemoMode) {
        const userEntry = demoStore.users.find((u) => u.id === targetUserId && u.schoolId === schoolId);
        if (userEntry) userEntry.isActive = false;
        demoStore.deletedUserIds.add(targetUserId);
        if (!job.stepsCompleted.includes('account_locked')) {
          job.stepsCompleted.push('account_locked');
        }

        // Step 1: Remove Storage blobs BEFORE metadata cleanup so retries know exact IDs
        await this.removeAttachmentBlobs([], demoAttachmentIds);
        if (!job.stepsCompleted.includes('storage_cleaned')) {
          job.stepsCompleted.push('storage_cleaned');
        }

        // Step 2: Role-specific DB purge or school-ownership transfer
        if (targetRole === 'student') {
          const convoSet = new Set(convoIds);
          demoStore.reportEvidences = demoStore.reportEvidences.filter(
            (ev) => !convoSet.has(ev.conversationId)
          );
          demoStore.feedbacks = demoStore.feedbacks.filter(
            (f) => f.studentId !== targetUserId && !convoSet.has(f.conversationId)
          );
          demoStore.teacherCorrections = demoStore.teacherCorrections.filter(
            (tc) => !convoSet.has(tc.conversationId)
          );
          demoStore.savedAnswers = demoStore.savedAnswers.filter((s) => s.studentId !== targetUserId);
          demoStore.notifications = demoStore.notifications.filter(
            (n) => n.recipientUserId !== targetUserId && !convoSet.has(n.conversationId)
          );
          demoStore.tokenUsage = demoStore.tokenUsage.filter((t) => t.studentId !== targetUserId);
          demoStore.conversations = demoStore.conversations.filter(
            (c) => !(c.studentId === targetUserId && c.schoolId === schoolId)
          );
        } else {
          // Preserve school-owned documents by transferring ownership to the acting school administrator
          for (const doc of demoStore.documents) {
            if (doc.schoolId !== schoolId) continue;
            if (doc.uploadedBy === targetUserId) {
              doc.uploadedBy = actingAdminId;
              doc.uploadedByRole = 'admin';
            }
            if (doc.reviewedBy === targetUserId) {
              doc.reviewedBy = undefined;
            }
          }
          // Anonymize teacher review attribution while retaining institutional correction content
          for (const tc of demoStore.teacherCorrections) {
            if (tc.schoolId === schoolId && tc.teacherId === targetUserId) {
              tc.teacherId = '';
            }
          }
        }

        // Scrub deleted user's personal actor identity from non-personal audit entries
        for (const log of demoStore.auditLogs) {
          if (log.schoolId === schoolId && log.actorId === targetUserId) {
            log.actorId = '';
          }
        }

        demoStore.users = demoStore.users.filter((u) => !(u.id === targetUserId && u.schoolId === schoolId));
        demoStore.demoPasswords.delete(targetUserId);
        if (!job.stepsCompleted.includes('database_cleaned')) {
          job.stepsCompleted.push('database_cleaned');
        }

        // Post-deletion verification
        const remainingUser = demoStore.users.find((u) => u.id === targetUserId);
        const remainingConvos = demoStore.conversations.filter((c) => c.studentId === targetUserId);
        if (remainingUser || (targetRole === 'student' && remainingConvos.length > 0)) {
          throw new Error('Post-deletion verification failed: user data still remains.');
        }

        job.stepsCompleted.push('verified');
        job.status = 'completed';
        job.updatedAt = new Date().toISOString();
        job.completedAt = job.updatedAt;
        await this.upsertJobState(job);

        await recordAuditLog({
          schoolId,
          actorId: actingAdminId,
          actorRole: 'admin',
          action: 'user.permanently_deleted',
          targetType: 'user',
          targetId: targetUserId,
          metadata: {
            jobId: job.id,
            targetRole,
            affectedCounts: counts,
          },
        });

        return job;
      }

      // ── Live Supabase Execution ─────────────────────────────────────────────
      if (profileStillExists) {
        await supabase!
          .from('profiles')
          .update({ is_active: false })
          .eq('id', targetUserId)
          .eq('school_id', schoolId);

        try {
          await supabase!.auth.admin.updateUserById(targetUserId, { ban_duration: '876000h' });
          await supabase!.auth.admin.signOut(targetUserId, 'global');
        } catch {
          // Continue safely if auth user was partially removed or has no active sessions
        }
      }
      if (!job.stepsCompleted.includes('account_locked')) {
        job.stepsCompleted.push('account_locked');
      }

      // Step 1: Delete actual private Storage objects BEFORE deleting message_attachments metadata
      if (storagePaths.length > 0) {
        await this.removeAttachmentBlobs(storagePaths, []);
      }
      if (!job.stepsCompleted.includes('storage_cleaned')) {
        job.stepsCompleted.push('storage_cleaned');
      }

      // Step 2: Role-specific DB purge / school ownership transfer
      if (targetRole === 'student') {
        try {
          await supabase!.from('reported_answer_evidence').delete().eq('student_id', targetUserId);
        } catch { /* Migration 007 optional check */ }

        const { error: fbErr } = await supabase!.from('answer_feedback').delete().eq('student_id', targetUserId);
        if (fbErr) throw fbErr;

        const { error: savedErr } = await supabase!.from('saved_answers').delete().eq('student_id', targetUserId);
        if (savedErr) throw savedErr;

        const { error: tokErr } = await supabase!
          .from('token_usage')
          .delete()
          .eq('student_id', targetUserId)
          .eq('school_id', schoolId);
        if (tokErr) throw tokErr;

        if (convoIds.length > 0) {
          await supabase!
            .from('messages')
            .update({ reference_attachment_id: null })
            .in('conversation_id', convoIds);
        }

        const { error: attErr } = await supabase!
          .from('message_attachments')
          .delete()
          .eq('student_id', targetUserId)
          .eq('school_id', schoolId);
        if (attErr) throw attErr;

        const { error: convoErr } = await supabase!
          .from('conversations')
          .delete()
          .eq('student_id', targetUserId)
          .eq('school_id', schoolId);
        if (convoErr) throw convoErr;

        const { error: spErr } = await supabase!.from('student_profiles').delete().eq('id', targetUserId);
        if (spErr) throw spErr;
      } else {
        // Teacher: preserve institutional documents by reassigning ownership to acting school administrator
        const { error: docOwnerErr } = await supabase!
          .from('learning_documents')
          .update({ uploaded_by: actingAdminId })
          .eq('school_id', schoolId)
          .eq('uploaded_by', targetUserId);
        if (docOwnerErr) {
          throw new Error(
            `Cannot transfer school documents (apply Migration 008 first): ${docOwnerErr.message}`
          );
        }

        const { error: docRevErr } = await supabase!
          .from('learning_documents')
          .update({ reviewed_by: null })
          .eq('school_id', schoolId)
          .eq('reviewed_by', targetUserId);
        if (docRevErr) throw docRevErr;

        const { error: corrErr } = await supabase!
          .from('teacher_corrections')
          .update({ teacher_id: null })
          .eq('school_id', schoolId)
          .eq('teacher_id', targetUserId);
        if (corrErr) {
          throw new Error(
            `Cannot anonymize teacher corrections (apply Migration 008 first): ${corrErr.message}`
          );
        }
      }

      // Preserve non-personal audit entries while scrubbing deleted actor reference
      const { error: auditScrubErr } = await supabase!
        .from('audit_logs')
        .update({ actor_id: null })
        .eq('school_id', schoolId)
        .eq('actor_id', targetUserId);
      if (auditScrubErr) {
        throw new Error(
          `Cannot detach audit log actor reference (apply Migration 008 first): ${auditScrubErr.message}`
        );
      }

      const { error: profDelErr } = await supabase!
        .from('profiles')
        .delete()
        .eq('id', targetUserId)
        .eq('school_id', schoolId);
      if (profDelErr) throw profDelErr;

      if (!job.stepsCompleted.includes('database_cleaned')) {
        job.stepsCompleted.push('database_cleaned');
      }

      // Step 3: Delete Supabase Auth user (idempotent if already removed)
      const { error: authDelErr } = await supabase!.auth.admin.deleteUser(targetUserId);
      if (authDelErr && !/not\s*found/i.test(authDelErr.message)) {
        throw new Error(`Supabase Auth deletion failed: ${authDelErr.message}`);
      }
      if (!job.stepsCompleted.includes('auth_deleted')) {
        job.stepsCompleted.push('auth_deleted');
      }

      // Step 4: Verify required cleanup checks genuinely succeeded before marking Completed
      const { count: profLeft } = await supabase!
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('id', targetUserId);
      if ((profLeft ?? 0) > 0) {
        throw new Error('Verification check failed: profile row still exists.');
      }

      job.stepsCompleted.push('verified');
      job.status = 'completed';
      job.updatedAt = new Date().toISOString();
      job.completedAt = job.updatedAt;
      await this.upsertJobState(job);

      await recordAuditLog({
        schoolId,
        actorId: actingAdminId,
        actorRole: 'admin',
        action: 'user.permanently_deleted',
        targetType: 'user',
        targetId: targetUserId,
        metadata: {
          jobId: job.id,
          targetRole,
          affectedCounts: counts,
        },
      });

      return job;
    } catch (err) {
      job.status = 'failed';
      job.errorMessage = err instanceof Error ? err.message : 'Partial cleanup failure';
      job.updatedAt = new Date().toISOString();
      await this.upsertJobState(job);
      throw err;
    }
  }
}

export const userDeletionService = new UserDeletionService();
export { DOUBT_ATTACHMENTS_BUCKET };
