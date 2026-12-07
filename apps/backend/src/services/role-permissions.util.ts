import { isSchoolAdminRole, normalizeCanonicalRole } from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';

export interface AuthorizedUserShape {
  id: string;
  role: string;
  schoolId: string;
  isAcademicReviewer?: boolean;
  permissions?: string[];
  assignedSubjects?: string[];
  assignedClasses?: number[];
}

export function isPlatformOwner(user?: { role?: string | null } | null): boolean {
  return user?.role === 'platform_owner';
}

export function hasSchoolAdminAuthority(user?: { role?: string | null } | null): boolean {
  return isSchoolAdminRole(user?.role);
}

export function hasAcademicReviewerAuthority(user?: AuthorizedUserShape | null): boolean {
  if (!user) return false;
  if (hasSchoolAdminAuthority(user)) return true;
  if (user.isAcademicReviewer) return true;
  return Array.isArray(user.permissions) && user.permissions.includes('academic_reviewer');
}

export function getCanonicalRoleLabel(role?: string | null) {
  return normalizeCanonicalRole(role);
}

/**
 * Secure default-deny teacher scope enforcement:
 * - School Administrators always have full school access.
 * - Teachers with explicit `'all_subjects'` permission may access active subjects (and assigned classes if restricted).
 * - Otherwise, teachers MUST have explicit non-empty `assignedSubjects` AND `assignedClasses` matching the target.
 */
export function isWithinTeacherScope(
  user: AuthorizedUserShape | undefined,
  subjectName?: string | null,
  classLevel?: number | null
): boolean {
  if (!user) return false;
  if (hasSchoolAdminAuthority(user)) return true;
  if (user.role !== 'teacher') return false;

  const hasAllSubjectsGrant =
    Array.isArray(user.permissions) && user.permissions.includes('all_subjects');

  if (hasAllSubjectsGrant) {
    if (
      classLevel !== undefined &&
      classLevel !== null &&
      Array.isArray(user.assignedClasses) &&
      user.assignedClasses.length > 0
    ) {
      return user.assignedClasses.includes(Number(classLevel));
    }
    return true;
  }

  const subjects = Array.isArray(user.assignedSubjects) ? user.assignedSubjects : [];
  const classes = Array.isArray(user.assignedClasses) ? user.assignedClasses : [];

  if (subjects.length === 0 || classes.length === 0) {
    return false;
  }

  if (subjectName) {
    const allowed = subjects.some(
      (s) => s.trim().toLowerCase() === subjectName.trim().toLowerCase()
    );
    if (!allowed) return false;
  }

  if (classLevel !== undefined && classLevel !== null) {
    if (!classes.includes(Number(classLevel))) return false;
  }

  return true;
}

export interface SchoolOperationalState {
  id: string;
  status: 'active' | 'suspended' | 'onboarding';
  suspendedReason?: string;
  aiPaused: boolean;
  maxDailyQuotaTokens: number;
  dailyQuotaTokens: number;
  maxStudentDailyQuestions: number;
  maxStudentDailyImages: number;
  licensedStudentLimit: number;
  strictGroundedMode: boolean;
  featureFlags: Record<string, boolean>;
}

export async function getSchoolOperationalState(
  schoolId: string
): Promise<SchoolOperationalState | null> {
  if (isDemoMode) {
    const school =
      demoStore.schools.find((s) => s.id === schoolId) ||
      (demoStore.schoolSettings.id === schoolId ? demoStore.schoolSettings : null);
    if (!school) return null;
    return {
      id: school.id,
      status: school.status || 'active',
      suspendedReason: school.suspendedReason,
      aiPaused: Boolean(school.aiPaused),
      maxDailyQuotaTokens: school.maxDailyQuotaTokens ?? 500_000,
      dailyQuotaTokens: school.dailyQuotaTokens ?? 500_000,
      maxStudentDailyQuestions: school.maxStudentDailyQuestions ?? 60,
      maxStudentDailyImages: school.maxStudentDailyImages ?? 25,
      licensedStudentLimit: school.licensedStudentLimit ?? 50,
      strictGroundedMode: Boolean(school.strictGroundedMode),
      featureFlags: school.featureFlags || {},
    };
  }

  if (!supabase) return null;
  const { data, error } = await supabase
    .from('schools')
    .select(
      'id, daily_quota_tokens, strict_grounded_mode, status, suspended_reason, ai_paused, max_daily_quota_tokens, max_student_daily_questions, max_student_daily_images, licensed_student_limit, feature_flags'
    )
    .eq('id', schoolId)
    .maybeSingle();

  if (error) {
    // Graceful pre-011 column fallback if needed
    const { data: baseRow } = await supabase
      .from('schools')
      .select('id, daily_quota_tokens, strict_grounded_mode')
      .eq('id', schoolId)
      .maybeSingle();
    if (!baseRow) return null;
    return {
      id: String(baseRow.id),
      status: 'active',
      aiPaused: false,
      maxDailyQuotaTokens: 500_000,
      dailyQuotaTokens: Number(baseRow.daily_quota_tokens || 500_000),
      maxStudentDailyQuestions: Number(process.env.MAX_STUDENT_DAILY_QUESTIONS) || 60,
      maxStudentDailyImages: Number(process.env.MAX_STUDENT_DAILY_IMAGES) || 25,
      licensedStudentLimit: 50,
      strictGroundedMode: Boolean(baseRow.strict_grounded_mode),
      featureFlags: {},
    };
  }

  if (!data) return null;
  const rec = data as Record<string, unknown>;
  return {
    id: String(rec.id),
    status: ((rec.status as string) || 'active') as 'active' | 'suspended' | 'onboarding',
    suspendedReason: (rec.suspended_reason as string | null) ?? undefined,
    aiPaused: Boolean(rec.ai_paused),
    maxDailyQuotaTokens:
      typeof rec.max_daily_quota_tokens === 'number' ? rec.max_daily_quota_tokens : 500_000,
    dailyQuotaTokens:
      typeof rec.daily_quota_tokens === 'number' ? rec.daily_quota_tokens : 500_000,
    maxStudentDailyQuestions:
      typeof rec.max_student_daily_questions === 'number' ? rec.max_student_daily_questions : 60,
    maxStudentDailyImages:
      typeof rec.max_student_daily_images === 'number' ? rec.max_student_daily_images : 25,
    licensedStudentLimit:
      typeof rec.licensed_student_limit === 'number' ? rec.licensed_student_limit : 50,
    strictGroundedMode: Boolean(rec.strict_grounded_mode),
    featureFlags:
      rec.feature_flags && typeof rec.feature_flags === 'object'
        ? (rec.feature_flags as Record<string, boolean>)
        : {},
  };
}
