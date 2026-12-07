import { v4 as uuidv4 } from 'uuid';
import {
  CLASS_LEVELS,
  GSEB_CHAPTERS,
  SUBJECTS,
  extractAcademicStartYear,
  getDefaultAcademicYear,
  isSchoolAdminRole,
  type PlatformSchoolSummary,
  type SchoolAdminAssignment,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';
import { recordAuditLog } from './audit.service';
import { revokeUserTokensIssuedBefore } from './token-revocation.service';
import {
  credentialSlipService,
  generateStrongTemporaryPassword,
} from './credential-slip.service';
import {
  getPlatformAiSettings,
  getProviderKeyStatus,
  listProviderErrorEvents,
} from './platform-config.service';

export class PlatformOwnerError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PlatformOwnerError';
    this.statusCode = statusCode;
  }
}

function startOfUtcDayIso(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function startOfUtcWeekIso(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 7);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * Computes conservative, non-billing estimated token API cost range (USD) purely for
 * platform owner operational visibility (never presented as billing/revenue).
 */
function estimateOperatingApiCostUsd(promptTokens: number, completionTokens: number): number {
  // Approximate low-cost Flash-Lite reference blended rate: ~$0.10 / 1M input, ~$0.40 / 1M output
  const usd = (promptTokens / 1_000_000) * 0.1 + (completionTokens / 1_000_000) * 0.4;
  return Number(usd.toFixed(4));
}

async function fetchAggregatedUsageBySchool(startDay: string, startWeek: string): Promise<{
  bySchool: Map<
    string,
    { promptTokens: number; completionTokens: number; dailyTokens: number; todayQuestions: number }
  >;
  dailyAiRequests: number;
  weeklyAiRequests: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
}> {
  const bySchool = new Map<
    string,
    { promptTokens: number; completionTokens: number; dailyTokens: number; todayQuestions: number }
  >();
  let dailyAiRequests = 0;
  let weeklyAiRequests = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;

  if (isDemoMode) {
    for (const t of demoStore.tokenUsage) {
      const pt = t.promptTokens;
      const ct = t.completionTokens;
      totalPromptTokens += pt;
      totalCompletionTokens += ct;
      const cur = bySchool.get(t.schoolId) || {
        promptTokens: 0,
        completionTokens: 0,
        dailyTokens: 0,
        todayQuestions: 0,
      };
      cur.promptTokens += pt;
      cur.completionTokens += ct;
      if (t.createdAt >= startDay) {
        cur.dailyTokens += pt + ct;
        cur.todayQuestions += 1;
        dailyAiRequests += 1;
      }
      if (t.createdAt >= startWeek) weeklyAiRequests += 1;
      bySchool.set(t.schoolId, cur);
    }
    return { bySchool, dailyAiRequests, weeklyAiRequests, totalPromptTokens, totalCompletionTokens };
  }

  // Prefer Postgres DB-side aggregation RPC (Migration 012) to avoid loading large tables in memory
  const rpcRes = await supabase!.rpc('get_platform_school_usage_summary', {
    p_day_since: startDay,
    p_week_since: startWeek,
  });

  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    for (const row of rpcRes.data as Array<Record<string, unknown>>) {
      const sid = String(row.school_id || '');
      const pt = Number(row.prompt_tokens || 0);
      const ct = Number(row.completion_tokens || 0);
      const dt = Number(row.daily_tokens || 0);
      const tq = Number(row.today_questions || 0);
      const wq = Number(row.weekly_questions || 0);
      if (sid) {
        bySchool.set(sid, {
          promptTokens: pt,
          completionTokens: ct,
          dailyTokens: dt,
          todayQuestions: tq,
        });
      }
      totalPromptTokens += pt;
      totalCompletionTokens += ct;
      dailyAiRequests += tq;
      weeklyAiRequests += wq;
    }
    return { bySchool, dailyAiRequests, weeklyAiRequests, totalPromptTokens, totalCompletionTokens };
  }

  // Fallback paginated range sweep (no silent truncation at 20k rows)
  const PAGE = 2000;
  let offset = 0;
  while (true) {
    const { data, error } = await supabase!
      .from('token_usage')
      .select('school_id, prompt_tokens, completion_tokens, created_at')
      .order('created_at', { ascending: false })
      .range(offset, offset + PAGE - 1);
    if (error) {
      throw new PlatformOwnerError(
        `Failed to aggregate platform token usage: ${error.message}`,
        503
      );
    }
    const batch = (data || []) as Array<Record<string, unknown>>;
    for (const r of batch) {
      const sid = String(r.school_id || '');
      const pt = Number(r.prompt_tokens || 0);
      const ct = Number(r.completion_tokens || 0);
      const ca = String(r.created_at || '');
      totalPromptTokens += pt;
      totalCompletionTokens += ct;
      if (ca >= startDay) dailyAiRequests += 1;
      if (ca >= startWeek) weeklyAiRequests += 1;
      if (sid) {
        const cur = bySchool.get(sid) || {
          promptTokens: 0,
          completionTokens: 0,
          dailyTokens: 0,
          todayQuestions: 0,
        };
        cur.promptTokens += pt;
        cur.completionTokens += ct;
        if (ca >= startDay) {
          cur.dailyTokens += pt + ct;
          cur.todayQuestions += 1;
        }
        bySchool.set(sid, cur);
      }
    }
    if (batch.length < PAGE) break;
    offset += PAGE;
  }

  return { bySchool, dailyAiRequests, weeklyAiRequests, totalPromptTokens, totalCompletionTokens };
}

function buildDemoSchoolAdmins(schoolId: string): SchoolAdminAssignment[] {
  const result: SchoolAdminAssignment[] = [];
  const seen = new Set<string>();

  for (const u of demoStore.users) {
    if (u.schoolId === schoolId && isSchoolAdminRole(u.role)) {
      seen.add(u.id);
      result.push({
        userId: u.id,
        fullName: u.fullName,
        email: u.email,
        loginIdentifier: u.loginIdentifier || u.email,
        role: u.role === 'admin' ? 'school_admin' : u.role,
        isActive: u.isActive,
        assignedAt: u.createdAt,
        permissions: u.permissions || [],
      });
    }
  }

  for (const m of demoStore.schoolMemberships) {
    if (m.schoolId === schoolId && isSchoolAdminRole(m.role) && m.isActive && !seen.has(m.userId)) {
      const u = demoStore.users.find((usr) => usr.id === m.userId);
      if (u) {
        seen.add(u.id);
        result.push({
          userId: u.id,
          fullName: u.fullName,
          email: u.email,
          loginIdentifier: u.loginIdentifier || u.email,
          role: 'school_admin',
          isActive: u.isActive && m.isActive,
          assignedAt: u.createdAt,
          permissions: m.permissions || [],
        });
      }
    }
  }

  return result;
}

export async function listSchoolAdministrators(
  targetSchoolId: string
): Promise<SchoolAdminAssignment[]> {
  if (isDemoMode) {
    const exists = demoStore.schools.some((s) => s.id === targetSchoolId);
    if (!exists) throw new PlatformOwnerError('School not found.', 404);
    return buildDemoSchoolAdmins(targetSchoolId);
  }

  const { data: schoolRow, error: sErr } = await supabase!
    .from('schools')
    .select('id')
    .eq('id', targetSchoolId)
    .maybeSingle();
  if (sErr) throw sErr;
  if (!schoolRow) throw new PlatformOwnerError('School not found.', 404);

  const [profRes, memRes] = await Promise.all([
    supabase!
      .from('profiles')
      .select('id, full_name, email, login_identifier, role, is_active, created_at, permissions')
      .eq('school_id', targetSchoolId)
      .in('role', ['admin', 'school_admin']),
    supabase!
      .from('school_memberships')
      .select('user_id, role, permissions, is_active, created_at')
      .eq('school_id', targetSchoolId)
      .in('role', ['admin', 'school_admin'])
      .eq('is_active', true),
  ]);
  if (profRes.error) throw profRes.error;

  const admins = new Map<string, SchoolAdminAssignment>();
  for (const r of (profRes.data || []) as Array<Record<string, unknown>>) {
    const uid = String(r.id);
    admins.set(uid, {
      userId: uid,
      fullName: String(r.full_name || 'School Admin'),
      email: (r.email as string | null) ?? undefined,
      loginIdentifier:
        (r.login_identifier as string | null) || (r.email as string | null) || undefined,
      role: String(r.role) === 'admin' ? 'school_admin' : String(r.role),
      isActive: Boolean(r.is_active),
      assignedAt: String(r.created_at || new Date().toISOString()),
      permissions: Array.isArray(r.permissions) ? (r.permissions as string[]) : [],
    });
  }

  if (!memRes.error && Array.isArray(memRes.data)) {
    const extraIds = (memRes.data as Array<Record<string, unknown>>)
      .map((m) => String(m.user_id))
      .filter((uid) => !admins.has(uid));
    if (extraIds.length > 0) {
      const { data: extraProfs, error: epErr } = await supabase!
        .from('profiles')
        .select('id, full_name, email, login_identifier, is_active')
        .in('id', extraIds);
      if (epErr) throw epErr;
      const profById = new Map(
        ((extraProfs || []) as Array<Record<string, unknown>>).map((p) => [String(p.id), p])
      );
      for (const m of memRes.data as Array<Record<string, unknown>>) {
        const uid = String(m.user_id);
        if (admins.has(uid)) continue;
        const p = profById.get(uid);
        if (p) {
          admins.set(uid, {
            userId: uid,
            fullName: String(p.full_name || 'School Admin'),
            email: (p.email as string | null) ?? undefined,
            loginIdentifier:
              (p.login_identifier as string | null) || (p.email as string | null) || undefined,
            role: 'school_admin',
            isActive: Boolean(p.is_active) && Boolean(m.is_active),
            assignedAt: String(m.created_at || new Date().toISOString()),
            permissions: Array.isArray(m.permissions) ? (m.permissions as string[]) : [],
          });
        }
      }
    }
  }

  return Array.from(admins.values());
}

export async function listPlatformSchools(
  precomputedUsage?: Awaited<ReturnType<typeof fetchAggregatedUsageBySchool>>
): Promise<PlatformSchoolSummary[]> {
  const startDay = startOfUtcDayIso();
  const startWeek = startOfUtcWeekIso();
  const usageAgg = precomputedUsage || (await fetchAggregatedUsageBySchool(startDay, startWeek));

  if (isDemoMode) {
    return demoStore.schools.map((s) => {
      const schoolUsers = demoStore.users.filter((u) => u.schoolId === s.id);
      const admins = buildDemoSchoolAdmins(s.id);
      const uStat = usageAgg.bySchool.get(s.id) || {
        promptTokens: 0,
        completionTokens: 0,
        dailyTokens: 0,
        todayQuestions: 0,
      };
      return {
        id: s.id,
        name: s.name,
        board: s.board,
        medium: s.medium,
        schoolCode: s.schoolCode,
        academicYear: s.academicYear,
        status: s.status || 'active',
        suspendedReason: s.suspendedReason,
        suspendedAt: s.suspendedAt,
        aiPaused: Boolean(s.aiPaused),
        planTier: s.planTier || 'pilot_v1',
        licensedStudentLimit: s.licensedStudentLimit ?? 50,
        maxDailyQuotaTokens: s.maxDailyQuotaTokens ?? 500_000,
        dailyQuotaTokens: s.dailyQuotaTokens ?? 500_000,
        maxStudentDailyQuestions: s.maxStudentDailyQuestions ?? 60,
        maxStudentDailyImages: s.maxStudentDailyImages ?? 25,
        strictGroundedMode: Boolean(s.strictGroundedMode),
        featureFlags: s.featureFlags || {},
        subscriptionMeta: s.subscriptionMeta || {},
        studentCount: schoolUsers.filter((u) => u.role === 'student').length,
        activeStudentCount: schoolUsers.filter((u) => u.role === 'student' && u.isActive).length,
        teacherCount: schoolUsers.filter((u) => u.role === 'teacher').length,
        adminCount: admins.filter((a) => a.isActive).length,
        admins,
        approvedDocumentCount: demoStore.documents.filter(
          (d) =>
            d.schoolId === s.id &&
            d.approvalStatus === 'approved' &&
            d.processingStatus === 'indexed'
        ).length,
        dailyTokensUsed: uStat.dailyTokens,
        totalTokensUsed: uStat.promptTokens + uStat.completionTokens,
        todayQuestionsCount: uStat.todayQuestions,
        createdAt: s.createdAt,
      };
    });
  }

  const { data: schoolRows, error } = await supabase!
    .from('schools')
    .select('*')
    .order('created_at', { ascending: true });
  if (error) throw error;

  // Compute accurate DB-side counts per school (never silent row-limited memory sums)
  const results = await Promise.all(
    ((schoolRows || []) as Array<Record<string, unknown>>).map(async (s) => {
      const sid = String(s.id);
      const [
        totalStudRes,
        activeStudRes,
        teacherRes,
        approvedDocRes,
        admins,
      ] = await Promise.all([
        supabase!
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .eq('school_id', sid)
          .eq('role', 'student'),
        supabase!
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .eq('school_id', sid)
          .eq('role', 'student')
          .eq('is_active', true),
        supabase!
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .eq('school_id', sid)
          .eq('role', 'teacher'),
        supabase!
          .from('learning_documents')
          .select('id', { count: 'exact', head: true })
          .eq('school_id', sid)
          .eq('approval_status', 'approved')
          .eq('processing_status', 'indexed'),
        listSchoolAdministrators(sid),
      ]);

      const countErr =
        totalStudRes.error || activeStudRes.error || teacherRes.error || approvedDocRes.error;
      if (countErr) {
        throw new PlatformOwnerError(
          `Failed to load exact school metrics: ${countErr.message}`,
          503
        );
      }

      const uStat = usageAgg.bySchool.get(sid) || {
        promptTokens: 0,
        completionTokens: 0,
        dailyTokens: 0,
        todayQuestions: 0,
      };

      return {
        id: sid,
        name: String(s.name),
        board: (s.board as string) || 'GSEB',
        medium: (s.medium as string) || 'English',
        schoolCode: (s.school_code as string | null) ?? undefined,
        academicYear: (s.academic_year as string) || getDefaultAcademicYear(),
        status: ((s.status as string) || 'active') as 'active' | 'suspended' | 'onboarding',
        suspendedReason: (s.suspended_reason as string | null) ?? undefined,
        suspendedAt: (s.suspended_at as string | null) ?? undefined,
        aiPaused: Boolean(s.ai_paused),
        planTier: ((s.plan_tier as string) || 'pilot_v1') as 'pilot_v1' | 'standard' | 'enterprise',
        licensedStudentLimit:
          typeof s.licensed_student_limit === 'number' ? s.licensed_student_limit : 50,
        maxDailyQuotaTokens:
          typeof s.max_daily_quota_tokens === 'number' ? s.max_daily_quota_tokens : 500_000,
        dailyQuotaTokens: typeof s.daily_quota_tokens === 'number' ? s.daily_quota_tokens : 500_000,
        maxStudentDailyQuestions:
          typeof s.max_student_daily_questions === 'number' ? s.max_student_daily_questions : 60,
        maxStudentDailyImages:
          typeof s.max_student_daily_images === 'number' ? s.max_student_daily_images : 25,
        strictGroundedMode: Boolean(s.strict_grounded_mode),
        featureFlags:
          s.feature_flags && typeof s.feature_flags === 'object'
            ? (s.feature_flags as Record<string, boolean>)
            : {},
        subscriptionMeta:
          s.subscription_meta && typeof s.subscription_meta === 'object'
            ? (s.subscription_meta as Record<string, unknown>)
            : {},
        studentCount: totalStudRes.count ?? 0,
        activeStudentCount: activeStudRes.count ?? 0,
        teacherCount: teacherRes.count ?? 0,
        adminCount: admins.filter((a) => a.isActive).length,
        admins,
        approvedDocumentCount: approvedDocRes.count ?? 0,
        dailyTokensUsed: uStat.dailyTokens,
        totalTokensUsed: uStat.promptTokens + uStat.completionTokens,
        todayQuestionsCount: uStat.todayQuestions,
        createdAt: String(s.created_at),
      };
    })
  );

  return results;
}

export async function getPlatformOverviewData() {
  const startDay = startOfUtcDayIso();
  const startWeek = startOfUtcWeekIso();
  const usageAgg = await fetchAggregatedUsageBySchool(startDay, startWeek);
  const [schools, aiConfig, recentErrors] = await Promise.all([
    listPlatformSchools(usageAgg),
    getPlatformAiSettings(),
    listProviderErrorEvents(25),
  ]);

  const { dailyAiRequests, weeklyAiRequests, totalPromptTokens, totalCompletionTokens } = usageAgg;

  return {
    summary: {
      totalSchools: schools.length,
      activeSchools: schools.filter((s) => s.status === 'active').length,
      suspendedSchools: schools.filter((s) => s.status === 'suspended').length,
      onboardingSchools: schools.filter((s) => s.status === 'onboarding').length,
      totalRegisteredStudents: schools.reduce((a, s) => a + s.studentCount, 0),
      totalActiveStudents: schools.reduce((a, s) => a + s.activeStudentCount, 0),
      totalTeachers: schools.reduce((a, s) => a + s.teacherCount, 0),
      dailyAiRequests,
      weeklyAiRequests,
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens: totalPromptTokens + totalCompletionTokens,
      estimatedOperatingApiCostUsd: estimateOperatingApiCostUsd(
        totalPromptTokens,
        totalCompletionTokens
      ),
      costNote:
        'Approximate LLM API token cost estimate only; billing & invoicing are disabled in Pilot V1.',
      recentProviderErrorsCount: recentErrors.length,
    },
    aiSettings: aiConfig,
    providerKeyStatus: getProviderKeyStatus(),
    schools,
  };
}

export async function registerSchoolByOwner(params: {
  actorId: string;
  actorSchoolId: string;
  name: string;
  board?: string;
  medium?: 'English' | 'Gujarati' | 'Hindi';
  schoolCode?: string;
  academicYear?: string;
  planTier?: 'pilot_v1' | 'standard' | 'enterprise';
  licensedStudentLimit?: number;
  maxDailyQuotaTokens?: number;
  maxStudentDailyQuestions?: number;
  maxStudentDailyImages?: number;
  initialAdminEmail?: string;
  initialAdminName?: string;
}): Promise<{
  school: PlatformSchoolSummary;
  initialAdminSlip?: {
    slipId: string;
    expiresAt: string;
    email: string;
    userId: string;
  };
}> {
  const globalAi = await getPlatformAiSettings();
  const cleanName = params.name.trim();
  const cappedSchoolQuota = Math.min(
    params.maxDailyQuotaTokens ?? 500_000,
    globalAi.globalDailySchoolTokenCeiling
  );
  const academicYear = params.academicYear?.trim() || getDefaultAcademicYear();
  const now = new Date().toISOString();

  if (isDemoMode) {
    if (demoStore.schools.some((s) => s.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new PlatformOwnerError('A school with this name is already registered.', 409);
    }
    const newSchoolId = uuidv4();
    const createdSchool = {
      id: newSchoolId,
      name: cleanName,
      board: params.board?.trim() || 'GSEB',
      medium: params.medium || 'English',
      schoolCode: params.schoolCode?.trim().toUpperCase() || undefined,
      academicYear,
      strictGroundedMode: false,
      allowedClasses: [11, 12] as Array<11 | 12>,
      activeSubjects: [...SUBJECTS],
      dailyQuotaTokens: cappedSchoolQuota,
      status: 'active' as const,
      aiPaused: false,
      planTier: params.planTier || ('pilot_v1' as const),
      licensedStudentLimit: params.licensedStudentLimit ?? 50,
      maxDailyQuotaTokens: cappedSchoolQuota,
      maxStudentDailyQuestions: Math.min(
        params.maxStudentDailyQuestions ?? 60,
        globalAi.globalDailyStudentQuestionCeiling
      ),
      maxStudentDailyImages: Math.min(
        params.maxStudentDailyImages ?? 25,
        globalAi.globalDailyStudentImageCeiling
      ),
      featureFlags: {
        imageQuestionsEnabled: true,
        bulkImportEnabled: true,
        figureRagEnabled: true,
      },
      subscriptionMeta: { pilotV1: true },
      createdAt: now,
    };
    demoStore.schools.push(createdSchool);

    for (const cls of CLASS_LEVELS as readonly (11 | 12)[]) {
      for (const subj of SUBJECTS) {
        demoStore.subjects.push({
          id: `${newSchoolId}-${subj.toLowerCase()}-${cls}`,
          schoolId: newSchoolId,
          name: subj,
          classLevel: cls,
          isActive: true,
        });
      }
    }

    let initialAdminSlip:
      | { slipId: string; expiresAt: string; email: string; userId: string }
      | undefined;

    if (params.initialAdminEmail && params.initialAdminName) {
      const assigned = await assignOrCreateSchoolAdmin({
        actorId: params.actorId,
        actorSchoolId: params.actorSchoolId,
        targetSchoolId: newSchoolId,
        email: params.initialAdminEmail,
        fullName: params.initialAdminName,
      });
      if (assigned.slipId && assigned.expiresAt) {
        initialAdminSlip = {
          slipId: assigned.slipId,
          expiresAt: assigned.expiresAt,
          email: assigned.admin.email,
          userId: assigned.admin.id,
        };
      }
    }

    await recordAuditLog({
      schoolId: newSchoolId,
      actorId: params.actorId,
      actorRole: 'platform_owner',
      action: 'platform.school.registered',
      targetType: 'school',
      targetId: newSchoolId,
      metadata: { name: cleanName, planTier: createdSchool.planTier },
    });

    const list = await listPlatformSchools();
    return {
      school: list.find((s) => s.id === newSchoolId)!,
      initialAdminSlip,
    };
  }

  const { data: schoolRow, error: insErr } = await supabase!
    .from('schools')
    .insert({
      name: cleanName,
      board: params.board?.trim() || 'GSEB',
      medium: params.medium || 'English',
      school_code: params.schoolCode?.trim().toUpperCase() || null,
      academic_year: academicYear,
      status: 'active',
      ai_paused: false,
      plan_tier: params.planTier || 'pilot_v1',
      licensed_student_limit: params.licensedStudentLimit ?? 50,
      max_daily_quota_tokens: cappedSchoolQuota,
      daily_quota_tokens: cappedSchoolQuota,
      max_student_daily_questions: Math.min(
        params.maxStudentDailyQuestions ?? 60,
        globalAi.globalDailyStudentQuestionCeiling
      ),
      max_student_daily_images: Math.min(
        params.maxStudentDailyImages ?? 25,
        globalAi.globalDailyStudentImageCeiling
      ),
    })
    .select('*')
    .single();
  if (insErr || !schoolRow) throw insErr || new Error('Failed to register school');
  const newSchoolId = String(schoolRow.id);

  // Seed Class 11 & 12 Science subjects + chapters cleanly
  for (const cls of CLASS_LEVELS as readonly (11 | 12)[]) {
    for (const subjName of SUBJECTS) {
      const { data: subRow } = await supabase!
        .from('subjects')
        .insert({ school_id: newSchoolId, name: subjName, class_level: cls, is_active: true })
        .select('id')
        .single();
      if (subRow) {
        const chaps = GSEB_CHAPTERS[subjName]?.[cls] || [];
        if (chaps.length > 0) {
          const syllabusYr = extractAcademicStartYear(academicYear);
          await supabase!.from('chapters').insert(
            chaps.map((chName, idx) => ({
              subject_id: subRow.id,
              name: chName,
              chapter_number: idx + 1,
              syllabus_year: syllabusYr,
            }))
          );
        }
      }
    }
  }

  let initialAdminSlip:
    | { slipId: string; expiresAt: string; email: string; userId: string }
    | undefined;
  if (params.initialAdminEmail && params.initialAdminName) {
    const assigned = await assignOrCreateSchoolAdmin({
      actorId: params.actorId,
      actorSchoolId: params.actorSchoolId,
      targetSchoolId: newSchoolId,
      email: params.initialAdminEmail,
      fullName: params.initialAdminName,
    });
    if (assigned.slipId && assigned.expiresAt) {
      initialAdminSlip = {
        slipId: assigned.slipId,
        expiresAt: assigned.expiresAt,
        email: assigned.admin.email,
        userId: assigned.admin.id,
      };
    }
  }

  await recordAuditLog({
    schoolId: newSchoolId,
    actorId: params.actorId,
    actorRole: 'platform_owner',
    action: 'platform.school.registered',
    targetType: 'school',
    targetId: newSchoolId,
    metadata: { name: cleanName, planTier: params.planTier || 'pilot_v1' },
  });

  const list = await listPlatformSchools();
  return {
    school: list.find((s) => s.id === newSchoolId)!,
    initialAdminSlip,
  };
}

export async function updateSchoolGovernanceByOwner(params: {
  actorId: string;
  targetSchoolId: string;
  status?: 'active' | 'suspended' | 'onboarding';
  suspendedReason?: string;
  aiPaused?: boolean;
  planTier?: 'pilot_v1' | 'standard' | 'enterprise';
  licensedStudentLimit?: number;
  maxDailyQuotaTokens?: number;
  dailyQuotaTokens?: number;
  maxStudentDailyQuestions?: number;
  maxStudentDailyImages?: number;
  featureFlags?: Record<string, boolean>;
  subscriptionMeta?: Record<string, unknown>;
}): Promise<PlatformSchoolSummary> {
  const globalAi = await getPlatformAiSettings();
  const now = new Date().toISOString();

  if (isDemoMode) {
    const school = demoStore.schools.find((s) => s.id === params.targetSchoolId);
    if (!school) throw new PlatformOwnerError('School not found.', 404);
    if (params.status !== undefined) {
      school.status = params.status;
      school.suspendedAt = params.status === 'suspended' ? now : undefined;
      school.suspendedReason =
        params.status === 'suspended'
          ? params.suspendedReason?.trim() || 'Suspended by platform owner'
          : undefined;
    }
    if (params.aiPaused !== undefined) school.aiPaused = params.aiPaused;
    if (params.planTier !== undefined) school.planTier = params.planTier;
    if (params.licensedStudentLimit !== undefined) {
      school.licensedStudentLimit = params.licensedStudentLimit;
    }
    if (params.maxDailyQuotaTokens !== undefined) {
      school.maxDailyQuotaTokens = Math.min(
        params.maxDailyQuotaTokens,
        globalAi.globalDailySchoolTokenCeiling
      );
      if (school.dailyQuotaTokens > school.maxDailyQuotaTokens) {
        school.dailyQuotaTokens = school.maxDailyQuotaTokens;
      }
    }
    if (params.dailyQuotaTokens !== undefined) {
      school.dailyQuotaTokens = Math.min(params.dailyQuotaTokens, school.maxDailyQuotaTokens);
    }
    if (params.maxStudentDailyQuestions !== undefined) {
      school.maxStudentDailyQuestions = Math.min(
        params.maxStudentDailyQuestions,
        globalAi.globalDailyStudentQuestionCeiling
      );
    }
    if (params.maxStudentDailyImages !== undefined) {
      school.maxStudentDailyImages = Math.min(
        params.maxStudentDailyImages,
        globalAi.globalDailyStudentImageCeiling
      );
    }
    if (params.featureFlags) {
      school.featureFlags = { ...school.featureFlags, ...params.featureFlags };
    }
    if (params.subscriptionMeta) {
      school.subscriptionMeta = { ...school.subscriptionMeta, ...params.subscriptionMeta };
    }

    await recordAuditLog({
      schoolId: school.id,
      actorId: params.actorId,
      actorRole: 'platform_owner',
      action: 'platform.school.updated',
      targetType: 'school',
      targetId: school.id,
      metadata: {
        status: school.status,
        aiPaused: school.aiPaused,
        maxDailyQuotaTokens: school.maxDailyQuotaTokens,
      },
    });

    const list = await listPlatformSchools();
    return list.find((s) => s.id === school.id)!;
  }

  const { data: existing } = await supabase!
    .from('schools')
    .select('*')
    .eq('id', params.targetSchoolId)
    .maybeSingle();
  if (!existing) throw new PlatformOwnerError('School not found.', 404);

  const rec = existing as Record<string, unknown>;
  const currentMax =
    typeof rec.max_daily_quota_tokens === 'number' ? rec.max_daily_quota_tokens : 500_000;
  const nextMax =
    params.maxDailyQuotaTokens !== undefined
      ? Math.min(params.maxDailyQuotaTokens, globalAi.globalDailySchoolTokenCeiling)
      : currentMax;

  const currentDaily = typeof rec.daily_quota_tokens === 'number' ? rec.daily_quota_tokens : 500_000;
  const nextDaily = Math.min(params.dailyQuotaTokens ?? currentDaily, nextMax);

  const patch: Record<string, unknown> = {
    updated_at: now,
    max_daily_quota_tokens: nextMax,
    daily_quota_tokens: nextDaily,
  };
  if (params.status !== undefined) {
    patch.status = params.status;
    patch.suspended_at = params.status === 'suspended' ? now : null;
    patch.suspended_reason =
      params.status === 'suspended'
        ? params.suspendedReason?.trim() || 'Suspended by platform owner'
        : null;
  }
  if (params.aiPaused !== undefined) patch.ai_paused = params.aiPaused;
  if (params.planTier !== undefined) patch.plan_tier = params.planTier;
  if (params.licensedStudentLimit !== undefined) {
    patch.licensed_student_limit = params.licensedStudentLimit;
  }
  if (params.maxStudentDailyQuestions !== undefined) {
    patch.max_student_daily_questions = Math.min(
      params.maxStudentDailyQuestions,
      globalAi.globalDailyStudentQuestionCeiling
    );
  }
  if (params.maxStudentDailyImages !== undefined) {
    patch.max_student_daily_images = Math.min(
      params.maxStudentDailyImages,
      globalAi.globalDailyStudentImageCeiling
    );
  }
  if (params.featureFlags) {
    patch.feature_flags = {
      ...((rec.feature_flags as Record<string, boolean> | null) || {}),
      ...params.featureFlags,
    };
  }
  if (params.subscriptionMeta) {
    patch.subscription_meta = {
      ...((rec.subscription_meta as Record<string, unknown> | null) || {}),
      ...params.subscriptionMeta,
    };
  }

  const { error: updErr } = await supabase!
    .from('schools')
    .update(patch)
    .eq('id', params.targetSchoolId);
  if (updErr) throw updErr;

  await recordAuditLog({
    schoolId: params.targetSchoolId,
    actorId: params.actorId,
    actorRole: 'platform_owner',
    action: 'platform.school.updated',
    targetType: 'school',
    targetId: params.targetSchoolId,
    metadata: patch,
  });

  const list = await listPlatformSchools();
  return list.find((s) => s.id === params.targetSchoolId)!;
}

export async function assignOrCreateSchoolAdmin(params: {
  actorId: string;
  actorSchoolId: string;
  targetSchoolId: string;
  email: string;
  fullName: string;
}): Promise<{
  admin: { id: string; email: string; fullName: string; role: string; schoolId: string };
  slipId?: string;
  expiresAt?: string;
}> {
  const emailLower = params.email.trim().toLowerCase();
  const cleanName = params.fullName.trim();

  if (isDemoMode) {
    const school = demoStore.schools.find((s) => s.id === params.targetSchoolId);
    if (!school) throw new PlatformOwnerError('Target school not found.', 404);

    const existing = demoStore.users.find((u) => u.email.toLowerCase() === emailLower);
    if (existing) {
      if (existing.role === 'platform_owner') {
        throw new PlatformOwnerError('Platform owner account cannot be reassigned as school admin.', 403);
      }
      if (existing.schoolId !== params.targetSchoolId) {
        if (existing.role === 'student') {
          throw new PlatformOwnerError(
            'Student accounts from another school cannot be reassigned as school administrators.',
            409
          );
        }
        // Preserve primary school association and grant explicit multi-school membership instead of corrupting primary profile
        const existingMem = demoStore.schoolMemberships.find(
          (m) => m.userId === existing.id && m.schoolId === params.targetSchoolId
        );
        if (existingMem) {
          existingMem.role = 'school_admin';
          existingMem.isActive = true;
        } else {
          demoStore.schoolMemberships.push({
            userId: existing.id,
            schoolId: params.targetSchoolId,
            role: 'school_admin',
            permissions: [],
            isActive: true,
          });
        }
      } else {
        existing.role = 'school_admin';
        existing.isActive = true;
        const existingMem = demoStore.schoolMemberships.find(
          (m) => m.userId === existing.id && m.schoolId === params.targetSchoolId
        );
        if (existingMem) {
          existingMem.role = 'school_admin';
          existingMem.isActive = true;
        }
      }
      await recordAuditLog({
        schoolId: params.targetSchoolId,
        actorId: params.actorId,
        actorRole: 'platform_owner',
        action: 'platform.school_admin.assigned',
        targetType: 'user',
        targetId: existing.id,
        metadata: { email: emailLower, preservedPrimarySchool: existing.schoolId !== params.targetSchoolId },
      });
      return {
        admin: {
          id: existing.id,
          email: existing.email,
          fullName: existing.fullName,
          role: 'school_admin',
          schoolId: params.targetSchoolId,
        },
      };
    }

    const newId = uuidv4();
    const tempPwd = generateStrongTemporaryPassword();
    demoStore.demoPasswords.set(newId, tempPwd);
    const created = {
      id: newId,
      schoolId: params.targetSchoolId,
      email: emailLower,
      fullName: cleanName,
      role: 'school_admin' as const,
      mustChangePassword: true,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    demoStore.users.push(created);
    demoStore.schoolMemberships.push({
      userId: newId,
      schoolId: params.targetSchoolId,
      role: 'school_admin',
      permissions: [],
      isActive: true,
    });
    const slip = credentialSlipService.appendToSlip({
      schoolId: params.actorSchoolId,
      adminId: params.actorId,
      newEntries: [
        {
          userId: newId,
          fullName: cleanName,
          role: 'school_admin',
          loginIdentifier: emailLower,
          authEmail: emailLower,
          temporaryPassword: tempPwd,
          mustChangePassword: true,
        },
      ],
    });
    await recordAuditLog({
      schoolId: params.targetSchoolId,
      actorId: params.actorId,
      actorRole: 'platform_owner',
      action: 'platform.school_admin.provisioned',
      targetType: 'user',
      targetId: newId,
      metadata: { email: emailLower },
    });
    return {
      admin: {
        id: newId,
        email: emailLower,
        fullName: cleanName,
        role: 'school_admin',
        schoolId: params.targetSchoolId,
      },
      slipId: slip?.slipId,
      expiresAt: slip?.expiresAt,
    };
  }

  // Real Supabase provisioning / promotion scoped safely
  const { data: school } = await supabase!
    .from('schools')
    .select('id')
    .eq('id', params.targetSchoolId)
    .maybeSingle();
  if (!school) throw new PlatformOwnerError('Target school not found.', 404);

  const { data: existingProf } = await supabase!
    .from('profiles')
    .select('id, role, school_id, full_name, email')
    .ilike('email', emailLower)
    .maybeSingle();

  if (existingProf) {
    if (existingProf.role === 'platform_owner') {
      throw new PlatformOwnerError('Platform owner account cannot be reassigned.', 403);
    }
    const existingSchoolId = String(existingProf.school_id || '');
    if (existingSchoolId && existingSchoolId !== params.targetSchoolId) {
      if (existingProf.role === 'student') {
        throw new PlatformOwnerError(
          'Student accounts from another school cannot be reassigned as administrators.',
          409
        );
      }
      // Preserve primary school profile and create an explicit multi-school membership instead of corrupting primary association
      const { error: memErr } = await supabase!.from('school_memberships').upsert(
        {
          user_id: existingProf.id,
          school_id: params.targetSchoolId,
          role: 'school_admin',
          is_active: true,
        },
        { onConflict: 'user_id,school_id' }
      );
      if (memErr) throw memErr;
    } else {
      const { error: updErr } = await supabase!
        .from('profiles')
        .update({ role: 'school_admin', school_id: params.targetSchoolId, is_active: true })
        .eq('id', existingProf.id);
      if (updErr) throw updErr;
      await supabase!.from('school_memberships').upsert(
        {
          user_id: existingProf.id,
          school_id: params.targetSchoolId,
          role: 'school_admin',
          is_active: true,
        },
        { onConflict: 'user_id,school_id' }
      );
    }
    await recordAuditLog({
      schoolId: params.targetSchoolId,
      actorId: params.actorId,
      actorRole: 'platform_owner',
      action: 'platform.school_admin.assigned',
      targetType: 'user',
      targetId: String(existingProf.id),
      metadata: {
        email: emailLower,
        preservedPrimarySchool: Boolean(existingSchoolId && existingSchoolId !== params.targetSchoolId),
      },
    });
    return {
      admin: {
        id: String(existingProf.id),
        email: emailLower,
        fullName: String(existingProf.full_name),
        role: 'school_admin',
        schoolId: params.targetSchoolId,
      },
    };
  }

  const tempPwd = generateStrongTemporaryPassword();
  const { data: authRes, error: authErr } = await supabase!.auth.admin.createUser({
    email: emailLower,
    password: tempPwd,
    email_confirm: true,
    user_metadata: { full_name: cleanName, role: 'school_admin', school_id: params.targetSchoolId },
  });
  if (authErr || !authRes.user) {
    throw new PlatformOwnerError(authErr?.message || 'Failed to create school admin auth account', 400);
  }

  const newId = authRes.user.id;
  const { error: profErr } = await supabase!.from('profiles').insert({
    id: newId,
    school_id: params.targetSchoolId,
    role: 'school_admin',
    full_name: cleanName,
    email: emailLower,
    must_change_password: true,
    is_active: true,
  });
  if (profErr) {
    await supabase!.auth.admin.deleteUser(newId);
    throw profErr;
  }

  await supabase!.from('school_memberships').upsert(
    {
      user_id: newId,
      school_id: params.targetSchoolId,
      role: 'school_admin',
      is_active: true,
    },
    { onConflict: 'user_id,school_id' }
  );

  const slip = credentialSlipService.appendToSlip({
    schoolId: params.actorSchoolId,
    adminId: params.actorId,
    newEntries: [
      {
        userId: newId,
        fullName: cleanName,
        role: 'school_admin',
        loginIdentifier: emailLower,
        authEmail: emailLower,
        temporaryPassword: tempPwd,
        mustChangePassword: true,
      },
    ],
  });

  await recordAuditLog({
    schoolId: params.targetSchoolId,
    actorId: params.actorId,
    actorRole: 'platform_owner',
    action: 'platform.school_admin.provisioned',
    targetType: 'user',
    targetId: newId,
    metadata: { email: emailLower },
  });

  return {
    admin: {
      id: newId,
      email: emailLower,
      fullName: cleanName,
      role: 'school_admin',
      schoolId: params.targetSchoolId,
    },
    slipId: slip?.slipId,
    expiresAt: slip?.expiresAt,
  };
}

export async function revokeSchoolAdminByOwner(params: {
  actorId: string;
  targetSchoolId: string;
  targetUserId: string;
}): Promise<void> {
  if (isDemoMode) {
    const admins = buildDemoSchoolAdmins(params.targetSchoolId);
    const targetAdmin = admins.find((a) => a.userId === params.targetUserId);
    const rawUser = demoStore.users.find((u) => u.id === params.targetUserId);
    if (!targetAdmin && !(rawUser && rawUser.schoolId === params.targetSchoolId)) {
      throw new PlatformOwnerError('School admin not found.', 404);
    }
    if (rawUser?.role === 'platform_owner') {
      throw new PlatformOwnerError('Cannot revoke platform owner.', 403);
    }
    if (!targetAdmin) {
      throw new PlatformOwnerError('User does not hold administrator privileges in this school.', 400);
    }
    const activeAdmins = admins.filter((a) => a.isActive);
    if (activeAdmins.length <= 1 && targetAdmin.isActive) {
      throw new PlatformOwnerError(
        'Cannot revoke the last active school administrator of a school.',
        409
      );
    }
    if (rawUser && rawUser.schoolId === params.targetSchoolId && isSchoolAdminRole(rawUser.role)) {
      rawUser.role = 'teacher';
    }
    for (const m of demoStore.schoolMemberships) {
      if (m.userId === params.targetUserId && m.schoolId === params.targetSchoolId) {
        if (rawUser && rawUser.schoolId !== params.targetSchoolId) {
          m.isActive = false;
        } else {
          m.role = 'teacher';
        }
      }
    }
    revokeUserTokensIssuedBefore(params.targetUserId);
    await recordAuditLog({
      schoolId: params.targetSchoolId,
      actorId: params.actorId,
      actorRole: 'platform_owner',
      action: 'platform.school_admin.revoked',
      targetType: 'user',
      targetId: params.targetUserId,
    });
    return;
  }

  const admins = await listSchoolAdministrators(params.targetSchoolId);
  const targetAdmin = admins.find((a) => a.userId === params.targetUserId);
  if (!targetAdmin) throw new PlatformOwnerError('School admin not found.', 404);

  const { data: user } = await supabase!
    .from('profiles')
    .select('id, role, school_id')
    .eq('id', params.targetUserId)
    .maybeSingle();
  if (user?.role === 'platform_owner') {
    throw new PlatformOwnerError('Cannot revoke platform owner.', 403);
  }

  const activeAdmins = admins.filter((a) => a.isActive);
  if (activeAdmins.length <= 1 && targetAdmin.isActive) {
    throw new PlatformOwnerError(
      'Cannot revoke the last active school administrator of a school.',
      409
    );
  }

  if (user && String(user.school_id) === params.targetSchoolId) {
    await supabase!
      .from('profiles')
      .update({ role: 'teacher' })
      .eq('id', params.targetUserId)
      .eq('school_id', params.targetSchoolId);
    await supabase!
      .from('school_memberships')
      .update({ role: 'teacher' })
      .eq('user_id', params.targetUserId)
      .eq('school_id', params.targetSchoolId);
  } else {
    await supabase!
      .from('school_memberships')
      .update({ is_active: false })
      .eq('user_id', params.targetUserId)
      .eq('school_id', params.targetSchoolId);
  }
  revokeUserTokensIssuedBefore(params.targetUserId);

  await recordAuditLog({
    schoolId: params.targetSchoolId,
    actorId: params.actorId,
    actorRole: 'platform_owner',
    action: 'platform.school_admin.revoked',
    targetType: 'user',
    targetId: params.targetUserId,
  });
}

export async function replaceSchoolAdminByOwner(params: {
  actorId: string;
  actorSchoolId: string;
  targetSchoolId: string;
  previousUserId: string;
  replacementEmail: string;
  replacementFullName: string;
}) {
  const assigned = await assignOrCreateSchoolAdmin({
    actorId: params.actorId,
    actorSchoolId: params.actorSchoolId,
    targetSchoolId: params.targetSchoolId,
    email: params.replacementEmail,
    fullName: params.replacementFullName,
  });

  if (assigned.admin.id !== params.previousUserId) {
    await revokeSchoolAdminByOwner({
      actorId: params.actorId,
      targetSchoolId: params.targetSchoolId,
      targetUserId: params.previousUserId,
    });
  }

  await recordAuditLog({
    schoolId: params.targetSchoolId,
    actorId: params.actorId,
    actorRole: 'platform_owner',
    action: 'platform.school_admin.replaced',
    targetType: 'user',
    targetId: assigned.admin.id,
    metadata: { previousUserId: params.previousUserId, replacementEmail: assigned.admin.email },
  });

  return assigned;
}

export async function getPlatformHealthSummary() {
  const [recentErrors, schools] = await Promise.all([
    listProviderErrorEvents(40),
    listPlatformSchools(),
  ]);

  let failedDocsCount = 0;
  let needsOcrDocsCount = 0;
  let failedImportsCount = 0;
  let failedBulkOpsCount = 0;
  let dbHealthy = true;

  if (isDemoMode) {
    failedDocsCount = demoStore.documents.filter((d) => d.processingStatus === 'failed').length;
    needsOcrDocsCount = demoStore.documents.filter((d) => d.processingStatus === 'needs_ocr').length;
    failedImportsCount = demoStore.userImportJobs.filter((j) => j.status === 'failed').length;
    failedBulkOpsCount = demoStore.bulkOperationJobs.filter((j) => j.status === 'failed').length;
  } else if (supabase) {
    try {
      const [fDocs, ocrDocs, fImp, fBulk] = await Promise.all([
        supabase
          .from('learning_documents')
          .select('id', { count: 'exact', head: true })
          .eq('processing_status', 'failed'),
        supabase
          .from('learning_documents')
          .select('id', { count: 'exact', head: true })
          .eq('processing_status', 'needs_ocr'),
        supabase
          .from('user_import_jobs')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'failed'),
        supabase
          .from('bulk_operation_jobs')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'failed'),
      ]);
      if (fDocs.error) dbHealthy = false;
      failedDocsCount = fDocs.count || 0;
      needsOcrDocsCount = ocrDocs.count || 0;
      failedImportsCount = fImp.count || 0;
      failedBulkOpsCount = fBulk.count || 0;
    } catch {
      dbHealthy = false;
    }
  }

  return {
    version: 'Pilot V1 (Multi-School SaaS)',
    timestamp: new Date().toISOString(),
    dbHealthy,
    demoMode: isDemoMode,
    providerKeyStatus: getProviderKeyStatus(),
    failedDocuments: failedDocsCount,
    needsOcrDocuments: needsOcrDocsCount,
    failedImportJobs: failedImportsCount,
    failedBulkJobs: failedBulkOpsCount,
    totalSchools: schools.length,
    recentProviderErrors: recentErrors,
  };
}
