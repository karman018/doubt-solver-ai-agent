import { v4 as uuidv4 } from 'uuid';
import {
  TEACHER_ISSUE_LABELS,
  type ReportReviewHistoryItem,
  type ReportWorkflowStatus,
  type StudentNotification,
  type TeacherCorrectionVisual,
  type TeacherIssueCategory,
  type TeacherReviewEntry,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore, type DemoTeacherCorrection } from '../demo/data';

export type ReviewAction =
  | 'start_review'
  | 'save_draft'
  | 'send_feedback'
  | 'resolve'
  | 'reopen';

export const ALLOWED_CORRECTION_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const MAX_CORRECTION_DIAGRAM_BYTES = 5 * 1024 * 1024; // 5 MB

export function validateDiagramImageBuffer(
  buffer: Buffer,
  declaredMime: string
): { valid: boolean; mimeType?: string; error?: string } {
  const mime = declaredMime.toLowerCase().trim();
  if (!ALLOWED_CORRECTION_MIME_TYPES.has(mime)) {
    return { valid: false, error: 'Unsupported diagram format. Use PNG, JPEG, or WebP.' };
  }
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: 'Uploaded diagram image is empty.' };
  }
  if (buffer.length > MAX_CORRECTION_DIAGRAM_BYTES) {
    return { valid: false, error: 'Corrected diagram must be 5 MB or smaller.' };
  }

  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  const isJpeg =
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (mime === 'image/png' && !isPng) {
    return { valid: false, error: 'Invalid PNG image signature.' };
  }
  if (mime === 'image/jpeg' && !isJpeg) {
    return { valid: false, error: 'Invalid JPEG image signature.' };
  }
  if (mime === 'image/webp' && !isWebp) {
    return { valid: false, error: 'Invalid WebP image signature.' };
  }

  return { valid: true, mimeType: mime };
}

export function buildCorrectionDiagramUrl(conversationId: string, correctionId: string): string {
  return `/api/v1/conversations/${conversationId}/corrections/${correctionId}/diagram`;
}

export function mapDemoCorrectionToEntry(tc: DemoTeacherCorrection): TeacherReviewEntry {
  return {
    id: tc.id,
    reportId: tc.reportId,
    schoolId: tc.schoolId,
    conversationId: tc.conversationId,
    messageId: tc.messageId,
    teacherId: tc.teacherId,
    teacherName: tc.teacherName,
    status: tc.status,
    reviewStatus: tc.reviewStatus || 'resolved',
    issueCategory: tc.issueCategory || 'wrong_explanation',
    mistakeExplanation: tc.mistakeExplanation,
    correctedExplanation: tc.correctedExplanation,
    followupRecommendation: tc.followupRecommendation,
    remainingContentVerified: Boolean(tc.remainingContentVerified),
    correctionDiagram: tc.correctionDiagram ?? null,
    isDraft: Boolean(tc.isDraft),
    version: tc.version ?? 1,
    sentToStudentAt: tc.sentToStudentAt,
    resolvedAt: tc.resolvedAt,
    reopenedAt: tc.reopenedAt,
    createdAt: tc.createdAt,
    updatedAt: tc.updatedAt,
  };
}

export function mapSupabaseCorrectionRow(row: Record<string, unknown>): TeacherReviewEntry {
  const id = row.id as string;
  const conversationId = row.conversation_id as string;
  const diagramPath = (row.correction_diagram_path as string | null) ?? undefined;
  const diagramMime = (row.correction_diagram_mime as string | null) ?? undefined;
  const diagramCaption = (row.correction_diagram_caption as string | null) ?? undefined;

  const correctionDiagram: TeacherCorrectionVisual | null = diagramPath
    ? {
        assetId: id,
        url: buildCorrectionDiagramUrl(conversationId, id),
        mimeType: diagramMime || 'image/png',
        ...(diagramCaption ? { caption: diagramCaption } : {}),
        uploadedAt: ((row.updated_at as string | null) || (row.created_at as string)),
      }
    : null;

  const legacyStatus = row.status as 'approved_as_is' | 'corrected' | undefined;
  const reviewStatus = (row.review_status as ReportWorkflowStatus | undefined) || 'resolved';
  const issueCategory = (row.issue_category as TeacherIssueCategory | undefined) || 'wrong_explanation';

  // Legacy rows created prior to Migration 009 have review_status omitted; treat as resolved non-draft
  const hasExplicitDraft = row.is_draft !== undefined && row.is_draft !== null;
  const isDraft = hasExplicitDraft ? Boolean(row.is_draft) : false;
  const sentToStudentAt =
    (row.sent_to_student_at as string | null) ??
    (!isDraft && (legacyStatus === 'corrected' || reviewStatus === 'resolved')
      ? (row.created_at as string)
      : undefined);

  return {
    id,
    reportId: (row.report_id as string | null) ?? undefined,
    schoolId: row.school_id as string,
    conversationId,
    messageId: row.message_id as string,
    teacherId: row.teacher_id as string,
    teacherName: (row.teacher_name as string | null) ?? undefined,
    status: legacyStatus,
    reviewStatus,
    issueCategory,
    mistakeExplanation: (row.mistake_explanation as string | null) ?? undefined,
    correctedExplanation: (row.corrected_explanation as string | null) ?? undefined,
    followupRecommendation: (row.followup_recommendation as string | null) ?? undefined,
    remainingContentVerified: Boolean(row.remaining_content_verified),
    correctionDiagram,
    isDraft,
    version: typeof row.version === 'number' ? row.version : 1,
    sentToStudentAt,
    resolvedAt: (row.resolved_at as string | null) ?? undefined,
    reopenedAt: (row.reopened_at as string | null) ?? undefined,
    createdAt: row.created_at as string,
    updatedAt: (row.updated_at as string | null) ?? undefined,
  };
}

export interface ReviewSubmissionInput {
  action: ReviewAction;
  issueCategory?: TeacherIssueCategory;
  mistakeExplanation?: string;
  correctedExplanation?: string;
  followupRecommendation?: string;
  remainingContentVerified?: boolean;
  expectedVersion?: number;
  removeCorrectionDiagram?: boolean;
  correctionDiagramCaption?: string;
  diagramFile?: {
    buffer: Buffer;
    mimeType: string;
  };
  legacyStatus?: 'approved_as_is' | 'corrected';
  reportId?: string;
}

export interface ReviewSubmissionResult {
  conflict?: boolean;
  validationError?: string;
  currentVersion?: number;
  currentStatus?: ReportWorkflowStatus;
  entry?: TeacherReviewEntry;
  historyItem?: ReportReviewHistoryItem;
  notificationCreated?: boolean;
}

function buildStudentNotificationCopy(params: {
  subjectName?: string;
  issueCategory: TeacherIssueCategory;
  reviewStatus: ReportWorkflowStatus;
}): { title: string; body: string } {
  const subjectLabel = params.subjectName ? `${params.subjectName} ` : '';
  const issueLabel = TEACHER_ISSUE_LABELS[params.issueCategory] || 'Reported issue';
  const title =
    params.reviewStatus === 'resolved'
      ? `Teacher reviewed & resolved your ${subjectLabel}report`
      : `Teacher feedback on your ${subjectLabel}answer`;
  const body = `Your reported ${subjectLabel}answer has been reviewed by a teacher (${issueLabel}). Open to view the teacher feedback.`;
  return { title, body };
}

function sanitizeOptionalText(value?: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function computeNextWorkflowState(params: {
  input: ReviewSubmissionInput;
  existing?: TeacherReviewEntry | null;
}): {
  validationError?: string;
  conflict?: boolean;
  nextStatus: ReportWorkflowStatus;
  isDraft: boolean;
  shouldNotify: boolean;
  issueCategory: TeacherIssueCategory;
  mistakeExplanation?: string;
  correctedExplanation?: string;
  followupRecommendation?: string;
  remainingContentVerified: boolean;
  legacyStatus: 'approved_as_is' | 'corrected';
  nextVersion: number;
} {
  const { input, existing } = params;

  if (
    existing &&
    input.expectedVersion !== undefined &&
    Number.isFinite(input.expectedVersion) &&
    existing.version !== input.expectedVersion
  ) {
    return {
      conflict: true,
      nextStatus: existing.reviewStatus,
      isDraft: existing.isDraft,
      shouldNotify: false,
      issueCategory: existing.issueCategory,
      remainingContentVerified: existing.remainingContentVerified,
      legacyStatus: 'corrected',
      nextVersion: existing.version,
    };
  }

  const issueCategory: TeacherIssueCategory =
    input.issueCategory ?? existing?.issueCategory ?? 'wrong_explanation';

  const mistakeExplanation =
    input.mistakeExplanation !== undefined
      ? sanitizeOptionalText(input.mistakeExplanation)
      : existing?.mistakeExplanation;

  const correctedExplanation =
    input.correctedExplanation !== undefined
      ? sanitizeOptionalText(input.correctedExplanation)
      : existing?.correctedExplanation;

  const followupRecommendation =
    input.followupRecommendation !== undefined
      ? sanitizeOptionalText(input.followupRecommendation)
      : existing?.followupRecommendation;

  const remainingContentVerified =
    input.remainingContentVerified !== undefined
      ? Boolean(input.remainingContentVerified)
      : Boolean(existing?.remainingContentVerified ?? false);

  const hasDiagramAfterEdit =
    Boolean(input.diagramFile) ||
    (!input.removeCorrectionDiagram && Boolean(existing?.correctionDiagram));

  const hasFeedbackSubstance = Boolean(
    mistakeExplanation || correctedExplanation || hasDiagramAfterEdit
  );

  const nextVersion = existing ? existing.version + 1 : 1;

  if (input.action === 'start_review') {
    return {
      nextStatus: 'in_review',
      isDraft: existing ? existing.isDraft : true,
      shouldNotify: false,
      issueCategory,
      mistakeExplanation,
      correctedExplanation,
      followupRecommendation,
      remainingContentVerified,
      legacyStatus: input.legacyStatus ?? 'corrected',
      nextVersion,
    };
  }

  if (input.action === 'save_draft') {
    return {
      nextStatus: existing?.reviewStatus === 'reopened' ? 'reopened' : 'in_review',
      isDraft: true,
      shouldNotify: false,
      issueCategory,
      mistakeExplanation,
      correctedExplanation,
      followupRecommendation,
      remainingContentVerified,
      legacyStatus: input.legacyStatus ?? 'corrected',
      nextVersion,
    };
  }

  if (input.action === 'reopen') {
    return {
      nextStatus: 'reopened',
      isDraft: existing ? existing.isDraft : true,
      shouldNotify: false,
      issueCategory,
      mistakeExplanation,
      correctedExplanation,
      followupRecommendation,
      remainingContentVerified,
      legacyStatus: input.legacyStatus ?? 'corrected',
      nextVersion,
    };
  }

  if (input.action === 'send_feedback') {
    if (!hasFeedbackSubstance) {
      return {
        validationError:
          'Provide a mistake explanation, corrected explanation, or replacement diagram before sending feedback to the student.',
        nextStatus: existing?.reviewStatus ?? 'in_review',
        isDraft: existing?.isDraft ?? true,
        shouldNotify: false,
        issueCategory,
        remainingContentVerified,
        legacyStatus: 'corrected',
        nextVersion,
      };
    }

    const nextStatus: ReportWorkflowStatus =
      existing?.reviewStatus === 'resolved'
        ? 'resolved'
        : existing?.reviewStatus === 'reopened'
        ? 'reopened'
        : 'in_review';

    return {
      nextStatus,
      isDraft: false,
      shouldNotify: true,
      issueCategory,
      mistakeExplanation,
      correctedExplanation,
      followupRecommendation,
      remainingContentVerified,
      legacyStatus: 'corrected',
      nextVersion,
    };
  }

  // action === 'resolve'
  const isApprovedAsIs = input.legacyStatus === 'approved_as_is';
  if (!isApprovedAsIs && !hasFeedbackSubstance) {
    return {
      validationError:
        'Confirmed errors require an explanation or correction before marking the report resolved.',
      nextStatus: existing?.reviewStatus ?? 'in_review',
      isDraft: existing?.isDraft ?? true,
      shouldNotify: false,
      issueCategory,
      remainingContentVerified,
      legacyStatus: 'corrected',
      nextVersion,
    };
  }

  const shouldNotify =
    hasFeedbackSubstance && (!existing || existing.isDraft || !existing.sentToStudentAt || input.action === 'resolve');

  return {
    nextStatus: 'resolved',
    isDraft: !hasFeedbackSubstance && isApprovedAsIs ? false : false,
    shouldNotify,
    issueCategory,
    mistakeExplanation,
    correctedExplanation,
    followupRecommendation,
    remainingContentVerified,
    legacyStatus: isApprovedAsIs ? 'approved_as_is' : 'corrected',
    nextVersion,
  };
}

export async function applyDemoReviewTransition(params: {
  schoolId: string;
  conversationId: string;
  messageId: string;
  teacherId: string;
  teacherName?: string;
  studentId: string;
  subjectName?: string;
  input: ReviewSubmissionInput;
}): Promise<ReviewSubmissionResult> {
  const { schoolId, conversationId, messageId, teacherId, teacherName, studentId, subjectName, input } =
    params;

  if (input.diagramFile) {
    const check = validateDiagramImageBuffer(input.diagramFile.buffer, input.diagramFile.mimeType);
    if (!check.valid) {
      return { validationError: check.error };
    }
  }

  const existingRaw = demoStore.teacherCorrections.find(
    (tc) =>
      tc.conversationId === conversationId &&
      tc.messageId === messageId &&
      tc.schoolId === schoolId
  );
  const existing = existingRaw ? mapDemoCorrectionToEntry(existingRaw) : null;

  const transition = computeNextWorkflowState({ input, existing });
  if (transition.conflict) {
    return {
      conflict: true,
      currentVersion: existing?.version,
      currentStatus: existing?.reviewStatus,
    };
  }
  if (transition.validationError) {
    return { validationError: transition.validationError };
  }

  const now = new Date().toISOString();
  const correctionId = existingRaw?.id || uuidv4();

  let correctionDiagram: TeacherCorrectionVisual | null = existingRaw?.correctionDiagram ?? null;
  if (input.removeCorrectionDiagram) {
    demoStore.correctionDiagramFiles.delete(correctionId);
    correctionDiagram = null;
  }
  if (input.diagramFile) {
    demoStore.correctionDiagramFiles.set(correctionId, {
      id: correctionId,
      schoolId,
      conversationId,
      messageId,
      mimeType: input.diagramFile.mimeType,
      buffer: input.diagramFile.buffer,
      createdAt: now,
    });
    correctionDiagram = {
      assetId: correctionId,
      url: buildCorrectionDiagramUrl(conversationId, correctionId),
      mimeType: input.diagramFile.mimeType,
      ...(sanitizeOptionalText(input.correctionDiagramCaption)
        ? { caption: sanitizeOptionalText(input.correctionDiagramCaption) }
        : {}),
      uploadedAt: now,
    };
  } else if (correctionDiagram && input.correctionDiagramCaption !== undefined) {
    const cap = sanitizeOptionalText(input.correctionDiagramCaption);
    correctionDiagram = {
      ...correctionDiagram,
      caption: cap,
    };
  }

  const sentToStudentAt =
    transition.shouldNotify || (!transition.isDraft && !existingRaw?.sentToStudentAt)
      ? existingRaw?.sentToStudentAt || now
      : existingRaw?.sentToStudentAt;

  const updated: DemoTeacherCorrection = {
    id: correctionId,
    reportId: input.reportId ?? existingRaw?.reportId,
    schoolId,
    conversationId,
    messageId,
    teacherId,
    teacherName: teacherName || existingRaw?.teacherName || 'Teacher',
    status: transition.legacyStatus,
    reviewStatus: transition.nextStatus,
    issueCategory: transition.issueCategory,
    mistakeExplanation: transition.mistakeExplanation,
    correctedExplanation: transition.correctedExplanation,
    followupRecommendation: transition.followupRecommendation,
    remainingContentVerified: transition.remainingContentVerified,
    correctionDiagram,
    isDraft: transition.isDraft,
    version: transition.nextVersion,
    sentToStudentAt: transition.shouldNotify ? now : sentToStudentAt,
    resolvedAt: transition.nextStatus === 'resolved' ? now : existingRaw?.resolvedAt,
    reopenedAt: input.action === 'reopen' ? now : existingRaw?.reopenedAt,
    createdAt: existingRaw?.createdAt || now,
    updatedAt: now,
  };

  if (existingRaw) {
    Object.assign(existingRaw, updated);
  } else {
    demoStore.teacherCorrections.push(updated);
  }

  const historyItem: ReportReviewHistoryItem = {
    id: uuidv4(),
    correctionId,
    schoolId,
    conversationId,
    messageId,
    reviewerId: teacherId,
    action: input.action,
    reviewStatus: transition.nextStatus,
    issueCategory: transition.issueCategory,
    mistakeExplanation: transition.mistakeExplanation,
    correctedExplanation: transition.correctedExplanation,
    remainingContentVerified: transition.remainingContentVerified,
    version: transition.nextVersion,
    createdAt: now,
  };
  demoStore.reportReviewHistory.push(historyItem);

  let notificationCreated = false;
  if (transition.shouldNotify && studentId) {
    const reopenCycle = demoStore.reportReviewHistory.filter(
      (h) =>
        h.schoolId === schoolId &&
        h.conversationId === conversationId &&
        h.messageId === messageId &&
        h.action === 'reopen'
    ).length;
    const dedupKey = `correction:${conversationId}:${messageId}:r${reopenCycle}`;
    const existingNotif = demoStore.notifications.find(
      (n) => n.recipientUserId === studentId && n.dedupKey === dedupKey
    );
    const { title, body } = buildStudentNotificationCopy({
      subjectName,
      issueCategory: transition.issueCategory,
      reviewStatus: transition.nextStatus,
    });
    if (!existingNotif) {
      demoStore.notifications.push({
        id: uuidv4(),
        schoolId,
        recipientUserId: studentId,
        type: 'report_correction',
        title,
        body,
        conversationId,
        messageId,
        correctionId,
        subjectName,
        isRead: false,
        createdAt: now,
        dedupKey,
      });
      notificationCreated = true;
    } else {
      // Idempotent retry: update content/status without creating duplicate notifications
      existingNotif.title = title;
      existingNotif.body = body;
      existingNotif.correctionId = correctionId;
    }
  }

  return {
    entry: mapDemoCorrectionToEntry(updated),
    historyItem,
    notificationCreated,
  };
}

export async function applySupabaseReviewTransition(params: {
  schoolId: string;
  conversationId: string;
  messageId: string;
  teacherId: string;
  teacherName?: string;
  studentId: string;
  subjectName?: string;
  input: ReviewSubmissionInput;
}): Promise<ReviewSubmissionResult> {
  const { schoolId, conversationId, messageId, teacherId, teacherName, studentId, subjectName, input } =
    params;

  if (input.diagramFile) {
    const check = validateDiagramImageBuffer(input.diagramFile.buffer, input.diagramFile.mimeType);
    if (!check.valid) {
      return { validationError: check.error };
    }
  }

  const { data: existingRow } = await supabase!
    .from('teacher_corrections')
    .select('*')
    .eq('conversation_id', conversationId)
    .eq('message_id', messageId)
    .eq('school_id', schoolId)
    .maybeSingle();

  const existing = existingRow
    ? mapSupabaseCorrectionRow(existingRow as Record<string, unknown>)
    : null;

  const transition = computeNextWorkflowState({ input, existing });
  if (transition.conflict) {
    return {
      conflict: true,
      currentVersion: existing?.version,
      currentStatus: existing?.reviewStatus,
    };
  }
  if (transition.validationError) {
    return { validationError: transition.validationError };
  }

  const now = new Date().toISOString();
  const correctionId = existing?.id || uuidv4();

  let diagramPath = (existingRow?.correction_diagram_path as string | null) ?? null;
  let diagramMime = (existingRow?.correction_diagram_mime as string | null) ?? null;
  let diagramCaption =
    input.correctionDiagramCaption !== undefined
      ? sanitizeOptionalText(input.correctionDiagramCaption) ?? null
      : ((existingRow?.correction_diagram_caption as string | null) ?? null);

  if (input.removeCorrectionDiagram && diagramPath) {
    await supabase!.storage.from('learning-materials').remove([diagramPath]).catch(() => {});
    diagramPath = null;
    diagramMime = null;
    diagramCaption = null;
  }

  if (input.diagramFile) {
    const ext =
      input.diagramFile.mimeType === 'image/png'
        ? 'png'
        : input.diagramFile.mimeType === 'image/webp'
        ? 'webp'
        : 'jpg';
    const nextPath = `${schoolId}/teacher-corrections/${correctionId}-${Date.now()}.${ext}`;
    const { error: uploadErr } = await supabase!.storage
      .from('learning-materials')
      .upload(nextPath, input.diagramFile.buffer, {
        contentType: input.diagramFile.mimeType,
        upsert: true,
      });
    if (uploadErr) {
      throw new Error(`Failed to upload corrected diagram: ${uploadErr.message}`);
    }
    if (diagramPath && diagramPath !== nextPath) {
      await supabase!.storage.from('learning-materials').remove([diagramPath]).catch(() => {});
    }
    diagramPath = nextPath;
    diagramMime = input.diagramFile.mimeType;
  }

  const sentToStudentAt = transition.shouldNotify
    ? now
    : existing?.sentToStudentAt ?? null;

  const extendedPayload: Record<string, unknown> = {
    teacher_id: teacherId,
    teacher_name: teacherName || existing?.teacherName || null,
    status: transition.legacyStatus,
    review_status: transition.nextStatus,
    issue_category: transition.issueCategory,
    mistake_explanation: transition.mistakeExplanation ?? null,
    corrected_explanation: transition.correctedExplanation ?? null,
    followup_recommendation: transition.followupRecommendation ?? null,
    remaining_content_verified: transition.remainingContentVerified,
    correction_diagram_path: diagramPath,
    correction_diagram_mime: diagramMime,
    correction_diagram_caption: diagramCaption,
    is_draft: transition.isDraft,
    version: transition.nextVersion,
    sent_to_student_at: sentToStudentAt,
    resolved_at: transition.nextStatus === 'resolved' ? now : existing?.resolvedAt ?? null,
    reopened_at: input.action === 'reopen' ? now : existing?.reopenedAt ?? null,
    updated_at: now,
  };
  if (input.reportId) {
    extendedPayload.report_id = input.reportId;
  }

  let savedRow: Record<string, unknown> | null = null;
  let migration009Available = true;

  if (existingRow) {
    let query = supabase!
      .from('teacher_corrections')
      .update(extendedPayload)
      .eq('id', correctionId)
      .eq('school_id', schoolId);
    if (typeof (existingRow as Record<string, unknown>).version === 'number') {
      query = query.eq('version', existing!.version);
    }
    const { data, error } = await query.select().single();
    if (error) {
      // Check if Migration 009 columns aren't applied yet vs genuine optimistic conflict
      if (error.message?.includes('column') || error.code === '42703' || error.code === 'PGRST204') {
        migration009Available = false;
      } else if (error.code === 'PGRST116') {
        return {
          conflict: true,
          currentVersion: existing!.version + 1,
          currentStatus: existing?.reviewStatus,
        };
      } else {
        throw error;
      }
    } else {
      savedRow = data as Record<string, unknown>;
    }
  } else {
    const { data, error } = await supabase!
      .from('teacher_corrections')
      .insert({
        id: correctionId,
        school_id: schoolId,
        conversation_id: conversationId,
        message_id: messageId,
        ...extendedPayload,
      })
      .select()
      .single();
    if (error) {
      if (error.message?.includes('column') || error.code === '42703' || error.code === 'PGRST204') {
        migration009Available = false;
      } else {
        throw error;
      }
    } else {
      savedRow = data as Record<string, unknown>;
    }
  }

  // Pre-Migration-009 compatibility fallback so base status/corrected_explanation still persist cleanly
  if (!migration009Available) {
    const legacyPayload = {
      teacher_id: teacherId,
      status: transition.legacyStatus,
      corrected_explanation: transition.correctedExplanation ?? transition.mistakeExplanation ?? null,
    };
    const { data, error } = existingRow
      ? await supabase!
          .from('teacher_corrections')
          .update(legacyPayload)
          .eq('id', correctionId)
          .select()
          .single()
      : await supabase!
          .from('teacher_corrections')
          .insert({
            id: correctionId,
            school_id: schoolId,
            conversation_id: conversationId,
            message_id: messageId,
            ...legacyPayload,
          })
          .select()
          .single();
    if (error) throw error;
    savedRow = data as Record<string, unknown>;
  }

  const entry = savedRow ? mapSupabaseCorrectionRow(savedRow) : undefined;
  let historyItem: ReportReviewHistoryItem | undefined;
  let notificationCreated = false;

  if (migration009Available && entry) {
    try {
      const { data: histRow } = await supabase!
        .from('report_review_history')
        .insert({
          id: uuidv4(),
          correction_id: correctionId,
          school_id: schoolId,
          conversation_id: conversationId,
          message_id: messageId,
          reviewer_id: teacherId,
          action: input.action,
          review_status: transition.nextStatus,
          issue_category: transition.issueCategory,
          mistake_explanation: transition.mistakeExplanation ?? null,
          corrected_explanation: transition.correctedExplanation ?? null,
          remaining_content_verified: transition.remainingContentVerified,
          version: transition.nextVersion,
        })
        .select()
        .single();
      if (histRow) {
        const hr = histRow as Record<string, unknown>;
        historyItem = {
          id: hr.id as string,
          correctionId: hr.correction_id as string,
          schoolId: hr.school_id as string,
          conversationId: hr.conversation_id as string,
          messageId: hr.message_id as string,
          reviewerId: hr.reviewer_id as string,
          action: hr.action as ReviewAction,
          reviewStatus: hr.review_status as ReportWorkflowStatus,
          issueCategory: (hr.issue_category as TeacherIssueCategory | null) ?? undefined,
          mistakeExplanation: (hr.mistake_explanation as string | null) ?? undefined,
          correctedExplanation: (hr.corrected_explanation as string | null) ?? undefined,
          remainingContentVerified: Boolean(hr.remaining_content_verified),
          version: Number(hr.version),
          createdAt: hr.created_at as string,
        };
      }
    } catch {
      /* Optional history table before 009 */
    }

    if (transition.shouldNotify && studentId) {
      try {
        const { count: reopenCount } = await supabase!
          .from('report_review_history')
          .select('id', { count: 'exact', head: true })
          .eq('school_id', schoolId)
          .eq('conversation_id', conversationId)
          .eq('message_id', messageId)
          .eq('action', 'reopen');

        const dedupKey = `correction:${conversationId}:${messageId}:r${reopenCount || 0}`;
        const { title, body } = buildStudentNotificationCopy({
          subjectName,
          issueCategory: transition.issueCategory,
          reviewStatus: transition.nextStatus,
        });

        const { data: existingNotif } = await supabase!
          .from('user_notifications')
          .select('id')
          .eq('recipient_user_id', studentId)
          .eq('dedup_key', dedupKey)
          .maybeSingle();

        if (!existingNotif) {
          const { error: notifErr } = await supabase!.from('user_notifications').insert({
            id: uuidv4(),
            school_id: schoolId,
            recipient_user_id: studentId,
            type: 'report_correction',
            title,
            body,
            conversation_id: conversationId,
            message_id: messageId,
            correction_id: correctionId,
            subject_name: subjectName ?? null,
            dedup_key: dedupKey,
            is_read: false,
          });
          if (!notifErr) notificationCreated = true;
        } else {
          await supabase!
            .from('user_notifications')
            .update({ title, body, correction_id: correctionId })
            .eq('id', (existingNotif as { id: string }).id);
        }
      } catch {
        /* Optional user_notifications table before 009 */
      }
    }
  }

  return { entry, historyItem, notificationCreated };
}

export async function getSentCorrectionsForConversation(
  conversationId: string,
  schoolId: string
): Promise<Map<string, TeacherReviewEntry>> {
  const result = new Map<string, TeacherReviewEntry>();
  if (isDemoMode) {
    for (const tc of demoStore.teacherCorrections) {
      if (
        tc.conversationId === conversationId &&
        tc.schoolId === schoolId &&
        !tc.isDraft &&
        Boolean(tc.sentToStudentAt)
      ) {
        result.set(tc.messageId, mapDemoCorrectionToEntry(tc));
      }
    }
    return result;
  }

  try {
    const { data, error } = await supabase!
      .from('teacher_corrections')
      .select('*')
      .eq('conversation_id', conversationId)
      .eq('school_id', schoolId);

    if (error || !Array.isArray(data)) return result;

    for (const raw of data as Array<Record<string, unknown>>) {
      const entry = mapSupabaseCorrectionRow(raw);
      if (!entry.isDraft && entry.sentToStudentAt) {
        result.set(entry.messageId, entry);
      }
    }
  } catch {
    /* Non-fatal: chat continues cleanly */
  }
  return result;
}

export async function listUserNotifications(params: {
  userId: string;
  schoolId: string;
}): Promise<{ notifications: StudentNotification[]; unreadCount: number }> {
  if (isDemoMode) {
    const rows = demoStore.notifications
      .filter((n) => n.recipientUserId === params.userId && n.schoolId === params.schoolId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map(({ dedupKey: _d, ...rest }) => rest);
    return {
      notifications: rows,
      unreadCount: rows.filter((n) => !n.isRead).length,
    };
  }

  try {
    const { data, error } = await supabase!
      .from('user_notifications')
      .select('*')
      .eq('recipient_user_id', params.userId)
      .eq('school_id', params.schoolId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error || !Array.isArray(data)) {
      return { notifications: [], unreadCount: 0 };
    }

    const notifications: StudentNotification[] = (data as Array<Record<string, unknown>>).map(
      (r) => ({
        id: r.id as string,
        schoolId: r.school_id as string,
        recipientUserId: r.recipient_user_id as string,
        type: 'report_correction',
        title: r.title as string,
        body: r.body as string,
        conversationId: r.conversation_id as string,
        messageId: r.message_id as string,
        correctionId: (r.correction_id as string | null) ?? undefined,
        subjectName: (r.subject_name as string | null) ?? undefined,
        isRead: Boolean(r.is_read),
        readAt: (r.read_at as string | null) ?? undefined,
        createdAt: r.created_at as string,
      })
    );

    return {
      notifications,
      unreadCount: notifications.filter((n) => !n.isRead).length,
    };
  } catch {
    return { notifications: [], unreadCount: 0 };
  }
}

export async function markNotificationRead(params: {
  notificationId: string;
  userId: string;
  schoolId: string;
}): Promise<{ found: boolean; forbidden?: boolean }> {
  const now = new Date().toISOString();
  if (isDemoMode) {
    const target = demoStore.notifications.find((n) => n.id === params.notificationId);
    if (!target) return { found: false };
    if (target.recipientUserId !== params.userId || target.schoolId !== params.schoolId) {
      return { found: true, forbidden: true };
    }
    target.isRead = true;
    target.readAt = target.readAt || now;
    return { found: true };
  }

  const { data: existing } = await supabase!
    .from('user_notifications')
    .select('id, recipient_user_id, school_id')
    .eq('id', params.notificationId)
    .maybeSingle();

  if (!existing) return { found: false };
  if (
    (existing as { recipient_user_id: string }).recipient_user_id !== params.userId ||
    (existing as { school_id: string }).school_id !== params.schoolId
  ) {
    return { found: true, forbidden: true };
  }

  const { error } = await supabase!
    .from('user_notifications')
    .update({ is_read: true, read_at: now })
    .eq('id', params.notificationId)
    .eq('recipient_user_id', params.userId)
    .eq('school_id', params.schoolId);

  if (error) throw error;
  return { found: true };
}

export async function markAllNotificationsRead(params: {
  userId: string;
  schoolId: string;
}): Promise<number> {
  const now = new Date().toISOString();
  if (isDemoMode) {
    let count = 0;
    for (const n of demoStore.notifications) {
      if (n.recipientUserId === params.userId && n.schoolId === params.schoolId && !n.isRead) {
        n.isRead = true;
        n.readAt = now;
        count++;
      }
    }
    return count;
  }

  try {
    const { data, error } = await supabase!
      .from('user_notifications')
      .update({ is_read: true, read_at: now })
      .eq('recipient_user_id', params.userId)
      .eq('school_id', params.schoolId)
      .eq('is_read', false)
      .select('id');

    if (error || !Array.isArray(data)) return 0;
    return data.length;
  } catch {
    return 0;
  }
}
