import { ChangeEvent, useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  ImagePlus,
  Loader2,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  REPORT_CATEGORY_LABELS,
  TEACHER_ISSUE_LABELS,
  type ExplanationMode,
  type GroundingStatus,
  type MessageVisual,
  type ReportEvidenceSnapshot,
  type ReportReviewHistoryItem,
  type ReportWorkflowStatus,
  type SourceCitation,
  type TeacherIssueCategory,
  type TeacherReviewEntry,
} from '@doubtsolver/shared';
import { teacherApi, type ReviewFlaggedPayload } from '../../services/api';
import AuthenticatedImage from '../chat/AuthenticatedImage';
import MessageBubble from '../chat/MessageBubble';

export interface FlaggedMsgItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isFlagged: boolean;
  explanationMode?: ExplanationMode;
  imageUrl?: string;
  replyToMessageId?: string;
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
  createdAt?: string;
}

interface Props {
  conversationId: string;
  flaggedMsg: FlaggedMsgItem;
  questionText?: string;
  questionImg?: string;
  evidence?: ReportEvidenceSnapshot;
  existingCorrection?: TeacherReviewEntry;
  history: ReportReviewHistoryItem[];
  onReviewUpdated: () => void;
}

const STATUS_BADGE: Record<ReportWorkflowStatus, { label: string; className: string }> = {
  pending: { label: 'Pending Review', className: 'bg-amber-100 text-amber-800' },
  in_review: { label: 'In Review', className: 'bg-blue-100 text-blue-800' },
  resolved: { label: 'Resolved', className: 'bg-emerald-100 text-emerald-800' },
  reopened: { label: 'Reopened', className: 'bg-purple-100 text-purple-800' },
};

const ACTION_LABELS: Record<ReportReviewHistoryItem['action'], string> = {
  start_review: 'Started review',
  save_draft: 'Saved draft feedback',
  send_feedback: 'Sent feedback to student',
  resolve: 'Marked resolved',
  reopen: 'Reopened report',
};

export default function ReportedAnswerReviewCard({
  conversationId,
  flaggedMsg,
  questionText,
  questionImg,
  evidence,
  existingCorrection,
  history,
  onReviewUpdated,
}: Props) {
  const workflowStatus: ReportWorkflowStatus = existingCorrection?.reviewStatus || 'pending';
  const isResolved = workflowStatus === 'resolved';

  const [issueCategory, setIssueCategory] = useState<TeacherIssueCategory>(
    existingCorrection?.issueCategory || 'wrong_explanation'
  );
  const [mistakeExplanation, setMistakeExplanation] = useState(
    existingCorrection?.mistakeExplanation || ''
  );
  const [correctedExplanation, setCorrectedExplanation] = useState(
    existingCorrection?.correctedExplanation || ''
  );
  const [followupRecommendation, setFollowupRecommendation] = useState(
    existingCorrection?.followupRecommendation || ''
  );
  const [remainingContentVerified, setRemainingContentVerified] = useState(
    Boolean(existingCorrection?.remainingContentVerified ?? false)
  );
  const [diagramFile, setDiagramFile] = useState<File | null>(null);
  const [diagramCaption, setDiagramCaption] = useState(
    existingCorrection?.correctionDiagram?.caption || ''
  );
  const [removeExistingDiagram, setRemoveExistingDiagram] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [conflictDetected, setConflictDetected] = useState(false);

  // Sync form state when server record updates cleanly
  useEffect(() => {
    setIssueCategory(existingCorrection?.issueCategory || 'wrong_explanation');
    setMistakeExplanation(existingCorrection?.mistakeExplanation || '');
    setCorrectedExplanation(existingCorrection?.correctedExplanation || '');
    setFollowupRecommendation(existingCorrection?.followupRecommendation || '');
    setRemainingContentVerified(Boolean(existingCorrection?.remainingContentVerified ?? false));
    setDiagramCaption(existingCorrection?.correctionDiagram?.caption || '');
    setRemoveExistingDiagram(false);
    setDiagramFile(null);
  }, [existingCorrection?.id, existingCorrection?.version, existingCorrection?.reviewStatus]);

  const reviewMutation = useMutation({
    mutationFn: (payload: ReviewFlaggedPayload) =>
      teacherApi.reviewFlagged(conversationId, flaggedMsg.id, payload),
    onSuccess: (res, vars) => {
      setActionError('');
      setConflictDetected(false);
      setDiagramFile(null);
      if (vars.action === 'start_review') {
        setActionNotice('Report moved to In Review.');
      } else if (vars.action === 'save_draft') {
        setActionNotice('Draft saved (not yet sent to student).');
      } else if (vars.action === 'send_feedback') {
        setActionNotice('Teacher feedback saved and in-app notification sent to student.');
      } else if (vars.action === 'resolve') {
        setActionNotice(
          res.data?.data?.notificationCreated
            ? 'Report marked Resolved and student notified.'
            : 'Report marked Resolved.'
        );
      } else if (vars.action === 'reopen') {
        setActionNotice('Report reopened and returned to the review queue.');
      }
      onReviewUpdated();
    },
    onError: (err: unknown) => {
      const resp = (err as { response?: { status?: number; data?: { error?: string } } })?.response;
      if (resp?.status === 409) {
        setConflictDetected(true);
      }
      setActionNotice('');
      setActionError(resp?.data?.error || 'Failed to update report review.');
    },
  });

  function handleDiagramSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setActionError('Please choose a PNG, JPEG, or WebP diagram image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setActionError('Corrected diagram must be 5 MB or smaller.');
      return;
    }
    setActionError('');
    setRemoveExistingDiagram(false);
    setDiagramFile(file);
  }

  function submitAction(action: ReviewFlaggedPayload['action'], legacyStatus?: 'approved_as_is') {
    setActionError('');
    setActionNotice('');
    reviewMutation.mutate({
      action,
      status: legacyStatus,
      issueCategory,
      mistakeExplanation,
      correctedExplanation,
      followupRecommendation,
      remainingContentVerified,
      expectedVersion: existingCorrection?.version,
      removeCorrectionDiagram: removeExistingDiagram || undefined,
      correctionDiagramCaption: diagramCaption,
      diagramFile,
      reportId: evidence?.id,
    });
  }

  const categoryLabel = evidence?.reportCategory
    ? REPORT_CATEGORY_LABELS[evidence.reportCategory] || evidence.reportCategory
    : 'Incorrect scientific explanation';
  const answerTs = evidence?.answerCreatedAt || flaggedMsg.createdAt;
  const reportedTs = evidence?.reportedAt;
  const badge = STATUS_BADGE[workflowStatus];

  const hasCorrectionSubstance = Boolean(
    mistakeExplanation.trim() ||
      correctedExplanation.trim() ||
      diagramFile ||
      (!removeExistingDiagram && existingCorrection?.correctionDiagram)
  );

  return (
    <div
      data-testid={`reported-card-${flaggedMsg.id}`}
      className="border border-gray-200 rounded-xl p-4 space-y-3 bg-gray-50/40"
    >
      {/* Metadata Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 font-medium">
            {categoryLabel}
          </span>
          <span className={`px-2 py-0.5 rounded-full font-semibold ${badge.className}`}>
            {badge.label}
          </span>
          {existingCorrection?.isDraft && (
            <span className="px-2 py-0.5 rounded-full bg-gray-200 text-gray-700 font-medium">
              Draft (Not sent to student)
            </span>
          )}
          {existingCorrection?.sentToStudentAt && !existingCorrection.isDraft && (
            <span className="px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 font-medium">
              Student Notified
            </span>
          )}
        </div>
        <div className="text-gray-500 flex flex-wrap gap-3">
          {answerTs && <span>Answered: {new Date(answerTs).toLocaleString()}</span>}
          {reportedTs && <span>Reported: {new Date(reportedTs).toLocaleString()}</span>}
        </div>
      </div>

      {/* Student Report Reason & Original Question */}
      {evidence?.reportReason && (
        <p className="text-xs text-red-900 bg-red-50/80 border border-red-100 rounded-lg px-2.5 py-1.5">
          <span className="font-semibold">Student report reason: </span>
          {evidence.reportReason}
        </p>
      )}
      {(questionText || questionImg) && (
        <div className="bg-white border border-gray-100 p-3 rounded-lg text-xs text-gray-700 space-y-2">
          {questionText && (
            <div>
              <span className="font-semibold">Student question: </span>
              {questionText}
            </div>
          )}
          {questionImg && (
            <div className="space-y-1">
              <span className="inline-block text-[10px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                Student Question Attachment (USER_UPLOADED_IMAGE)
              </span>
              <AuthenticatedImage
                src={questionImg}
                alt="Reported student question image"
                unavailableLabel="Visual evidence unavailable"
                className="max-w-xs rounded-lg border border-gray-200"
              />
            </div>
          )}
        </div>
      )}

      {/* Original Reported AI Answer (Immutable Evidence Snapshot) */}
      <div className="bg-red-50/40 border border-red-100 p-3 rounded-lg space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-block text-xs font-semibold text-red-700">
            Reported AI answer (exact snapshot — Original Reported Figure preserved)
          </span>
        </div>
        <MessageBubble
          message={{
            ...flaggedMsg,
            content: evidence?.answerContent || flaggedMsg.content,
            visuals: evidence?.visuals ?? flaggedMsg.visuals,
            citations: evidence?.citations ?? flaggedMsg.citations,
            groundingStatus: evidence?.groundingStatus ?? flaggedMsg.groundingStatus,
            conversationId,
            role: 'assistant',
            createdAt: answerTs || new Date().toISOString(),
          }}
          readOnly
        />
      </div>

      {/* Existing Teacher Correction Summary */}
      {existingCorrection && !existingCorrection.isDraft && (
        <div className="bg-teal-50/80 border border-teal-200 p-3 rounded-lg text-xs text-teal-950 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-teal-900">
              Teacher Correction ({TEACHER_ISSUE_LABELS[existingCorrection.issueCategory]})
            </span>
            <span className="text-[11px] text-teal-700">
              v{existingCorrection.version}
              {existingCorrection.sentToStudentAt
                ? ` · Sent ${new Date(existingCorrection.sentToStudentAt).toLocaleString()}`
                : ''}
            </span>
          </div>
          {existingCorrection.mistakeExplanation && (
            <p>
              <span className="font-semibold">What was wrong: </span>
              {existingCorrection.mistakeExplanation}
            </p>
          )}
          {existingCorrection.correctedExplanation && (
            <p>
              <span className="font-semibold">Corrected explanation: </span>
              {existingCorrection.correctedExplanation}
            </p>
          )}
          {existingCorrection.correctionDiagram && !removeExistingDiagram && (
            <div className="space-y-1">
              <span className="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full bg-teal-100 text-teal-900">
                Teacher Corrected Diagram
              </span>
              <AuthenticatedImage
                src={existingCorrection.correctionDiagram.url}
                alt={existingCorrection.correctionDiagram.caption || 'Teacher Corrected Diagram'}
                unavailableLabel="Teacher diagram unavailable"
                className="max-w-xs rounded-lg border border-teal-200"
              />
            </div>
          )}
          <div className="flex items-center gap-1.5 text-[11px] text-gray-700">
            {existingCorrection.remainingContentVerified ? (
              <>
                <ShieldCheck size={13} className="text-emerald-600" />
                <span>Remaining AI content independently verified.</span>
              </>
            ) : (
              <>
                <AlertTriangle size={13} className="text-amber-600" />
                <span>Remaining AI content has NOT been independently verified.</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Error / Conflict / Success Feedback */}
      {actionError && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
          <span className="flex items-center gap-1.5">
            <AlertCircle size={14} className="flex-shrink-0" />
            {actionError}
          </span>
          {conflictDetected && (
            <button
              type="button"
              onClick={() => {
                setConflictDetected(false);
                setActionError('');
                onReviewUpdated();
              }}
              className="px-2.5 py-1 bg-red-600 text-white rounded-md text-[11px] font-medium"
            >
              Refresh Queue
            </button>
          )}
        </div>
      )}
      {actionNotice && (
        <div className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          <CheckCircle2 size={14} className="flex-shrink-0" />
          {actionNotice}
        </div>
      )}

      {/* Resolved Action Bar OR Active Teacher Review Form */}
      {isResolved ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-xs text-emerald-700 font-medium flex items-center gap-1.5">
            <CheckCircle2 size={14} />
            Resolved
            {existingCorrection?.resolvedAt
              ? ` on ${new Date(existingCorrection.resolvedAt).toLocaleString()}`
              : ''}
            {' — historical evidence retained.'}
          </span>
          <button
            type="button"
            onClick={() => submitAction('reopen')}
            disabled={reviewMutation.isPending}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 text-white rounded-lg text-xs font-medium hover:bg-purple-700 disabled:opacity-50"
          >
            <RotateCcw size={13} />
            Reopen Report
          </button>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-gray-900">
              Teacher Review & Student Feedback
            </h4>
            {workflowStatus === 'pending' && (
              <button
                type="button"
                onClick={() => submitAction('start_review')}
                disabled={reviewMutation.isPending}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 text-blue-700 border border-blue-200 rounded-lg text-[11px] font-medium hover:bg-blue-100"
              >
                <Clock size={12} />
                Start Review
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-gray-700 mb-1">
                Issue Category
              </label>
              <select
                value={issueCategory}
                onChange={(e) => setIssueCategory(e.target.value as TeacherIssueCategory)}
                className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs bg-white"
              >
                {(Object.entries(TEACHER_ISSUE_LABELS) as Array<[TeacherIssueCategory, string]>).map(
                  ([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  )
                )}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-gray-700 mb-1">
                Optional Next Step / Follow-up
              </label>
              <input
                type="text"
                value={followupRecommendation}
                onChange={(e) => setFollowupRecommendation(e.target.value)}
                placeholder="e.g., Revise NCERT Fig 9.21 refraction rays"
                className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs bg-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-gray-700 mb-1">
              What was wrong in the AI answer
            </label>
            <textarea
              rows={2}
              value={mistakeExplanation}
              onChange={(e) => setMistakeExplanation(e.target.value)}
              placeholder="Explain clearly why the answer or figure was wrong (e.g., It showed a Kepler orbit instead of a prism)..."
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs bg-white"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-gray-700 mb-1">
              Corrected Explanation (optional — Markdown & LaTeX supported)
            </label>
            <textarea
              rows={3}
              value={correctedExplanation}
              onChange={(e) => setCorrectedExplanation(e.target.value)}
              placeholder="Write the verified textbook/teacher explanation or corrected formula..."
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs bg-white"
            />
          </div>

          {/* Optional Teacher Corrected Diagram Upload */}
          <div className="border border-dashed border-gray-200 rounded-lg p-3 space-y-2 bg-gray-50/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-gray-700 flex items-center gap-1.5">
                <ImagePlus size={13} className="text-teal-600" />
                Teacher-Approved Replacement Diagram (Optional — PNG/JPG/WebP, max 5 MB)
              </label>
              {((existingCorrection?.correctionDiagram && !removeExistingDiagram) || diagramFile) && (
                <button
                  type="button"
                  onClick={() => {
                    setDiagramFile(null);
                    setRemoveExistingDiagram(true);
                    setDiagramCaption('');
                  }}
                  className="inline-flex items-center gap-1 text-[11px] text-red-600 hover:text-red-700"
                >
                  <Trash2 size={11} />
                  Remove diagram
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleDiagramSelect}
                className="text-xs text-gray-600 file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-medium file:bg-teal-50 file:text-teal-700"
              />
              <input
                type="text"
                value={diagramCaption}
                onChange={(e) => setDiagramCaption(e.target.value)}
                placeholder="Diagram caption (e.g., Dispersion of white light by glass prism)"
                className="px-2.5 py-1 border border-gray-200 rounded-lg text-xs bg-white"
              />
            </div>
            {diagramFile && (
              <p className="text-[11px] text-teal-700 font-medium">
                Selected: {diagramFile.name} ({Math.round(diagramFile.size / 1024)} KB)
              </p>
            )}
          </div>

          {/* Explicit Partial Verification Toggle (Never Auto-Checked) */}
          <label className="flex items-start gap-2 text-xs text-gray-700 cursor-pointer bg-amber-50/60 border border-amber-100 rounded-lg px-3 py-2">
            <input
              type="checkbox"
              checked={remainingContentVerified}
              onChange={(e) => setRemainingContentVerified(e.target.checked)}
              className="mt-0.5 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
            />
            <span>
              <span className="font-semibold">Remaining AI content independently verified</span>
              <span className="block text-[11px] text-gray-500">
                Leave unchecked when fixing only the figure or one part — DoubtSolver AI will explicitly inform
                the student that remaining AI text was not independently verified.
              </span>
            </span>
          </label>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => submitAction('save_draft')}
              disabled={reviewMutation.isPending}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 text-gray-800 rounded-lg text-xs font-medium hover:bg-gray-200 disabled:opacity-50"
            >
              <Save size={13} />
              Save Draft
            </button>
            <button
              type="button"
              onClick={() => submitAction('send_feedback')}
              disabled={reviewMutation.isPending || !hasCorrectionSubstance}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-medium hover:bg-blue-700 disabled:opacity-50"
            >
              {reviewMutation.isPending ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Send size={13} />
              )}
              Send Feedback to Student
            </button>
            <button
              type="button"
              onClick={() => submitAction('resolve')}
              disabled={reviewMutation.isPending || !hasCorrectionSubstance}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-medium hover:bg-emerald-700 disabled:opacity-50"
            >
              <CheckCircle2 size={13} />
              Mark Resolved
            </button>
            <button
              type="button"
              onClick={() => submitAction('resolve', 'approved_as_is')}
              disabled={reviewMutation.isPending}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 text-gray-700 rounded-lg text-xs font-medium hover:bg-gray-50 disabled:opacity-50"
            >
              Approve As-Is & Resolve
            </button>
          </div>
        </div>
      )}

      {/* Review Action History */}
      {history.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-gray-600 hover:text-gray-900"
          >
            <History size={12} />
            {showHistory ? 'Hide' : 'Show'} Review History ({history.length})
          </button>
          {showHistory && (
            <div className="mt-2 border-l-2 border-gray-200 pl-3 space-y-2">
              {history.map((h) => (
                <div key={h.id} className="text-[11px] text-gray-600">
                  <span className="font-semibold text-gray-800">
                    {ACTION_LABELS[h.action] || h.action}
                  </span>{' '}
                  <span className="text-gray-400">
                    (v{h.version} · {new Date(h.createdAt).toLocaleString()})
                  </span>
                  {h.mistakeExplanation && (
                    <p className="text-gray-500 line-clamp-2">{h.mistakeExplanation}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
