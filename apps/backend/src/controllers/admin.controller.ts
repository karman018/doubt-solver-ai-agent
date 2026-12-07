import { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { isDemoMode, supabase, createSupabasePublicClient } from '../db/client';
import { demoStore } from '../demo/data';
import { mapSchoolRow } from '../db/mappers';
import { isUuid } from '../middleware/validate.middleware';
import { recordAuditLog } from '../services/audit.service';
import { revokeUserTokensIssuedBefore } from '../services/token-revocation.service';
import {
  UserDeletionForbiddenError,
  UserDeletionNotFoundError,
  UserDeletionValidationError,
  userDeletionService,
} from '../services/user-deletion.service';
import {
  BulkImportError,
  buildImportErrorReportCsv,
  buildTemplateCsv,
  buildTemplateXlsx,
  createImportPreview,
  getImportJobById,
  listImportJobs,
  reissueCredentialsForImportJob,
  retryFailedImportRows,
  startImportExecution,
} from '../services/bulk-import.service';
import {
  BulkUserOpError,
  cleanupVerifiedSyntheticAccounts,
  createSelectionSnapshot,
  executeBulkStatusOperation,
  getBulkOperationJobById,
  listBulkOperationJobs,
  previewBulkDelete,
  previewVerifiedSyntheticAccounts,
  querySchoolUsers,
  retryFailedBulkDelete,
  startBulkDeleteOperation,
} from '../services/bulk-user-ops.service';
import {
  credentialSlipService,
  generateStrongTemporaryPassword,
} from '../services/credential-slip.service';
import {
  isSchoolAdminRole,
  type BulkImportDuplicateMode,
  type BulkImportTargetRole,
} from '@doubtsolver/shared';
import {
  buildAdminPilotTelemetry,
  type PilotTelemetryUsageSample,
} from '../services/pilot-telemetry.service';
import { getPlatformAiSettings } from '../services/platform-config.service';
import { getSchoolOperationalState } from '../services/role-permissions.util';

function startOfUtcDayIso(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

export async function getAdminOverview(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  const startIso = startOfUtcDayIso();

  if (isDemoMode) {
    const schoolConvos = demoStore.conversations.filter((c) => c.schoolId === schoolId);
    const schoolUsers = demoStore.users.filter((u) => u.schoolId === schoolId);
    const schoolUsage = demoStore.tokenUsage.filter((t) => t.schoolId === schoolId);
    const totalPromptTokens = schoolUsage.reduce((acc, u) => acc + u.promptTokens, 0);
    const totalCompletionTokens = schoolUsage.reduce((acc, u) => acc + u.completionTokens, 0);
    const dailyTokensUsed = schoolUsage
      .filter((t) => t.createdAt >= startIso)
      .reduce((acc, u) => acc + u.promptTokens + u.completionTokens, 0);

    const usageSamples: PilotTelemetryUsageSample[] = schoolUsage.map((t) => {
      const usr = schoolUsers.find((u) => u.id === t.studentId);
      return {
        studentId: t.studentId,
        studentName: usr?.fullName || 'Student',
        promptTokens: t.promptTokens,
        completionTokens: t.completionTokens,
        createdAt: t.createdAt,
        difficulty: t.difficulty,
        estimatedCostUsd: t.estimatedCostUsd,
        latencyMs: t.latencyMs,
        usedOcr: t.usedOcr,
        status: t.status,
      };
    });
    const todayQuestionsCount = schoolUsage.filter((t) => t.createdAt >= startIso).length;
    const todayImagesCount = Array.from(demoStore.attachments.values()).filter((att) => {
      if (att.createdAt < startIso) return false;
      const usr = demoStore.users.find((u) => u.id === att.studentId);
      return usr?.schoolId === schoolId;
    }).length;

    const schoolObj =
      demoStore.schools.find((s) => s.id === schoolId) || demoStore.schoolSettings;
    const platformSettings = await getPlatformAiSettings();
    const effectiveCeiling = Math.min(
      schoolObj.maxDailyQuotaTokens ?? 500_000,
      platformSettings.globalDailySchoolTokenCeiling
    );

    return res.json({
      success: true,
      data: {
        settings: {
          ...schoolObj,
          ownerImposedMaxDailyQuotaTokens: effectiveCeiling,
          platformGroundingPolicy: platformSettings.groundingPolicy,
          platformAiKillSwitchEnabled: platformSettings.aiKillSwitchEnabled,
        },
        stats: {
          totalStudents: schoolUsers.filter((u) => u.role === 'student' && u.isActive).length,
          totalTeachers: schoolUsers.filter((u) => u.role === 'teacher' && u.isActive).length,
          totalConversations: schoolConvos.length,
          totalMessages: schoolConvos.reduce((acc, c) => acc + c.messages.length, 0),
          totalDocuments: demoStore.documents.filter(
            (d) => d.schoolId === schoolId && d.approvalStatus !== 'archived'
          ).length,
          indexedApprovedDocuments: demoStore.documents.filter(
            (d) => d.schoolId === schoolId && d.processingStatus === 'indexed' && d.approvalStatus === 'approved'
          ).length,
          totalPromptTokens,
          totalCompletionTokens,
          totalTokens: totalPromptTokens + totalCompletionTokens,
          dailyTokensUsed,
          telemetry: buildAdminPilotTelemetry({
            schoolId,
            todayQuestionsCount,
            todayImagesCount,
            usageRows: usageSamples,
            globalDailyUsdBudget: platformSettings.globalDailyUsdBudget,
          }),
        },
      },
    });
  }

  try {
    const fetchUsageRows = async (): Promise<{ data: Array<Record<string, unknown>> | null }> => {
      const enriched = await supabase!
        .from('token_usage')
        .select(
          'student_id, prompt_tokens, completion_tokens, created_at, difficulty, estimated_cost_usd, latency_ms, used_ocr, status'
        )
        .eq('school_id', schoolId)
        .order('created_at', { ascending: false })
        .limit(5000);
      if (!enriched.error) {
        return { data: (enriched.data as Array<Record<string, unknown>>) || [] };
      }
      const basic = await supabase!
        .from('token_usage')
        .select('student_id, prompt_tokens, completion_tokens, created_at')
        .eq('school_id', schoolId)
        .order('created_at', { ascending: false })
        .limit(5000);
      return { data: (basic.data as Array<Record<string, unknown>>) || [] };
    };

    const [
      { data: school },
      { count: studentCount },
      { count: teacherCount },
      { count: convCount },
      { count: msgCount },
      { count: docCount },
      { count: approvedDocCount },
      { data: usage },
      dailyRpc,
      { count: todayQuestionsDb },
      { count: todayImagesDb },
    ] = await Promise.all([
      supabase!.from('schools').select('*').eq('id', schoolId).single(),
      supabase!
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .eq('role', 'student')
        .eq('is_active', true),
      supabase!
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .eq('role', 'teacher')
        .eq('is_active', true),
      supabase!.from('conversations').select('id', { count: 'exact', head: true }).eq('school_id', schoolId),
      supabase!
        .from('messages')
        .select('id, conversations!inner(school_id)', { count: 'exact', head: true })
        .eq('conversations.school_id', schoolId),
      supabase!
        .from('learning_documents')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId),
      supabase!
        .from('learning_documents')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .eq('processing_status', 'indexed')
        .eq('approval_status', 'approved'),
      fetchUsageRows(),
      supabase!.rpc('get_school_daily_token_usage', {
        p_school_id: schoolId,
        p_since: startIso,
      }),
      supabase!
        .from('token_usage')
        .select('id', { count: 'exact', head: true })
        .eq('school_id', schoolId)
        .gte('created_at', startIso),
      supabase!
        .from('message_attachments')
        .select('id, conversations!inner(school_id)', { count: 'exact', head: true })
        .eq('conversations.school_id', schoolId)
        .gte('created_at', startIso),
    ]);

    const totalPromptTokens = (usage || []).reduce(
      (acc: number, r: { prompt_tokens?: number }) => acc + (r.prompt_tokens || 0),
      0
    );
    const totalCompletionTokens = (usage || []).reduce(
      (acc: number, r: { completion_tokens?: number }) => acc + (r.completion_tokens || 0),
      0
    );
    const fallbackDaily = (usage || [])
      .filter((r: { created_at?: string }) => (r.created_at || '') >= startIso)
      .reduce(
        (acc: number, r: { prompt_tokens?: number; completion_tokens?: number }) =>
          acc + (r.prompt_tokens || 0) + (r.completion_tokens || 0),
        0
      );
    const dailyTokensUsed =
      !dailyRpc.error && typeof dailyRpc.data === 'number' ? dailyRpc.data : fallbackDaily;

    const studentIds = Array.from(
      new Set(
        (usage || [])
          .map((r) => String(r.student_id || ''))
          .filter(Boolean)
      )
    ).slice(0, 100);
    const studentNameMap = new Map<string, string>();
    if (studentIds.length > 0) {
      const { data: studentRows } = await supabase!
        .from('profiles')
        .select('id, full_name')
        .eq('school_id', schoolId)
        .in('id', studentIds);
      for (const sr of (studentRows || []) as Array<{ id: string; full_name?: string }>) {
        if (sr.id && sr.full_name) studentNameMap.set(sr.id, sr.full_name);
      }
    }
    const usageSamples: PilotTelemetryUsageSample[] = (usage || []).map((r) => {
      const sid = r.student_id ? String(r.student_id) : undefined;
      return {
        studentId: sid,
        studentName: sid ? studentNameMap.get(sid) || 'Student' : undefined,
        promptTokens: Number(r.prompt_tokens || 0),
        completionTokens: Number(r.completion_tokens || 0),
        createdAt: String(r.created_at || ''),
        difficulty: r.difficulty ? String(r.difficulty) : undefined,
        estimatedCostUsd:
          typeof r.estimated_cost_usd === 'number' ? r.estimated_cost_usd : undefined,
        latencyMs: typeof r.latency_ms === 'number' ? r.latency_ms : undefined,
        usedOcr: typeof r.used_ocr === 'boolean' ? r.used_ocr : undefined,
        status: r.status ? String(r.status) : undefined,
      };
    });

    const [platformSettings, schoolState] = await Promise.all([
      getPlatformAiSettings(),
      getSchoolOperationalState(schoolId),
    ]);
    const effectiveCeiling = Math.min(
      schoolState?.maxDailyQuotaTokens ?? 500_000,
      platformSettings.globalDailySchoolTokenCeiling
    );

    return res.json({
      success: true,
      data: {
        settings: school
          ? {
              ...mapSchoolRow(school as Record<string, unknown>),
              ownerImposedMaxDailyQuotaTokens: effectiveCeiling,
              platformGroundingPolicy: platformSettings.groundingPolicy,
              platformAiKillSwitchEnabled: platformSettings.aiKillSwitchEnabled,
            }
          : null,
        stats: {
          totalStudents: studentCount || 0,
          totalTeachers: teacherCount || 0,
          totalConversations: convCount || 0,
          totalMessages: msgCount || 0,
          totalDocuments: docCount || 0,
          indexedApprovedDocuments: approvedDocCount || 0,
          totalPromptTokens,
          totalCompletionTokens,
          totalTokens: totalPromptTokens + totalCompletionTokens,
          dailyTokensUsed,
          telemetry: buildAdminPilotTelemetry({
            schoolId,
            todayQuestionsCount: todayQuestionsDb || 0,
            todayImagesCount: todayImagesDb || 0,
            usageRows: usageSamples,
            globalDailyUsdBudget: platformSettings.globalDailyUsdBudget,
          }),
        },
      },
    });
  } catch (err) {
    console.error('[Admin Overview GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to load admin overview' });
  }
}

export async function updateSchoolSettings(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  const { name, medium, academicYear, strictGroundedMode, allowedClasses, activeSubjects, dailyQuotaTokens } = req.body;

  const [platformSettings, schoolState] = await Promise.all([
    getPlatformAiSettings(),
    getSchoolOperationalState(schoolId),
  ]);

  const ownerCeiling = Math.min(
    schoolState?.maxDailyQuotaTokens ?? 500_000,
    platformSettings.globalDailySchoolTokenCeiling
  );

  if (dailyQuotaTokens !== undefined && Number(dailyQuotaTokens) > ownerCeiling) {
    return res.status(403).json({
      success: false,
      error: `Requested school daily quota (${dailyQuotaTokens}) exceeds platform owner ceiling (${ownerCeiling} tokens).`,
    });
  }

  if (
    strictGroundedMode !== undefined &&
    platformSettings.groundingPolicy !== 'school_configurable'
  ) {
    const forced = platformSettings.groundingPolicy === 'always_strict';
    if (Boolean(strictGroundedMode) !== forced) {
      return res.status(403).json({
        success: false,
        error: `Strict grounded mode is locked to "${forced ? 'enabled' : 'disabled'}" by the platform owner.`,
      });
    }
  }

  if (isDemoMode) {
    const targetSchool =
      demoStore.schools.find((s) => s.id === schoolId) || demoStore.schoolSettings;
    if (name !== undefined) targetSchool.name = name;
    if (medium !== undefined) targetSchool.medium = medium;
    if (academicYear !== undefined) targetSchool.academicYear = academicYear;
    if (strictGroundedMode !== undefined) targetSchool.strictGroundedMode = strictGroundedMode;
    if (allowedClasses !== undefined) targetSchool.allowedClasses = allowedClasses;
    if (activeSubjects !== undefined) targetSchool.activeSubjects = activeSubjects;
    if (dailyQuotaTokens !== undefined) targetSchool.dailyQuotaTokens = dailyQuotaTokens;
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'school.settings.updated',
      targetType: 'school',
      targetId: schoolId,
      metadata: { strictGroundedMode, academicYear, dailyQuotaTokens, activeSubjects, allowedClasses },
    });
    return res.json({ success: true, data: targetSchool });
  }

  try {
    const updatePayload: Record<string, unknown> = {};
    if (name !== undefined) updatePayload.name = name;
    if (medium !== undefined) updatePayload.medium = medium;
    if (academicYear !== undefined) updatePayload.academic_year = academicYear;
    if (strictGroundedMode !== undefined) updatePayload.strict_grounded_mode = strictGroundedMode;
    if (allowedClasses !== undefined) updatePayload.allowed_classes = allowedClasses;
    if (activeSubjects !== undefined) updatePayload.active_subjects = activeSubjects;
    if (dailyQuotaTokens !== undefined) updatePayload.daily_quota_tokens = dailyQuotaTokens;

    if (Object.keys(updatePayload).length === 0) {
      return res.status(400).json({ success: false, error: 'No settings fields supplied to update' });
    }

    const { data, error } = await supabase!
      .from('schools')
      .update(updatePayload)
      .eq('id', schoolId)
      .select()
      .single();

    if (error) throw error;
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'school.settings.updated',
      targetType: 'school',
      targetId: schoolId,
      metadata: { strictGroundedMode, academicYear, dailyQuotaTokens, activeSubjects, allowedClasses },
    });
    return res.json({ success: true, data: mapSchoolRow(data as Record<string, unknown>) });
  } catch (err) {
    console.error('[Admin Settings PATCH]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to update school settings' });
  }
}

export async function listSchoolUsers(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const role =
    typeof req.query.role === 'string' &&
    ['student', 'teacher', 'school_admin', 'admin', 'all'].includes(req.query.role)
      ? (req.query.role as 'student' | 'teacher' | 'school_admin' | 'admin' | 'all')
      : undefined;
  const classLevel =
    req.query.classLevel === '11' || req.query.classLevel === '12'
      ? (Number(req.query.classLevel) as 11 | 12)
      : undefined;
  const section = typeof req.query.section === 'string' ? req.query.section : undefined;
  const isActive =
    req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined;
  const syntheticOnly = req.query.syntheticOnly === 'true' ? true : undefined;
  const page = typeof req.query.page === 'string' ? Number(req.query.page) : undefined;
  const pageSize = typeof req.query.pageSize === 'string' ? Number(req.query.pageSize) : undefined;

  try {
    const result = await querySchoolUsers(schoolId, {
      search,
      role,
      classLevel,
      section,
      isActive,
      syntheticOnly,
      page: Number.isInteger(page) && (page as number) > 0 ? page : undefined,
      pageSize: Number.isInteger(pageSize) && (pageSize as number) > 0 ? pageSize : undefined,
    });
    return res.json({ success: true, data: result.users, pagination: result.pagination });
  } catch (err) {
    console.error('[Admin Users GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load users' });
  }
}

export async function createSchoolUser(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  const { email, fullName, role, classLevel, password, sendInvite = true } = req.body as {
    email: string;
    fullName: string;
    role: 'student' | 'teacher';
    classLevel?: 11 | 12;
    password?: string;
    sendInvite?: boolean;
  };

  if (isDemoMode) {
    if (demoStore.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
      return res.status(409).json({ success: false, error: 'Email already exists' });
    }
    const newUser = {
      id: uuidv4(),
      schoolId,
      email: email.toLowerCase(),
      fullName: fullName.trim(),
      role,
      classLevel: role === 'student' ? classLevel || 11 : undefined,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    demoStore.users.push(newUser);
    if (password) {
      demoStore.demoPasswords.set(newUser.id, password);
    }
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'user.provisioned',
      targetType: 'user',
      targetId: newUser.id,
      metadata: { role, onboardingMode: password ? 'password_set' : 'demo_invite_simulated' },
    });
    return res.status(201).json({
      success: true,
      data: newUser,
      onboardingMode: password ? 'password_set' : 'demo_invite_simulated',
    });
  }

  let createdAuthUserId: string | null = null;
  let createdProfileInserted = false;
  try {
    let authUserId: string;
    let onboardingMode: 'invite_email' | 'password_set' = 'password_set';

    if (!password && sendInvite) {
      return res.status(400).json({
        success: false,
        error:
          'Email invite delivery is not enabled without configured SMTP. Provide an initial password (min 8 chars) to provision this account directly.',
      });
    } else {
      if (!password) {
        return res.status(400).json({
          success: false,
          error: 'Either password or sendInvite=true is required to provision a user.',
        });
      }
      const { data: createdAuth, error: authErr } = await supabase!.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (authErr || !createdAuth.user) {
        return res.status(400).json({ success: false, error: authErr?.message || 'Could not create auth user' });
      }
      authUserId = createdAuth.user.id;
    }

    createdAuthUserId = authUserId;

    const { error: profErr } = await supabase!.from('profiles').insert({
      id: authUserId,
      school_id: schoolId,
      role,
      full_name: fullName.trim(),
      is_active: true,
    });
    if (profErr) throw profErr;
    createdProfileInserted = true;

    try {
      await supabase!
        .from('profiles')
        .update({ email: email.toLowerCase() })
        .eq('id', authUserId);
    } catch {
      /* Optional email cache column from Migration 010 */
    }

    if (role === 'student') {
      const { error: spErr } = await supabase!.from('student_profiles').insert({
        id: authUserId,
        class_level: classLevel || 11,
      });
      if (spErr) throw spErr;
    }

    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'user.provisioned',
      targetType: 'user',
      targetId: authUserId,
      metadata: { role, onboardingMode },
    });

    return res.status(201).json({
      success: true,
      onboardingMode,
      data: {
        id: authUserId,
        schoolId,
        email,
        fullName: fullName.trim(),
        role,
        classLevel: role === 'student' ? classLevel || 11 : undefined,
        isActive: true,
        createdAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    // Atomic rollback so partial provisioning never leaves orphan auth users or incomplete profiles
    if (createdProfileInserted && createdAuthUserId) {
      await supabase!.from('profiles').delete().eq('id', createdAuthUserId);
    }
    if (createdAuthUserId) {
      await supabase!.auth.admin.deleteUser(createdAuthUserId);
    }
    console.error('[Admin User CREATE]', err);
    return res.status(500).json({ success: false, error: 'Failed to provision user cleanly' });
  }
}

export async function resetSchoolUserPassword(req: Request, res: Response) {
  const targetUserId = req.params['id'] as string;
  const { newPassword, generateTemporary } = req.body as {
    newPassword?: string;
    generateTemporary?: boolean;
  };
  const schoolId = req.user!.schoolId;

  const effectivePassword = generateTemporary ? generateStrongTemporaryPassword() : newPassword;

  if (isDemoMode) {
    const user = demoStore.users.find((u) => u.id === targetUserId && u.schoolId === schoolId);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    if (effectivePassword) {
      demoStore.demoPasswords.set(user.id, effectivePassword);
      user.mustChangePassword = true;
      user.credentialVersion = (user.credentialVersion || 1) + 1;
      revokeUserTokensIssuedBefore(user.id);
      if (generateTemporary) {
        const slip = credentialSlipService.appendToSlip({
          schoolId,
          adminId: req.user!.id,
          newEntries: [
            {
              userId: user.id,
              fullName: user.fullName,
              role: user.role === 'teacher' ? 'teacher' : 'student',
              admissionNumber: user.admissionNumber,
              classLevel: user.classLevel,
              section: user.section,
              loginIdentifier: user.loginIdentifier || user.email,
              authEmail: user.email,
              temporaryPassword: effectivePassword,
              mustChangePassword: true,
            },
          ],
        });
        return res.json({
          success: true,
          credentialSlipId: slip?.slipId,
          expiresAt: slip?.expiresAt,
          message: `One-time temporary password generated for ${user.fullName}. Reveal slip to hand over offline.`,
        });
      }
    }
    return res.json({
      success: true,
      message: effectivePassword
        ? `Password updated for ${user.fullName} (Demo mode).`
        : `Password recovery link simulated for ${user.email || user.fullName} (Demo mode).`,
    });
  }

  if (!isUuid(targetUserId)) {
    return res.status(404).json({ success: false, error: 'User not found in your school' });
  }

  try {
    const { data: profile } = await supabase!
      .from('profiles')
      .select('id, school_id, role, full_name, email, admission_number, login_identifier, section')
      .eq('id', targetUserId)
      .eq('school_id', schoolId)
      .single();

    if (!profile) {
      return res.status(404).json({ success: false, error: 'User not found in your school' });
    }

    if (effectivePassword) {
      const { error } = await supabase!.auth.admin.updateUserById(targetUserId, {
        password: effectivePassword,
        email_confirm: true,
      });
      if (error) {
        return res.status(400).json({ success: false, error: error.message });
      }
      try {
        await supabase!
          .from('profiles')
          .update({ must_change_password: true })
          .eq('id', targetUserId)
          .eq('school_id', schoolId);
      } catch {
        /* Pre-Migration-010 compatibility */
      }

      await recordAuditLog({
        schoolId,
        actorId: req.user!.id,
        actorRole: req.user!.role,
        action: generateTemporary ? 'user.temporary_password_issued' : 'user.password_updated',
        targetType: 'user',
        targetId: targetUserId,
      });
      revokeUserTokensIssuedBefore(targetUserId);

      if (generateTemporary) {
        const slip = credentialSlipService.appendToSlip({
          schoolId,
          adminId: req.user!.id,
          newEntries: [
            {
              userId: targetUserId,
              fullName: profile.full_name as string,
              role: profile.role === 'teacher' ? 'teacher' : 'student',
              admissionNumber: (profile.admission_number as string | null) ?? undefined,
              section: (profile.section as string | null) ?? undefined,
              loginIdentifier:
                (profile.login_identifier as string | null) ||
                (profile.email as string | null) ||
                targetUserId,
              authEmail: (profile.email as string | null) || targetUserId,
              temporaryPassword: effectivePassword,
              mustChangePassword: true,
            },
          ],
        });
        return res.json({
          success: true,
          credentialSlipId: slip?.slipId,
          expiresAt: slip?.expiresAt,
          message: `One-time temporary password generated for ${profile.full_name}.`,
        });
      }

      return res.json({
        success: true,
        message: `Password updated for ${profile.full_name}. They can sign in now.`,
      });
    }

    const { data: authUser, error: userErr } = await supabase!.auth.admin.getUserById(targetUserId);
    if (userErr || !authUser.user?.email) {
      return res.status(404).json({ success: false, error: 'User auth email not found' });
    }

    const publicClient = createSupabasePublicClient();
    if (!publicClient) {
      return res.status(503).json({
        success: false,
        error: 'Supabase publishable key is not configured to dispatch recovery emails.',
      });
    }

    const primaryOrigin = (process.env.FRONTEND_URL || 'http://localhost:5173')
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '');
    const redirectTo = `${primaryOrigin}/login`;

    const { error: mailErr } = await publicClient.auth.resetPasswordForEmail(authUser.user.email, {
      redirectTo,
    });
    if (mailErr) {
      return res.status(400).json({
        success: false,
        error: `Could not deliver password recovery email (${mailErr.message}). Use Set / Reset Password with a direct password or configure custom SMTP in Supabase Auth.`,
      });
    }

    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'user.password_recovery_emailed',
      targetType: 'user',
      targetId: targetUserId,
    });

    return res.json({
      success: true,
      deliveryMethod: 'email',
      message: `Password recovery email sent to ${authUser.user.email}.`,
    });
  } catch (err) {
    console.error('[Admin User RESET_PASSWORD]', err);
    return res.status(500).json({ success: false, error: 'Failed to process password reset' });
  }
}

export async function updateSchoolUserStatus(req: Request, res: Response) {
  const targetUserId = req.params['id'] as string;
  const { isActive } = req.body as { isActive: boolean };
  const schoolId = req.user!.schoolId;

  if (targetUserId === req.user!.id) {
    return res.status(400).json({ success: false, error: 'You cannot deactivate your own admin account.' });
  }

  if (isActive) {
    const jobs = await userDeletionService.listDeletionJobs(schoolId);
    const activeDeletion = jobs.find(
      (j) => j.targetUserId === targetUserId && (j.status === 'pending' || j.status === 'failed')
    );
    if (activeDeletion) {
      return res.status(409).json({
        success: false,
        error: 'Account has a pending or failed permanent deletion job and cannot be reactivated.',
      });
    }
  }

  if (isDemoMode) {
    const user = demoStore.users.find((u) => u.id === targetUserId && u.schoolId === schoolId);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    if (user.role === 'platform_owner' || isSchoolAdminRole(user.role)) {
      return res.status(403).json({
        success: false,
        error: 'Platform owners and school administrators cannot be deactivated here.',
      });
    }
    user.isActive = isActive;
    if (!isActive) {
      revokeUserTokensIssuedBefore(targetUserId);
    }
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: isActive ? 'user.activated' : 'user.deactivated',
      targetType: 'user',
      targetId: targetUserId,
    });
    return res.json({ success: true, data: user });
  }

  if (!isUuid(targetUserId)) {
    return res.status(404).json({ success: false, error: 'User not found' });
  }

  try {
    const { syncSupabaseUserActiveStatus } = await import('../services/auth-status-sync.service');
    const syncResult = await syncSupabaseUserActiveStatus(supabase!, {
      schoolId,
      targetUserId,
      isActive,
      requireNonAdmin: true,
    });

    if (!syncResult.ok || !syncResult.profile) {
      return res.status(syncResult.statusCode || 500).json({
        success: false,
        error: syncResult.error || 'Failed to update user status',
      });
    }

    const data = syncResult.profile;
    if (!isActive) {
      revokeUserTokensIssuedBefore(targetUserId);
    }

    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: isActive ? 'user.activated' : 'user.deactivated',
      targetType: 'user',
      targetId: targetUserId,
    });

    return res.json({
      success: true,
      data: {
        id: data.id,
        schoolId: data.school_id,
        role: data.role,
        fullName: data.full_name,
        isActive: Boolean(data.is_active),
        createdAt: data.created_at,
      },
    });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to update user status' });
  }
}

export async function getAuditLogs(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  if (isDemoMode) {
    return res.json({
      success: true,
      data: demoStore.auditLogs.filter((l) => l.schoolId === schoolId).slice(0, 50),
    });
  }

  try {
    const { data, error } = await supabase!
      .from('audit_logs')
      .select('id, school_id, actor_id, actor_role, action, target_type, target_id, metadata, created_at')
      .eq('school_id', schoolId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw error;
    const mapped = (data || []).map((r: Record<string, unknown>) => ({
      id: r.id,
      schoolId: r.school_id,
      actorId: r.actor_id,
      actorRole: r.actor_role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id ?? undefined,
      metadata: r.metadata ?? {},
      createdAt: r.created_at,
    }));
    return res.json({ success: true, data: mapped });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to load audit logs' });
  }
}

export async function getOperationHistory(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  const search = (typeof req.query.search === 'string' ? req.query.search : '').trim().toLowerCase();
  const category = (typeof req.query.category === 'string' ? req.query.category : 'all').toLowerCase();
  const statusFilter = (typeof req.query.status === 'string' ? req.query.status : 'all').toLowerCase();
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize) || 20));

  type HistoryEntry = {
    id: string;
    sourceId: string;
    category: 'imports' | 'bulk' | 'deletions' | 'audit';
    action: string;
    summary: string;
    actorId?: string;
    actorName?: string;
    actorRole: string;
    status: string;
    targetType: string;
    targetCount?: number;
    canRetry?: boolean;
    retryKind?: 'import' | 'bulk_delete';
    details?: Record<string, unknown>;
    createdAt: string;
  };

  function scrubMetadata(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (/password|secret|token|key|credential/i.test(k)) continue;
      out[k] = v;
    }
    return out;
  }

  try {
    const fetchUsageRows = async (): Promise<{ data: Array<Record<string, unknown>> | null }> => {
      const enriched = await supabase!
        .from('token_usage')
        .select(
          'student_id, prompt_tokens, completion_tokens, created_at, difficulty, estimated_cost_usd, latency_ms, used_ocr, status'
        )
        .eq('school_id', schoolId)
        .order('created_at', { ascending: false })
        .limit(5000);
      if (!enriched.error) {
        return { data: (enriched.data as Array<Record<string, unknown>>) || [] };
      }
      const basic = await supabase!
        .from('token_usage')
        .select('student_id, prompt_tokens, completion_tokens, created_at')
        .eq('school_id', schoolId)
        .order('created_at', { ascending: false })
        .limit(5000);
      return { data: (basic.data as Array<Record<string, unknown>>) || [] };
    };

    const [imports, bulkOps, deletions, auditRows] = await Promise.all([
      listImportJobs(schoolId),
      listBulkOperationJobs(schoolId),
      userDeletionService.listDeletionJobs(schoolId),
      isDemoMode
        ? Promise.resolve(demoStore.auditLogs.filter((l) => l.schoolId === schoolId).slice(0, 200))
        : supabase!
            .from('audit_logs')
            .select('id, school_id, actor_id, actor_role, action, target_type, target_id, metadata, created_at')
            .eq('school_id', schoolId)
            .order('created_at', { ascending: false })
            .limit(200)
            .then(({ data, error }) => {
              if (error) throw error;
              return (data || []).map((r: Record<string, unknown>) => ({
                id: String(r.id),
                schoolId: String(r.school_id),
                actorId: String(r.actor_id || ''),
                actorRole: String(r.actor_role || ''),
                action: String(r.action || ''),
                targetType: String(r.target_type || ''),
                targetId: (r.target_id as string | null) ?? undefined,
                metadata: (r.metadata as Record<string, unknown>) || {},
                createdAt: String(r.created_at || ''),
              }));
            }),
    ]);

    const actorIds = new Set<string>();
    for (const imp of imports) if (imp.createdBy) actorIds.add(imp.createdBy);
    for (const op of bulkOps) if (op.createdBy) actorIds.add(op.createdBy);
    for (const del of deletions) if (del.requestedBy) actorIds.add(del.requestedBy);
    for (const log of auditRows) if (log.actorId) actorIds.add(log.actorId);

    const actorNameMap = new Map<string, string>();
    if (isDemoMode) {
      for (const u of demoStore.users) actorNameMap.set(u.id, u.fullName);
    } else if (actorIds.size > 0) {
      const idList = Array.from(actorIds).filter((id) => isUuid(id));
      if (idList.length > 0) {
        const { data: profNames } = await supabase!
          .from('profiles')
          .select('id, full_name')
          .in('id', idList);
        for (const p of (profNames || []) as Array<Record<string, unknown>>) {
          actorNameMap.set(String(p.id), String(p.full_name));
        }
      }
    }

    const entries: HistoryEntry[] = [];

    for (const imp of imports) {
      entries.push({
        id: `imp-${imp.id}`,
        sourceId: imp.id,
        category: 'imports',
        action: `Bulk Import (${imp.targetRole}s): ${imp.fileName}`,
        summary: `Total ${imp.totalRows} · Created ${imp.createdCount} · Updated ${imp.updatedCount} · Skipped ${imp.skippedCount} · Failed ${imp.failedCount}`,
        actorId: imp.createdBy,
        actorName: imp.createdBy ? actorNameMap.get(imp.createdBy) || 'School Admin' : 'School Admin',
        actorRole: 'school_admin',
        status: imp.status,
        targetType: `${imp.targetRole}_import`,
        targetCount: imp.totalRows,
        canRetry: imp.failedCount > 0,
        retryKind: 'import',
        details: {
          fileName: imp.fileName,
          targetRole: imp.targetRole,
          duplicateMode: imp.duplicateMode,
          createdCount: imp.createdCount,
          updatedCount: imp.updatedCount,
          skippedCount: imp.skippedCount,
          failedCount: imp.failedCount,
          lastError: imp.lastError,
        },
        createdAt: imp.createdAt,
      });
    }

    for (const op of bulkOps) {
      entries.push({
        id: `bulk-${op.id}`,
        sourceId: op.id,
        category: 'bulk',
        action: `Bulk User ${op.operationType.toUpperCase()}`,
        summary: `Targets ${op.totalTargets} · Succeeded ${op.succeededCount} · Skipped ${op.skippedCount} · Failed ${op.failedCount}`,
        actorId: op.createdBy,
        actorName: op.createdBy ? actorNameMap.get(op.createdBy) || 'School Admin' : 'School Admin',
        actorRole: 'school_admin',
        status: op.status,
        targetType: 'bulk_user_operation',
        targetCount: op.totalTargets,
        canRetry: op.operationType === 'delete' && op.failedCount > 0,
        retryKind: op.operationType === 'delete' ? 'bulk_delete' : undefined,
        details: {
          operationType: op.operationType,
          totalTargets: op.totalTargets,
          succeededCount: op.succeededCount,
          skippedCount: op.skippedCount,
          failedCount: op.failedCount,
          lastError: op.lastError,
        },
        createdAt: op.createdAt,
      });
    }

    for (const del of deletions) {
      entries.push({
        id: `del-${del.id}`,
        sourceId: del.id,
        category: 'deletions',
        action: `Permanent User Deletion (${del.targetRole})`,
        summary: `${del.targetName} (${del.status})`,
        actorId: del.requestedBy,
        actorName: del.requestedBy ? actorNameMap.get(del.requestedBy) || 'School Admin' : 'School Admin',
        actorRole: 'school_admin',
        status: del.status,
        targetType: 'user_deletion',
        targetCount: 1,
        details: {
          targetName: del.targetName,
          targetRole: del.targetRole,
          errorMessage: del.errorMessage,
          completedAt: del.completedAt,
        },
        createdAt: del.createdAt,
      });
    }

    for (const log of auditRows) {
      entries.push({
        id: `audit-${log.id}`,
        sourceId: log.id,
        category: 'audit',
        action: log.action,
        summary: `${log.targetType}${log.targetId ? ` (${log.targetId.slice(0, 8)})` : ''}`,
        actorId: log.actorId,
        actorName: log.actorId ? actorNameMap.get(log.actorId) || log.actorRole : log.actorRole,
        actorRole: log.actorRole,
        status: 'completed',
        targetType: log.targetType,
        targetCount: 1,
        details: scrubMetadata(log.metadata),
        createdAt: log.createdAt,
      });
    }

    entries.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const filtered = entries.filter((e) => {
      if (category !== 'all' && e.category !== category) return false;
      if (statusFilter !== 'all' && e.status.toLowerCase() !== statusFilter) return false;
      if (search) {
        const hay = `${e.action} ${e.summary} ${e.actorName || ''} ${e.actorRole} ${e.targetType}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const items = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

    return res.json({
      success: true,
      data: items,
      pagination: {
        page: safePage,
        pageSize,
        total,
        totalPages,
      },
    });
  } catch (err) {
    console.error('[Admin Operation History GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load operation history' });
  }
}

export async function previewSchoolUserDeletion(req: Request, res: Response) {
  const targetUserId = req.params['id'] as string;
  const schoolId = req.user!.schoolId;

  try {
    const preview = await userDeletionService.getDeletionPreview(targetUserId, req.user!.id, schoolId);
    return res.json({ success: true, data: preview });
  } catch (err) {
    if (err instanceof UserDeletionValidationError) {
      return res.status(400).json({ success: false, error: err.message });
    }
    if (err instanceof UserDeletionForbiddenError) {
      return res.status(403).json({ success: false, error: err.message });
    }
    if (err instanceof UserDeletionNotFoundError) {
      return res.status(404).json({ success: false, error: err.message });
    }
    console.error('[Admin User DELETE_PREVIEW]', err);
    return res.status(500).json({ success: false, error: 'Failed to inspect affected user data' });
  }
}

export async function listSchoolUserDeletions(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  try {
    const jobs = await userDeletionService.listDeletionJobs(schoolId);
    return res.json({ success: true, data: jobs });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to load deletion jobs' });
  }
}

export async function deleteSchoolUser(req: Request, res: Response) {
  const targetUserId = req.params['id'] as string;
  const schoolId = req.user!.schoolId;

  try {
    const job = await userDeletionService.executePermanentUserDeletion(
      targetUserId,
      req.user!.id,
      schoolId
    );
    return res.json({
      success: true,
      status: job.status,
      data: job,
      message: `${job.targetName} (${job.targetRole}) permanently deleted.`,
    });
  } catch (err) {
    if (err instanceof UserDeletionValidationError) {
      return res.status(400).json({ success: false, error: err.message });
    }
    if (err instanceof UserDeletionForbiddenError) {
      return res.status(403).json({ success: false, error: err.message });
    }
    if (err instanceof UserDeletionNotFoundError) {
      return res.status(404).json({ success: false, error: err.message });
    }
    const jobs = await userDeletionService.listDeletionJobs(schoolId);
    const failedJob = jobs.find((j) => j.targetUserId === targetUserId && j.status === 'failed');
    return res.status(500).json({
      success: false,
      status: failedJob?.status || 'failed',
      job: failedJob,
      error: err instanceof Error ? err.message : 'Permanent user deletion failed before completion',
    });
  }
}

// ── School-Scale Bulk Import & Templates ─────────────────────────────────────

export async function downloadImportTemplate(req: Request, res: Response) {
  const roleParam = (req.params['role'] as string || '').toLowerCase();
  if (roleParam !== 'students' && roleParam !== 'teachers' && roleParam !== 'student' && roleParam !== 'teacher') {
    return res.status(400).json({ success: false, error: 'Template role must be students or teachers.' });
  }
  const targetRole: BulkImportTargetRole = roleParam.startsWith('student') ? 'student' : 'teacher';
  const format = (typeof req.query.format === 'string' ? req.query.format : 'csv').toLowerCase();

  if (format === 'xlsx') {
    const buffer = await buildTemplateXlsx(targetRole);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="doubtsolver-${targetRole}s-template.xlsx"`
    );
    return res.send(buffer);
  }

  const csv = buildTemplateCsv(targetRole);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="doubtsolver-${targetRole}s-template.csv"`
  );
  return res.send(csv);
}

export async function previewUserImport(req: Request, res: Response) {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'Please select a .csv or .xlsx file.' });
  }
  const targetRoleRaw = typeof req.body?.targetRole === 'string' ? req.body.targetRole.toLowerCase() : 'student';
  if (targetRoleRaw !== 'student' && targetRoleRaw !== 'teacher') {
    return res.status(400).json({ success: false, error: 'targetRole must be student or teacher.' });
  }
  const duplicateModeRaw =
    typeof req.body?.duplicateMode === 'string' ? req.body.duplicateMode : 'skip_existing';
  const duplicateMode: BulkImportDuplicateMode = ['create_only', 'skip_existing', 'update_permitted'].includes(
    duplicateModeRaw
  )
    ? (duplicateModeRaw as BulkImportDuplicateMode)
    : 'skip_existing';

  const academicYear =
    typeof req.body?.academicYear === 'string' && req.body.academicYear.trim()
      ? req.body.academicYear.trim()
      : undefined;
  const idempotencyKey =
    typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
      ? req.body.idempotencyKey.trim()
      : undefined;

  try {
    const job = await createImportPreview({
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      targetRole: targetRoleRaw,
      fileName: req.file.originalname || 'import.csv',
      mimeType: req.file.mimetype,
      fileBuffer: req.file.buffer,
      duplicateMode,
      academicYear,
      idempotencyKey,
    });
    return res.status(201).json({ success: true, data: job });
  } catch (err) {
    if (err instanceof BulkImportError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    console.error('[Admin Import Preview]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to preview uploaded spreadsheet.' });
  }
}

export async function executeUserImport(req: Request, res: Response) {
  const jobId = req.params['jobId'] as string;
  if (!isDemoMode && !isUuid(jobId)) {
    return res.status(404).json({ success: false, error: 'Import job not found.' });
  }
  try {
    const duplicateMode = req.body?.duplicateMode as BulkImportDuplicateMode | undefined;
    const { job, idempotent } = await startImportExecution({
      jobId,
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      actorRole: req.user!.role,
      duplicateMode,
    });
    return res.status(idempotent ? 200 : 202).json({ success: true, data: job, idempotent });
  } catch (err) {
    if (err instanceof BulkImportError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    console.error('[Admin Import Execute]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to execute import job.' });
  }
}

export async function retryUserImportJob(req: Request, res: Response) {
  const jobId = req.params['jobId'] as string;
  if (!isDemoMode && !isUuid(jobId)) {
    return res.status(404).json({ success: false, error: 'Import job not found.' });
  }
  try {
    const job = await retryFailedImportRows({
      jobId,
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      actorRole: req.user!.role,
    });
    return res.status(202).json({ success: true, data: job });
  } catch (err) {
    if (err instanceof BulkImportError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to retry failed import rows.' });
  }
}

export async function listUserImportJobs(req: Request, res: Response) {
  try {
    const jobs = await listImportJobs(req.user!.schoolId, req.user!.id);
    return res.json({ success: true, data: jobs });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to load import jobs.' });
  }
}

export async function getUserImportJob(req: Request, res: Response) {
  const jobId = req.params['jobId'] as string;
  if (!isDemoMode && !isUuid(jobId)) {
    return res.status(404).json({ success: false, error: 'Import job not found.' });
  }
  try {
    const job = await getImportJobById(jobId, req.user!.schoolId, req.user!.id);
    if (!job) {
      return res.status(404).json({ success: false, error: 'Import job not found.' });
    }
    return res.json({ success: true, data: job });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch import job.' });
  }
}

export async function downloadUserImportErrorReport(req: Request, res: Response) {
  const jobId = req.params['jobId'] as string;
  if (!isDemoMode && !isUuid(jobId)) {
    return res.status(404).json({ success: false, error: 'Import job not found.' });
  }
  try {
    const csv = await buildImportErrorReportCsv(jobId, req.user!.schoolId);
    if (csv === null) {
      return res.status(404).json({ success: false, error: 'Import job not found.' });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="import-error-report-${jobId.slice(0, 8)}.csv"`
    );
    return res.send(csv);
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to build error report.' });
  }
}

export async function reissueUserImportCredentials(req: Request, res: Response) {
  const jobId = req.params['jobId'] as string;
  if (!isDemoMode && !isUuid(jobId)) {
    return res.status(404).json({ success: false, error: 'Import job not found.' });
  }
  try {
    const rawOffset = typeof req.body?.offset === 'number' ? req.body.offset : undefined;
    const rawLimit = typeof req.body?.limit === 'number' ? req.body.limit : undefined;
    const slip = await reissueCredentialsForImportJob({
      jobId,
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      actorRole: req.user!.role,
      offset: rawOffset,
      limit: rawLimit,
    });
    return res.json({ success: true, data: slip });
  } catch (err) {
    if (err instanceof BulkImportError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to reissue credentials.' });
  }
}

export async function revealCredentialSlip(req: Request, res: Response) {
  const slipId = req.params['slipId'] as string;
  const result = credentialSlipService.revealAndConsume({
    slipId,
    schoolId: req.user!.schoolId,
    adminId: req.user!.id,
  });
  if (result.status !== 'ok') {
    if (result.status === 'forbidden') {
      return res.status(403).json({
        success: false,
        error: 'Only the administrator who provisioned these accounts can view the one-time slip.',
      });
    }
    if (result.status === 'expired') {
      return res.status(410).json({
        success: false,
        error: 'Credential slip expired. Use Reissue Temporary Credentials to generate a fresh slip.',
      });
    }
    return res.status(404).json({
      success: false,
      error: 'Credential slip was already viewed or is no longer available.',
    });
  }

  await recordAuditLog({
    schoolId: req.user!.schoolId,
    actorId: req.user!.id,
    actorRole: req.user!.role,
    action: 'users.credential_slip.revealed',
    targetType: 'credential_slip',
    targetId: slipId,
    metadata: { count: result.slip.count },
  });

  res.setHeader('Cache-Control', 'no-store');
  return res.json({ success: true, data: result.slip });
}

// ── Bulk Selection, Disable/Enable, Bulk Delete & Synthetic Cleanup ──────────

export async function createUserSelectionSnapshot(req: Request, res: Response) {
  try {
    const summary = await createSelectionSnapshot({
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      mode: req.body.mode,
      userIds: req.body.userIds,
      excludeIds: req.body.excludeIds,
      filters: req.body.filters,
    });
    return res.status(201).json({ success: true, data: summary });
  } catch (err) {
    if (err instanceof BulkUserOpError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to create selection snapshot.' });
  }
}

export async function executeBulkUserStatus(req: Request, res: Response) {
  try {
    const job = await executeBulkStatusOperation({
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      actorRole: req.user!.role,
      action: req.body.action,
      snapshotId: req.body.snapshotId,
      userIds: req.body.userIds,
    });
    return res.json({ success: true, data: job });
  } catch (err) {
    if (err instanceof BulkUserOpError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to update selected accounts.' });
  }
}

export async function previewBulkUserDelete(req: Request, res: Response) {
  try {
    const preview = await previewBulkDelete({
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      snapshotId: req.body.snapshotId,
      userIds: req.body.userIds,
    });
    return res.json({ success: true, data: preview });
  } catch (err) {
    if (err instanceof BulkUserOpError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to preview bulk deletion.' });
  }
}

export async function executeBulkUserDelete(req: Request, res: Response) {
  try {
    const job = await startBulkDeleteOperation({
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      actorRole: req.user!.role,
      snapshotId: req.body.snapshotId,
      userIds: req.body.userIds,
      confirmPermanentDelete: req.body.confirmPermanentDelete,
      confirmText: req.body.confirmText,
    });
    return res.status(202).json({ success: true, data: job });
  } catch (err) {
    if (err instanceof BulkUserOpError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to start bulk deletion.' });
  }
}

export async function listBulkOperations(req: Request, res: Response) {
  try {
    const jobs = await listBulkOperationJobs(req.user!.schoolId);
    return res.json({ success: true, data: jobs });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to load bulk operation jobs.' });
  }
}

export async function getBulkOperation(req: Request, res: Response) {
  const jobId = req.params['jobId'] as string;
  if (!isDemoMode && !isUuid(jobId)) {
    return res.status(404).json({ success: false, error: 'Bulk operation job not found.' });
  }
  try {
    const job = await getBulkOperationJobById(jobId, req.user!.schoolId);
    if (!job) {
      return res.status(404).json({ success: false, error: 'Bulk operation job not found.' });
    }
    return res.json({ success: true, data: job });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch bulk operation job.' });
  }
}

export async function retryBulkOperation(req: Request, res: Response) {
  const jobId = req.params['jobId'] as string;
  if (!isDemoMode && !isUuid(jobId)) {
    return res.status(404).json({ success: false, error: 'Bulk operation job not found.' });
  }
  try {
    const job = await retryFailedBulkDelete({
      jobId,
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      actorRole: req.user!.role,
    });
    return res.status(202).json({ success: true, data: job });
  } catch (err) {
    if (err instanceof BulkUserOpError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to retry failed bulk deletions.' });
  }
}

export async function previewSyntheticAccounts(req: Request, res: Response) {
  try {
    const preview = await previewVerifiedSyntheticAccounts(req.user!.schoolId);
    return res.json({ success: true, data: preview });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to inspect synthetic accounts.' });
  }
}

export async function cleanupSyntheticAccounts(req: Request, res: Response) {
  try {
    const result = await cleanupVerifiedSyntheticAccounts({
      schoolId: req.user!.schoolId,
      adminId: req.user!.id,
      actorRole: req.user!.role,
      confirmSyntheticCleanup: req.body.confirmSyntheticCleanup,
    });
    return res.status(202).json({ success: true, data: result });
  } catch (err) {
    if (err instanceof BulkUserOpError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to start synthetic cleanup.' });
  }
}

export async function updateSchoolUserPermissions(req: Request, res: Response) {
  const targetUserId = req.params['id'] as string;
  const schoolId = req.user!.schoolId;
  const { isAcademicReviewer, allSubjectsAuthorized, assignedSubjects, assignedClasses } =
    req.body as {
      isAcademicReviewer?: boolean;
      allSubjectsAuthorized?: boolean;
      assignedSubjects?: string[];
      assignedClasses?: number[];
    };

  if (isDemoMode) {
    const user = demoStore.users.find((u) => u.id === targetUserId && u.schoolId === schoolId);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found in your school' });
    }
    if (user.role === 'platform_owner' || isSchoolAdminRole(user.role) || user.role !== 'teacher') {
      return res.status(403).json({
        success: false,
        error: 'Academic Reviewer / Subject assignments may only be updated on active teachers in your school.',
      });
    }
    const perms = new Set(user.permissions || []);
    if (isAcademicReviewer !== undefined) {
      user.isAcademicReviewer = isAcademicReviewer;
      if (isAcademicReviewer) perms.add('academic_reviewer');
      else perms.delete('academic_reviewer');
    }
    if (allSubjectsAuthorized !== undefined) {
      if (allSubjectsAuthorized) perms.add('all_subjects');
      else perms.delete('all_subjects');
    }
    user.permissions = Array.from(perms);
    if (assignedSubjects !== undefined) user.assignedSubjects = assignedSubjects;
    if (assignedClasses !== undefined) user.assignedClasses = assignedClasses;

    for (const m of demoStore.schoolMemberships) {
      if (m.userId === targetUserId && m.schoolId === schoolId) {
        m.permissions = [...user.permissions];
      }
    }

    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'user.academic_permissions.updated',
      targetType: 'user',
      targetId: targetUserId,
      metadata: {
        isAcademicReviewer: user.isAcademicReviewer,
        permissions: user.permissions,
        assignedSubjects: user.assignedSubjects,
        assignedClasses: user.assignedClasses,
      },
    });
    return res.json({ success: true, data: user });
  }

  if (!isUuid(targetUserId)) {
    return res.status(404).json({ success: false, error: 'User not found in your school' });
  }

  try {
    const { data: existing, error: fetchErr } = await supabase!
      .from('profiles')
      .select('id, role, school_id, permissions')
      .eq('id', targetUserId)
      .eq('school_id', schoolId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, error: 'User not found in your school' });
    }
    if (existing.role !== 'teacher') {
      return res.status(403).json({
        success: false,
        error: 'Academic Reviewer / Subject assignments may only be updated on active teachers.',
      });
    }

    const patch: Record<string, unknown> = {};
    const perms = new Set(
      Array.isArray(existing.permissions) ? (existing.permissions as string[]) : []
    );
    if (isAcademicReviewer !== undefined) {
      patch.is_academic_reviewer = isAcademicReviewer;
      if (isAcademicReviewer) perms.add('academic_reviewer');
      else perms.delete('academic_reviewer');
    }
    if (allSubjectsAuthorized !== undefined) {
      if (allSubjectsAuthorized) perms.add('all_subjects');
      else perms.delete('all_subjects');
    }
    if (isAcademicReviewer !== undefined || allSubjectsAuthorized !== undefined) {
      patch.permissions = Array.from(perms);
    }
    if (assignedSubjects !== undefined) patch.assigned_subjects = assignedSubjects;
    if (assignedClasses !== undefined) patch.assigned_classes = assignedClasses;

    const { data: updated, error: updErr } = await supabase!
      .from('profiles')
      .update(patch)
      .eq('id', targetUserId)
      .eq('school_id', schoolId)
      .select('*')
      .single();

    if (updErr || !updated) throw updErr || new Error('Failed to update teacher permissions');

    if (patch.permissions) {
      try {
        await supabase!
          .from('school_memberships')
          .update({ permissions: patch.permissions })
          .eq('user_id', targetUserId)
          .eq('school_id', schoolId);
      } catch { /* ignore if membership table missing pre-011 */ }
    }

    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'user.academic_permissions.updated',
      targetType: 'user',
      targetId: targetUserId,
      metadata: patch,
    });

    return res.json({ success: true, data: updated });
  } catch (err) {
    console.error('[Admin Permissions PATCH]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to update academic permissions' });
  }
}
