/**
 * Shared Supabase snake_case → camelCase mappers so real database responses
 * match @doubtsolver/shared TypeScript interfaces and demo-mode shapes identically.
 */
import { getDefaultAcademicYear } from '@doubtsolver/shared';

export function mapSchoolRow(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    name: row.name as string,
    board: (row.board as string) || 'GSEB',
    medium: (row.medium as string) || 'English',
    schoolCode: (row.school_code as string | null) ?? undefined,
    academicYear: (row.academic_year as string) || getDefaultAcademicYear(),
    strictGroundedMode: Boolean(row.strict_grounded_mode),
    allowedClasses: Array.isArray(row.allowed_classes) ? (row.allowed_classes as number[]) : [11, 12],
    activeSubjects: Array.isArray(row.active_subjects)
      ? (row.active_subjects as string[])
      : ['Physics', 'Chemistry', 'Mathematics', 'Biology'],
    dailyQuotaTokens:
      typeof row.daily_quota_tokens === 'number' ? row.daily_quota_tokens : 500_000,
    ...(row.status !== undefined ? { status: row.status as 'active' | 'suspended' | 'onboarding' } : {}),
    ...(row.suspended_reason !== undefined && row.suspended_reason !== null
      ? { suspendedReason: row.suspended_reason as string }
      : {}),
    ...(row.ai_paused !== undefined ? { aiPaused: Boolean(row.ai_paused) } : {}),
    ...(row.plan_tier !== undefined
      ? { planTier: row.plan_tier as 'pilot_v1' | 'standard' | 'enterprise' }
      : {}),
    ...(typeof row.licensed_student_limit === 'number'
      ? { licensedStudentLimit: row.licensed_student_limit }
      : {}),
    ...(typeof row.max_daily_quota_tokens === 'number'
      ? { maxDailyQuotaTokens: row.max_daily_quota_tokens }
      : {}),
    ...(typeof row.max_student_daily_questions === 'number'
      ? { maxStudentDailyQuestions: row.max_student_daily_questions }
      : {}),
    ...(typeof row.max_student_daily_images === 'number'
      ? { maxStudentDailyImages: row.max_student_daily_images }
      : {}),
    ...(row.feature_flags && typeof row.feature_flags === 'object'
      ? { featureFlags: row.feature_flags as Record<string, boolean> }
      : {}),
    ...(row.subscription_meta && typeof row.subscription_meta === 'object'
      ? { subscriptionMeta: row.subscription_meta as Record<string, unknown> }
      : {}),
    createdAt: (row.created_at as string) || new Date().toISOString(),
  };
}

export function mapProfileRow(row: Record<string, unknown>) {
  const spRaw = row.student_profiles;
  const studentProfile = Array.isArray(spRaw)
    ? (spRaw[0] as Record<string, unknown> | undefined)
    : (spRaw as Record<string, unknown> | null | undefined);

  return {
    id: row.id as string,
    schoolId: (row.school_id as string) || (row.schoolId as string),
    role: row.role as string,
    fullName: (row.full_name as string) || (row.fullName as string),
    email: (row.email as string | null) ?? undefined,
    admissionNumber: (row.admission_number as string | null) ?? undefined,
    loginIdentifier: (row.login_identifier as string | null) ?? undefined,
    isSchoolIssuedIdentifier: Boolean(row.is_school_issued_identifier),
    section: (row.section as string | null) ?? undefined,
    academicYear: (row.academic_year as string | null) ?? undefined,
    assignedSubjects: Array.isArray(row.assigned_subjects)
      ? (row.assigned_subjects as string[])
      : undefined,
    assignedClasses: Array.isArray(row.assigned_classes)
      ? (row.assigned_classes as number[])
      : undefined,
    mustChangePassword: Boolean(row.must_change_password),
    isSynthetic: Boolean(row.is_synthetic),
    syntheticMarker: (row.synthetic_marker as string | null) ?? undefined,
    ...(row.is_academic_reviewer !== undefined
      ? { isAcademicReviewer: Boolean(row.is_academic_reviewer) }
      : {}),
    ...(Array.isArray(row.permissions) ? { permissions: row.permissions as string[] } : {}),
    languagePreference: (row.language_preference as string) || 'auto',
    isActive: row.is_active !== undefined ? Boolean(row.is_active) : true,
    createdAt: (row.created_at as string) || new Date().toISOString(),
    ...(studentProfile?.class_level !== undefined
      ? { classLevel: studentProfile.class_level as 11 | 12 }
      : {}),
    ...(studentProfile?.preferred_subjects !== undefined
      ? { preferredSubjects: studentProfile.preferred_subjects as string[] }
      : {}),
  };
}

export function mapSubjectRow(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    schoolId: row.school_id as string,
    name: row.name as string,
    classLevel: row.class_level as 11 | 12,
    isActive: row.is_active !== undefined ? Boolean(row.is_active) : true,
  };
}

export function mapChapterRow(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    subjectId: row.subject_id as string,
    name: row.name as string,
    chapterNumber: row.chapter_number as number,
    syllabusYear: row.syllabus_year as number,
  };
}

export function mapAttachmentRow(row: Record<string, unknown>) {
  const id = row.id as string;
  return {
    id,
    mimeType: row.mime_type as string,
    sizeBytes: row.size_bytes as number,
    url: `/api/v1/attachments/${id}`,
  };
}

export function mapMessageRow(
  row: Record<string, unknown>,
  attachment?: { id: string; mimeType: string; sizeBytes: number; url: string } | null
) {
  return {
    id: row.id as string,
    conversationId: row.conversation_id as string,
    role: row.role as 'user' | 'assistant' | 'system',
    content: row.content as string,
    explanationMode: (row.explanation_mode as string | null) ?? undefined,
    imageUrl: (row.image_url as string | null) ?? attachment?.url ?? undefined,
    attachment: attachment ?? null,
    replyToMessageId: (row.reply_to_message_id as string | null) ?? undefined,
    referenceAttachmentId: (row.reference_attachment_id as string | null) ?? undefined,
    clientRequestId: (row.client_request_id as string | null) ?? undefined,
    groundingStatus: (row.grounding_status as string | null) ?? undefined,
    citations: Array.isArray(row.citations) ? row.citations : undefined,
    visuals: Array.isArray(row.visuals) && row.visuals.length > 0 ? row.visuals : undefined,
    tokenCount: (row.token_count as number | null) ?? undefined,
    isFlagged: Boolean(row.is_flagged),
    createdAt: row.created_at as string,
  };
}

export function mapConversationRow(
  row: Record<string, unknown>,
  messages?: ReturnType<typeof mapMessageRow>[]
) {
  const subjectsJoin = row.subjects as { name?: string; class_level?: number } | null | undefined;
  const chaptersJoin = row.chapters as { name?: string } | null | undefined;

  return {
    id: row.id as string,
    studentId: row.student_id as string,
    schoolId: row.school_id as string,
    subjectId: row.subject_id as string,
    subjectName: subjectsJoin?.name,
    classLevel: subjectsJoin?.class_level,
    chapterId: (row.chapter_id as string | null) ?? undefined,
    chapterName: chaptersJoin?.name,
    title: row.title as string,
    language: (row.language as string) || 'auto',
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    ...(subjectsJoin?.name && subjectsJoin?.class_level
      ? { subject: { name: subjectsJoin.name, classLevel: subjectsJoin.class_level } }
      : {}),
    ...(messages !== undefined ? { messages } : {}),
  };
}
