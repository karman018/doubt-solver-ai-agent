import { Request, Response } from 'express';
import {
  REPORT_CATEGORY_LABELS,
  type ReportCategory,
  type ReportEvidenceSnapshot,
  type ReportReviewHistoryItem,
  type ReportWorkflowStatus,
  type TeacherIssueCategory,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';
import { mapAttachmentRow } from '../db/mappers';
import { isUuid } from '../middleware/validate.middleware';
import { recordAuditLog } from '../services/audit.service';
import { extractFlaggedReviewMessages } from '../services/privacy.util';
import { isWithinTeacherScope } from '../services/role-permissions.util';
import {
  applyDemoReviewTransition,
  applySupabaseReviewTransition,
  mapDemoCorrectionToEntry,
  mapSupabaseCorrectionRow,
  type ReviewAction,
} from '../services/report-review.service';

const LABEL_TO_CATEGORY = Object.fromEntries(
  Object.entries(REPORT_CATEGORY_LABELS).map(([k, v]) => [v.toLowerCase(), k as ReportCategory])
);

function parseFeedbackCategoryAndReason(comment?: string | null): {
  reportCategory: ReportCategory;
  reportReason?: string;
} {
  const raw = (comment || '').trim();
  const match = raw.match(/^\[Category:\s*([^\]]+)\]\s*(.*)$/i);
  if (match) {
    const label = match[1].trim().toLowerCase();
    const rest = match[2].trim();
    return {
      reportCategory: LABEL_TO_CATEGORY[label] || 'incorrect_explanation',
      reportReason: rest || undefined,
    };
  }
  return {
    reportCategory: 'incorrect_explanation',
    reportReason: raw || undefined,
  };
}

export async function getFlaggedForReview(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  const statusFilter = (typeof req.query.status === 'string' ? req.query.status : 'all').toLowerCase();

  if (isDemoMode) {
    const items = demoStore.conversations
      .filter((c) => c.schoolId === schoolId && c.messages.some((m) => m.isFlagged && m.role === 'assistant'))
      .map((c) => {
        const scoped = extractFlaggedReviewMessages(c.messages);
        const corrections = demoStore.teacherCorrections
          .filter((tc) => tc.conversationId === c.id && tc.schoolId === schoolId)
          .map(mapDemoCorrectionToEntry);
        const reviewHistory = demoStore.reportReviewHistory
          .filter((h) => h.conversationId === c.id && h.schoolId === schoolId)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        const evidenceByMsg = new Map<string, ReportEvidenceSnapshot>();
        for (const ev of demoStore.reportEvidences) {
          if (ev.conversationId === c.id && ev.schoolId === schoolId) {
            evidenceByMsg.set(ev.messageId, ev);
          }
        }
        const fbByMsg = new Map<string, { reportCategory: ReportCategory; reportReason?: string; createdAt: string }>();
        for (const fb of demoStore.feedbacks) {
          if (fb.conversationId === c.id && fb.schoolId === schoolId && fb.feedbackType !== 'helpful') {
            const parsed = parseFeedbackCategoryAndReason(fb.comment);
            fbByMsg.set(fb.messageId, { ...parsed, createdAt: fb.createdAt });
          }
        }
        return {
          conversationId: c.id,
          subjectName: c.subjectName,
          classLevel: c.classLevel,
          chapterName: c.chapterName,
          messages: scoped.map((m) => {
            const ev = evidenceByMsg.get(m.id);
            return {
              id: m.id,
              role: m.role,
              content: ev ? ev.answerContent : m.content,
              isFlagged: m.isFlagged,
              explanationMode: m.explanationMode,
              imageUrl: m.imageUrl ?? m.attachment?.url,
              attachment: m.attachment ?? null,
              replyToMessageId: m.replyToMessageId,
              referenceAttachmentId: m.referenceAttachmentId,
              groundingStatus: ev ? ev.groundingStatus : m.groundingStatus,
              citations: ev ? ev.citations : m.citations,
              visuals: ev ? ev.visuals : m.visuals,
              createdAt: ev ? ev.answerCreatedAt : m.createdAt,
            };
          }),
          reportEvidences: scoped
            .filter((m) => m.isFlagged && m.role === 'assistant')
            .map((m) => {
              const ev = evidenceByMsg.get(m.id);
              const fb = fbByMsg.get(m.id);
              return (
                ev || {
                  messageId: m.id,
                  conversationId: c.id,
                  schoolId,
                  answerContent: m.content,
                  answerCreatedAt: m.createdAt,
                  groundingStatus: m.groundingStatus,
                  citations: m.citations,
                  visuals: m.visuals,
                  reportCategory: fb?.reportCategory || 'incorrect_explanation',
                  reportReason: fb?.reportReason,
                  reportedAt: fb?.createdAt || m.createdAt,
                }
              );
            }),
          corrections,
          reviewHistory,
        };
      })
      .filter((item) => {
        if (
          req.user!.role === 'teacher' &&
          !isWithinTeacherScope(req.user, item.subjectName, item.classLevel)
        ) {
          return false;
        }
        if (statusFilter === 'all') return true;
        const flaggedIds = item.messages.filter((m) => m.isFlagged && m.role === 'assistant').map((m) => m.id);
        return flaggedIds.some((mid) => {
          const corr = item.corrections.find((c) => c.messageId === mid);
          const effectiveStatus: ReportWorkflowStatus = corr ? corr.reviewStatus : 'pending';
          if (statusFilter === 'queue') {
            return effectiveStatus !== 'resolved';
          }
          return effectiveStatus === statusFilter;
        });
      });

    return res.json({ success: true, data: items });
  }

  try {
    const { data: flaggedRows, error } = await supabase!
      .from('messages')
      .select('id, conversation_id, created_at, conversations!inner(id, school_id, subjects(name, class_level), chapters(name))')
      .eq('is_flagged', true)
      .eq('role', 'assistant')
      .eq('conversations.school_id', schoolId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw error;

    const convoIds = Array.from(
      new Set((flaggedRows || []).map((r: { conversation_id: string }) => r.conversation_id))
    );

    if (convoIds.length === 0) {
      return res.json({ success: true, data: [] });
    }

    const flaggedMsgIds = (flaggedRows || []).map((r: { id: string }) => r.id);

    const [{ data: allMsgs, error: msgErr }, { data: allAtts }, { data: allCorrections, error: corrErr }, { data: allFeedbacks }] =
      await Promise.all([
        supabase!
          .from('messages')
          .select(
            'id, conversation_id, role, content, is_flagged, explanation_mode, image_url, reply_to_message_id, reference_attachment_id, grounding_status, citations, visuals, created_at'
          )
          .in('conversation_id', convoIds)
          .order('created_at', { ascending: true }),
        supabase!
          .from('message_attachments')
          .select('id, message_id, mime_type, size_bytes')
          .in('conversation_id', convoIds)
          .eq('school_id', schoolId),
        supabase!
          .from('teacher_corrections')
          .select('*')
          .in('conversation_id', convoIds)
          .eq('school_id', schoolId),
        flaggedMsgIds.length > 0
          ? supabase!
              .from('answer_feedback')
              .select('message_id, feedback_type, comment, created_at')
              .in('message_id', flaggedMsgIds)
              .order('created_at', { ascending: false })
          : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
      ]);

    if (msgErr) throw msgErr;
    if (corrErr) throw corrErr;

    // Optional Migration 007 immutable evidence lookup (graceful fallback if 007 not yet executed in cloud)
    const evidenceByMsgId = new Map<string, ReportEvidenceSnapshot>();
    try {
      const { data: evRows, error: evErr } = await supabase!
        .from('reported_answer_evidence')
        .select('*')
        .in('conversation_id', convoIds)
        .eq('school_id', schoolId)
        .order('created_at', { ascending: false });
      if (!evErr && Array.isArray(evRows)) {
        for (const row of evRows as Array<Record<string, unknown>>) {
          const mid = row.message_id as string;
          if (!evidenceByMsgId.has(mid)) {
            evidenceByMsgId.set(mid, {
              id: row.id as string,
              schoolId: row.school_id as string,
              conversationId: row.conversation_id as string,
              messageId: mid,
              questionMessageId: (row.question_message_id as string | null) ?? undefined,
              questionContent: (row.question_content as string | null) ?? undefined,
              questionImageUrl: (row.question_image_url as string | null) ?? undefined,
              answerContent: row.answer_content as string,
              answerCreatedAt: row.answer_created_at as string,
              groundingStatus: (row.grounding_status as ReportEvidenceSnapshot['groundingStatus'] | null) ?? undefined,
              citations: Array.isArray(row.citations) ? (row.citations as ReportEvidenceSnapshot['citations']) : undefined,
              visuals: Array.isArray(row.visuals) ? (row.visuals as ReportEvidenceSnapshot['visuals']) : undefined,
              reportCategory: row.report_category as ReportCategory,
              reportReason: (row.report_reason as string | null) ?? undefined,
              reportedAt: row.created_at as string,
            });
          }
        }
      }
    } catch { /* Migration 007 not present yet — fall back to answer_feedback + message snapshot */ }

    const fbByMsgId = new Map<string, { reportCategory: ReportCategory; reportReason?: string; createdAt: string }>();
    for (const f of (allFeedbacks || []) as Array<Record<string, unknown>>) {
      const mid = f.message_id as string;
      if (!fbByMsgId.has(mid) && f.feedback_type !== 'helpful') {
        const parsed = parseFeedbackCategoryAndReason((f.comment as string | null) ?? undefined);
        fbByMsgId.set(mid, { ...parsed, createdAt: f.created_at as string });
      }
    }

    const attByMsgId = new Map<string, ReturnType<typeof mapAttachmentRow>>();
    for (const a of allAtts || []) {
      const rec = a as Record<string, unknown>;
      attByMsgId.set(rec.message_id as string, mapAttachmentRow(rec));
    }

    const msgsByConvo = new Map<string, Array<Record<string, unknown>>>();
    for (const m of allMsgs || []) {
      const rec = m as Record<string, unknown>;
      const cid = rec.conversation_id as string;
      const list = msgsByConvo.get(cid) || [];
      list.push(rec);
      msgsByConvo.set(cid, list);
    }

    const corrsByConvo = new Map<string, Array<Record<string, unknown>>>();
    for (const c of allCorrections || []) {
      const rec = c as Record<string, unknown>;
      const cid = rec.conversation_id as string;
      const list = corrsByConvo.get(cid) || [];
      list.push(rec);
      corrsByConvo.set(cid, list);
    }

    const historyByConvo = new Map<string, ReportReviewHistoryItem[]>();
    try {
      const { data: histRows, error: histErr } = await supabase!
        .from('report_review_history')
        .select('*')
        .in('conversation_id', convoIds)
        .eq('school_id', schoolId)
        .order('created_at', { ascending: false });
      if (!histErr && Array.isArray(histRows)) {
        for (const hr of histRows as Array<Record<string, unknown>>) {
          const cid = hr.conversation_id as string;
          const list = historyByConvo.get(cid) || [];
          list.push({
            id: hr.id as string,
            correctionId: hr.correction_id as string,
            schoolId: hr.school_id as string,
            conversationId: cid,
            messageId: hr.message_id as string,
            reviewerId: (hr.reviewer_id as string | null) ?? '',
            action: hr.action as ReviewAction,
            reviewStatus: hr.review_status as ReportWorkflowStatus,
            issueCategory: (hr.issue_category as TeacherIssueCategory | null) ?? undefined,
            mistakeExplanation: (hr.mistake_explanation as string | null) ?? undefined,
            correctedExplanation: (hr.corrected_explanation as string | null) ?? undefined,
            remainingContentVerified: Boolean(hr.remaining_content_verified),
            version: Number(hr.version),
            createdAt: hr.created_at as string,
          });
          historyByConvo.set(cid, list);
        }
      }
    } catch {
      /* Migration 009 review history optional until applied in cloud */
    }

    const items = convoIds
      .map((convoId) => {
        const convoMsgs = (msgsByConvo.get(convoId) || []) as Array<{
          id: string;
          role: string;
          content: string;
          is_flagged?: boolean;
          explanation_mode?: string | null;
          image_url?: string | null;
          reply_to_message_id?: string | null;
          reference_attachment_id?: string | null;
          grounding_status?: string | null;
          citations?: unknown[] | null;
          visuals?: unknown[] | null;
          created_at: string;
        }>;
        const scoped = extractFlaggedReviewMessages(convoMsgs);
        const meta = (flaggedRows || []).find(
          (r: { conversation_id: string }) => r.conversation_id === convoId
        ) as {
          conversations?: {
            subjects?: { name?: string; class_level?: number } | null;
            chapters?: { name?: string } | null;
          };
        } | undefined;

        return {
          conversationId: convoId,
          subjectName: meta?.conversations?.subjects?.name,
          classLevel: meta?.conversations?.subjects?.class_level,
          chapterName: meta?.conversations?.chapters?.name,
          messages: scoped.map((m) => {
            const att = attByMsgId.get(m.id) ?? null;
            const ev = evidenceByMsgId.get(m.id);
            return {
              id: m.id,
              role: m.role,
              content: ev ? ev.answerContent : m.content,
              isFlagged: Boolean(m.is_flagged),
              explanationMode: m.explanation_mode ?? undefined,
              imageUrl: m.image_url ?? att?.url ?? undefined,
              attachment: att,
              replyToMessageId: m.reply_to_message_id ?? undefined,
              referenceAttachmentId: m.reference_attachment_id ?? undefined,
              groundingStatus: ev ? ev.groundingStatus : (m.grounding_status ?? undefined),
              citations: ev ? ev.citations : (Array.isArray(m.citations) ? m.citations : undefined),
              visuals: ev ? ev.visuals : (Array.isArray(m.visuals) ? m.visuals : undefined),
              createdAt: ev ? ev.answerCreatedAt : m.created_at,
            };
          }),
          reportEvidences: scoped
            .filter((m) => Boolean(m.is_flagged) && m.role === 'assistant')
            .map((m) => {
              const ev = evidenceByMsgId.get(m.id);
              const fb = fbByMsgId.get(m.id);
              return (
                ev || {
                  messageId: m.id,
                  conversationId: convoId,
                  schoolId,
                  answerContent: m.content,
                  answerCreatedAt: m.created_at,
                  groundingStatus: (m.grounding_status as ReportEvidenceSnapshot['groundingStatus'] | null) ?? undefined,
                  citations: Array.isArray(m.citations)
                    ? (m.citations as ReportEvidenceSnapshot['citations'])
                    : undefined,
                  visuals: Array.isArray(m.visuals) ? (m.visuals as ReportEvidenceSnapshot['visuals']) : undefined,
                  reportCategory: fb?.reportCategory || 'incorrect_explanation',
                  reportReason: fb?.reportReason,
                  reportedAt: fb?.createdAt || m.created_at,
                }
              );
            }),
          corrections: (corrsByConvo.get(convoId) || []).map((c) => mapSupabaseCorrectionRow(c)),
          reviewHistory: historyByConvo.get(convoId) || [],
        };
      })
      .filter((item) => {
        if (
          req.user!.role === 'teacher' &&
          !isWithinTeacherScope(req.user, item.subjectName, item.classLevel)
        ) {
          return false;
        }
        if (statusFilter === 'all') return true;
        const flaggedIds = item.messages.filter((m) => Boolean(m.isFlagged) && m.role === 'assistant').map((m) => m.id);
        return flaggedIds.some((mid) => {
          const corr = item.corrections.find((c) => c.messageId === mid);
          const effectiveStatus: ReportWorkflowStatus = corr ? corr.reviewStatus : 'pending';
          if (statusFilter === 'queue') {
            return effectiveStatus !== 'resolved';
          }
          return effectiveStatus === statusFilter;
        });
      });

    return res.json({ success: true, data: items });
  } catch (err) {
    console.error('[Teacher Flagged GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to load flagged items' });
  }
}

export async function submitTeacherReview(req: Request, res: Response) {
  const conversationId = req.params['conversationId'] as string;
  const messageId = req.params['messageId'] as string;
  const body = req.body as {
    action?: ReviewAction;
    status?: 'approved_as_is' | 'corrected';
    issueCategory?: TeacherIssueCategory;
    mistakeExplanation?: string;
    correctedExplanation?: string;
    followupRecommendation?: string;
    remainingContentVerified?: boolean;
    expectedVersion?: number;
    removeCorrectionDiagram?: boolean;
    correctionDiagramCaption?: string;
    reportId?: string;
  };
  const action: ReviewAction =
    body.action || (body.status === 'approved_as_is' || body.status === 'corrected' ? 'resolve' : 'send_feedback');

  const schoolId = req.user!.schoolId;
  const teacherId = req.user!.id;
  const teacherName = req.user!.fullName;
  const diagramFile = req.file
    ? { buffer: req.file.buffer, mimeType: req.file.mimetype }
    : undefined;

  if (body.status === 'corrected' && !body.action && !body.correctedExplanation?.trim() && !body.mistakeExplanation?.trim() && !diagramFile) {
    return res.status(400).json({
      success: false,
      error: 'Please provide a corrected explanation when status is corrected.',
    });
  }

  if (isDemoMode) {
    const convo = demoStore.conversations.find(
      (c) => c.id === conversationId && c.schoolId === schoolId
    );
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    const msg = convo.messages.find(
      (m) => m.id === messageId && m.role === 'assistant' && m.isFlagged
    );
    if (!msg) {
      return res.status(404).json({ success: false, error: 'Flagged assistant message not found' });
    }
    if (
      req.user!.role === 'teacher' &&
      !isWithinTeacherScope(req.user, convo.subjectName, convo.classLevel)
    ) {
      return res.status(403).json({
        success: false,
        error: 'Teachers can only review reported doubts within their assigned subjects and classes.',
      });
    }

    const result = await applyDemoReviewTransition({
      schoolId,
      conversationId,
      messageId,
      teacherId,
      teacherName,
      studentId: convo.studentId,
      subjectName: convo.subjectName,
      input: {
        action,
        legacyStatus: body.status,
        issueCategory: body.issueCategory,
        mistakeExplanation: body.mistakeExplanation,
        correctedExplanation: body.correctedExplanation,
        followupRecommendation: body.followupRecommendation,
        remainingContentVerified: body.remainingContentVerified,
        expectedVersion: body.expectedVersion,
        removeCorrectionDiagram: body.removeCorrectionDiagram,
        correctionDiagramCaption: body.correctionDiagramCaption,
        diagramFile,
        reportId: body.reportId,
      },
    });

    if (result.conflict) {
      return res.status(409).json({
        success: false,
        error: 'This report was updated by another reviewer. Refresh to see the latest version.',
        data: { currentVersion: result.currentVersion, currentStatus: result.currentStatus },
      });
    }
    if (result.validationError) {
      return res.status(400).json({ success: false, error: result.validationError });
    }

    await recordAuditLog({
      schoolId,
      actorId: teacherId,
      actorRole: req.user!.role,
      action: !body.action && body.status ? `teacher.review.${body.status}` : `teacher.review.${action}`,
      targetType: 'message',
      targetId: messageId,
      metadata: {
        conversationId,
        reviewStatus: result.entry?.reviewStatus,
        issueCategory: result.entry?.issueCategory,
        version: result.entry?.version,
      },
    });

    return res.status(201).json({
      success: true,
      data: {
        ...result.entry,
        historyItem: result.historyItem,
        notificationCreated: result.notificationCreated,
      },
    });
  }

  if (!isUuid(conversationId) || !isUuid(messageId)) {
    return res.status(404).json({ success: false, error: 'Flagged message not found' });
  }

  try {
    const { data: msg } = await supabase!
      .from('messages')
      .select('id, role, is_flagged, conversations!inner(school_id, student_id, subjects(name, class_level))')
      .eq('id', messageId)
      .eq('conversation_id', conversationId)
      .single();

    if (!msg || !msg.is_flagged || msg.role !== 'assistant') {
      return res.status(404).json({ success: false, error: 'Flagged assistant message not found' });
    }
    const conv = msg.conversations as unknown as {
      school_id: string;
      student_id: string;
      subjects?: { name?: string; class_level?: number } | null;
    };
    if (conv.school_id !== schoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    if (
      req.user!.role === 'teacher' &&
      !isWithinTeacherScope(req.user, conv.subjects?.name, conv.subjects?.class_level)
    ) {
      return res.status(403).json({
        success: false,
        error: 'Teachers can only review reported doubts within their assigned subjects and classes.',
      });
    }

    const result = await applySupabaseReviewTransition({
      schoolId,
      conversationId,
      messageId,
      teacherId,
      teacherName,
      studentId: conv.student_id,
      subjectName: conv.subjects?.name,
      input: {
        action,
        legacyStatus: body.status,
        issueCategory: body.issueCategory,
        mistakeExplanation: body.mistakeExplanation,
        correctedExplanation: body.correctedExplanation,
        followupRecommendation: body.followupRecommendation,
        remainingContentVerified: body.remainingContentVerified,
        expectedVersion: body.expectedVersion,
        removeCorrectionDiagram: body.removeCorrectionDiagram,
        correctionDiagramCaption: body.correctionDiagramCaption,
        diagramFile,
        reportId: body.reportId,
      },
    });

    if (result.conflict) {
      return res.status(409).json({
        success: false,
        error: 'This report was updated by another reviewer. Refresh to see the latest version.',
        data: { currentVersion: result.currentVersion, currentStatus: result.currentStatus },
      });
    }
    if (result.validationError) {
      return res.status(400).json({ success: false, error: result.validationError });
    }

    await recordAuditLog({
      schoolId,
      actorId: teacherId,
      actorRole: req.user!.role,
      action: !body.action && body.status ? `teacher.review.${body.status}` : `teacher.review.${action}`,
      targetType: 'message',
      targetId: messageId,
      metadata: {
        conversationId,
        reviewStatus: result.entry?.reviewStatus,
        issueCategory: result.entry?.issueCategory,
        version: result.entry?.version,
      },
    });

    return res.status(201).json({
      success: true,
      data: {
        ...result.entry,
        historyItem: result.historyItem,
        notificationCreated: result.notificationCreated,
      },
    });
  } catch (err) {
    console.error('[Teacher Review POST]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to submit teacher review' });
  }
}

export async function getAggregatedDoubtInsights(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;

  // Privacy-preserving aggregation: counts by subject/class/chapter ONLY — no student PII or chat text
  if (isDemoMode) {
    const bucketMap = new Map<
      string,
      { subjectName: string; classLevel: number; chapterName: string; doubtCount: number; flaggedCount: number }
    >();

    for (const c of demoStore.conversations) {
      if (c.schoolId !== schoolId) continue;
      if (req.user!.role === 'teacher' && !isWithinTeacherScope(req.user, c.subjectName, c.classLevel)) {
        continue;
      }
      const chapter = c.chapterName || 'General / Unassigned';
      const key = `${c.classLevel}:${c.subjectName}:${chapter}`;
      const existing = bucketMap.get(key) || {
        subjectName: c.subjectName,
        classLevel: c.classLevel,
        chapterName: chapter,
        doubtCount: 0,
        flaggedCount: 0,
      };
      existing.doubtCount += c.messages.filter((m) => m.role === 'user').length;
      existing.flaggedCount += c.messages.filter((m) => m.isFlagged).length;
      bucketMap.set(key, existing);
    }

    const topics = Array.from(bucketMap.values()).sort((a, b) => b.doubtCount - a.doubtCount);
    return res.json({ success: true, data: topics });
  }

  try {
    const bucketMap = new Map<
      string,
      { subjectName: string; classLevel: number; chapterName: string; doubtCount: number; flaggedCount: number }
    >();

    // Paginate cleanly across school conversations so pilot growth beyond 200 convos never silently truncates insights
    const PAGE_SIZE = 200;
    for (let page = 0; page < 10; page++) {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data: convos, error } = await supabase!
        .from('conversations')
        .select('id, subjects(name, class_level), chapters(name), messages(role, is_flagged)')
        .eq('school_id', schoolId)
        .order('updated_at', { ascending: false })
        .range(from, to);

      if (error) throw error;
      const rows = convos || [];
      for (const raw of rows) {
        const c = raw as unknown as {
          subjects?: { name?: string; class_level?: number } | null;
          chapters?: { name?: string } | null;
          messages?: Array<{ role: string; is_flagged?: boolean }>;
        };
        const subjectName = c.subjects?.name || 'Unknown';
        const classLevel = c.subjects?.class_level || 12;
        if (
          req.user!.role === 'teacher' &&
          !isWithinTeacherScope(req.user, subjectName, classLevel)
        ) {
          continue;
        }
        const chapterName = c.chapters?.name || 'General / Unassigned';
        const key = `${classLevel}:${subjectName}:${chapterName}`;
        const existing = bucketMap.get(key) || {
          subjectName,
          classLevel,
          chapterName,
          doubtCount: 0,
          flaggedCount: 0,
        };
        existing.doubtCount += (c.messages || []).filter((m) => m.role === 'user').length;
        existing.flaggedCount += (c.messages || []).filter((m) => m.is_flagged).length;
        bucketMap.set(key, existing);
      }
      if (rows.length < PAGE_SIZE) break;
    }

    return res.json({
      success: true,
      data: Array.from(bucketMap.values()).sort((a, b) => b.doubtCount - a.doubtCount),
    });
  } catch (err) {
    console.error('[Teacher Insights GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load aggregated insights' });
  }
}
