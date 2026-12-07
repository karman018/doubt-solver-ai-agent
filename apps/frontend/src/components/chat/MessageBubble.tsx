import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  Bookmark,
  Flag,
  ThumbsUp,
  ChevronDown,
  ChevronUp,
  User,
  Atom,
  ShieldCheck,
  BookOpen,
  AlertTriangle,
  GraduationCap,
} from 'lucide-react';
import {
  Message,
  REPORT_CATEGORY_LABELS,
  TEACHER_ISSUE_LABELS,
  type GroundingStatus,
  type MessageVisual,
  type ReportCategory,
  type SourceCitation,
} from '@doubtsolver/shared';
import { formatRelativeTime, cn } from '../../lib/utils';
import AuthenticatedImage from './AuthenticatedImage';
import DiagramCard from './DiagramCard';

interface Props {
  message: Message;
  isSaved?: boolean;
  isHelpful?: boolean;
  onSave?: (messageId: string, note?: string) => void;
  onFlag?: (
    messageId: string,
    feedbackType?: 'incorrect' | 'unclear',
    comment?: string,
    reportCategory?: ReportCategory
  ) => void;
  onHelpful?: (messageId: string) => void;
  onModeChange?: (mode: string) => void;
  readOnly?: boolean;
}

const MODE_BUTTONS = [
  { mode: 'simple', label: 'Explain Simply', icon: '💡' },
  { mode: 'detailed', label: 'More Detail', icon: '📖' },
  { mode: 'steps', label: 'Show Steps', icon: '🔢' },
  { mode: 'exam', label: 'Exam Format', icon: '📝' },
  { mode: 'practice', label: 'Practice Q', icon: '✏️' },
];

export default function MessageBubble({
  message,
  isSaved = false,
  isHelpful = false,
  onSave,
  onFlag,
  onHelpful,
  onModeChange,
  readOnly = false,
}: Props) {
  const [actionsExpanded, setActionsExpanded] = useState(false);
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportCategory, setReportCategory] = useState<ReportCategory>('incorrect_explanation');
  const [reportComment, setReportComment] = useState('');
  const [showSaveNoteForm, setShowSaveNoteForm] = useState(false);
  const [saveNote, setSaveNote] = useState('');
  const isUser = message.role === 'user';
  const rawMsg = message as Message & {
    image_url?: string;
    is_flagged?: boolean;
    created_at?: string;
    grounding_status?: GroundingStatus;
  };
  const imageSrc = rawMsg.imageUrl || rawMsg.attachment?.url || rawMsg.image_url;
  const isFlagged = rawMsg.isFlagged || rawMsg.is_flagged;
  const createdAt = rawMsg.createdAt || rawMsg.created_at || new Date().toISOString();
  const groundingStatus = rawMsg.groundingStatus || rawMsg.grounding_status;
  const citations: SourceCitation[] = Array.isArray(rawMsg.citations) ? rawMsg.citations : [];
  const visuals: MessageVisual[] = Array.isArray(rawMsg.visuals) ? rawMsg.visuals : [];

  type ContentSegment =
    | { type: 'text'; key: string; text: string }
    | { type: 'visual'; key: string; visual: MessageVisual };

  const renderSegments: ContentSegment[] = [];
  if (!isUser) {
    const visualById = new Map(visuals.map((v) => [v.id, v]));
    const renderedIds = new Set<string>();
    const markerRe = /\[\[visual:([a-zA-Z0-9_-]+)\]\]/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = markerRe.exec(message.content)) !== null) {
      const textPart = message.content.slice(lastIndex, match.index).trim();
      if (textPart) {
        renderSegments.push({ type: 'text', key: `t-${lastIndex}`, text: textPart });
      }
      const vis = visualById.get(match[1]);
      if (vis && !renderedIds.has(vis.id)) {
        renderedIds.add(vis.id);
        renderSegments.push({ type: 'visual', key: `v-${vis.id}`, visual: vis });
      }
      lastIndex = match.index + match[0].length;
    }

    const tail = message.content.slice(lastIndex).trim();
    if (tail) {
      renderSegments.push({ type: 'text', key: `t-${lastIndex}`, text: tail });
    }

    // Place any remaining unreferenced visuals near the matching paragraph instead of hiding or dumping blindly
    const unplaced = visuals.filter((v) => !renderedIds.has(v.id));
    if (unplaced.length > 0 && renderSegments.length === 1 && renderSegments[0].type === 'text') {
      const blocks = renderSegments[0].text.split(/\n{2,}/);
      if (blocks.length > 1) {
        renderSegments.length = 0;
        const usedUnplaced = new Set<string>();
        blocks.forEach((blk, idx) => {
          renderSegments.push({ type: 'text', key: `blk-${idx}`, text: blk });
          for (const v of unplaced) {
            if (usedUnplaced.has(v.id)) continue;
            const hintRe = v.placementHint ? new RegExp(v.placementHint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
            if ((hintRe && hintRe.test(blk)) || idx === Math.min(blocks.length - 1, usedUnplaced.size)) {
              usedUnplaced.add(v.id);
              renderSegments.push({ type: 'visual', key: `v-${v.id}`, visual: v });
              break;
            }
          }
        });
        for (const v of unplaced) {
          if (!usedUnplaced.has(v.id)) {
            renderSegments.push({ type: 'visual', key: `v-${v.id}`, visual: v });
          }
        }
      } else {
        for (const v of unplaced) {
          renderSegments.push({ type: 'visual', key: `v-${v.id}`, visual: v });
        }
      }
    } else {
      for (const v of unplaced) {
        renderSegments.push({ type: 'visual', key: `v-${v.id}`, visual: v });
      }
    }
  }

  return (
    <div
      id={`msg-${message.id}`}
      className={cn('flex gap-3 message-enter', isUser ? 'flex-row-reverse' : 'flex-row')}
    >
      {/* Avatar */}
      {!readOnly && (
        <div
          className={cn(
            'w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center mt-1',
            isUser
              ? 'bg-blue-100 text-blue-600'
              : 'bg-gradient-to-br from-blue-500 to-teal-500 text-white'
          )}
        >
          {isUser ? <User size={14} /> : <Atom size={14} />}
        </div>
      )}

      <div className={cn('flex-1 min-w-0', readOnly ? 'max-w-full' : 'max-w-[80%]', isUser ? 'items-end flex flex-col' : '')}>
        {/* Bubble */}
        <div
          className={cn(
            'rounded-2xl px-4 py-3 text-sm',
            isUser
              ? 'bg-blue-600 text-white rounded-tr-sm'
              : message.teacherCorrection
              ? 'bg-white border border-amber-200 shadow-sm rounded-tl-sm'
              : 'bg-white border border-gray-100 shadow-sm rounded-tl-sm'
          )}
        >
          {!isUser && message.teacherCorrection && (
            <div className="mb-2.5 pb-2 border-b border-amber-100 flex items-center gap-1.5 text-[11px] font-semibold text-amber-800">
              <AlertTriangle size={12} className="flex-shrink-0 text-amber-600" />
              <span>Original AI Answer (Reported & Reviewed — see teacher correction below)</span>
            </div>
          )}
          {imageSrc && (
            <AuthenticatedImage
              src={imageSrc}
              alt="Uploaded question"
              className="max-w-xs rounded-lg mb-2"
            />
          )}
          {isUser ? (
            <p className="whitespace-pre-wrap">{message.content}</p>
          ) : (
            <div className="prose-chat">
              {renderSegments.map((seg) =>
                seg.type === 'text' ? (
                  <ReactMarkdown
                    key={seg.key}
                    remarkPlugins={[remarkMath]}
                    rehypePlugins={[rehypeKatex]}
                  >
                    {seg.text}
                  </ReactMarkdown>
                ) : (
                  <DiagramCard key={seg.key} visual={seg.visual} />
                )
              )}
            </div>
          )}
        </div>

        {/* Timestamp + demo + source verification indicator */}
        <div className={cn('flex items-center flex-wrap gap-2 mt-1 px-1', isUser ? 'flex-row-reverse' : '')}>
          <span className="text-xs text-gray-400">{formatRelativeTime(createdAt)}</span>
          {message.content.includes('[DEMO MODE') && (
            <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full font-medium">
              Demo
            </span>
          )}
          {!isUser && groundingStatus === 'approved_school_sources' && (
            <button
              type="button"
              onClick={() => citations.length > 0 && setSourcesExpanded(!sourcesExpanded)}
              className="inline-flex items-center gap-1 text-xs bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full font-medium hover:bg-emerald-100 transition-colors"
            >
              <ShieldCheck size={11} />
              <span>
                Approved school sources{citations.length > 0 ? ` (${citations.length})` : ''}
              </span>
            </button>
          )}
          {!isUser && groundingStatus === 'general_ai' && (
            <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full">
              General AI explanation (not textbook-checked)
            </span>
          )}
          {!isUser && groundingStatus === 'unverified' && (
            <span className="text-xs bg-amber-50 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-full">
              No matching approved school source
            </span>
          )}
        </div>

        {/* School-approved source citations */}
        {!isUser && sourcesExpanded && citations.length > 0 && (
          <div className="mt-2 px-3 py-2 bg-emerald-50/70 border border-emerald-100 rounded-xl space-y-2 text-xs text-emerald-900">
            <p className="font-semibold flex items-center gap-1.5 text-emerald-800">
              <BookOpen size={12} />
              School-approved source excerpts (AI synthesis — check official NCERT/GSEB text)
            </p>
            {citations.map((c, idx) => (
              <div key={`${c.documentId}-${idx}`} className="text-emerald-800/90 space-y-0.5 border-t border-emerald-100 pt-1.5 first:border-t-0 first:pt-0">
                <div>
                  • <strong>{c.documentTitle}</strong> — Class {c.classLevel} {c.subjectName}
                  {c.chapterName ? ` · ${c.chapterName}` : ''}
                  {c.sectionTitle ? ` · ${c.sectionTitle}` : ''}
                  {c.pageNumber !== null && c.pageNumber !== undefined ? ` (p. ${c.pageNumber})` : ''}
                  {c.sourceAuthority ? ` · ${c.sourceAuthority}` : ''}
                  {c.sourceEdition ? ` (${c.sourceEdition})` : ''}
                  {typeof c.similarity === 'number' && (
                    <span className="ml-1.5 text-[11px] bg-white/80 text-emerald-700 px-1.5 py-0.5 rounded">
                      {Math.round(c.similarity * 100)}% match
                    </span>
                  )}
                </div>
                {c.excerpt && (
                  <p className="text-[11px] text-emerald-900/75 italic pl-3">
                    &ldquo;{c.excerpt}{c.excerpt.length >= 218 ? '...' : ''}&rdquo;
                  </p>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Teacher Feedback & Correction Card (distinct from original AI content) */}
        {!isUser && message.teacherCorrection && (
          <div
            data-testid="teacher-feedback-card"
            className="mt-3 rounded-2xl border-2 border-teal-200 bg-teal-50/70 px-4 py-3 text-xs text-teal-950 space-y-2.5 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wide text-[11px] text-teal-900">
                  <GraduationCap size={13} />
                  TEACHER FEEDBACK
                </span>
                <span className="px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 font-semibold text-[10px]">
                  Reviewed by Teacher
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white border border-teal-200 text-teal-800 font-medium text-[10px]">
                  {TEACHER_ISSUE_LABELS[message.teacherCorrection.issueCategory] ||
                    message.teacherCorrection.issueCategory}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full font-medium text-[10px] ${
                    message.teacherCorrection.reviewStatus === 'resolved'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {message.teacherCorrection.reviewStatus === 'resolved'
                    ? 'Resolved'
                    : message.teacherCorrection.reviewStatus === 'reopened'
                    ? 'Reopened'
                    : 'In Review'}
                </span>
              </div>
              <span className="text-[10px] text-teal-700">
                {formatRelativeTime(
                  message.teacherCorrection.sentToStudentAt ||
                    message.teacherCorrection.updatedAt ||
                    message.teacherCorrection.createdAt
                )}
              </span>
            </div>

            {message.teacherCorrection.mistakeExplanation && (
              <div className="bg-white/80 border border-teal-100 rounded-xl px-3 py-2 space-y-0.5">
                <p className="font-semibold text-teal-900 text-[11px]">What was wrong in the original AI answer</p>
                <p className="text-gray-800 leading-relaxed">{message.teacherCorrection.mistakeExplanation}</p>
              </div>
            )}

            {message.teacherCorrection.correctedExplanation && (
              <div className="bg-white border border-teal-100 rounded-xl px-3 py-2 space-y-1">
                <p className="font-semibold text-teal-900 text-[11px]">Teacher Corrected Explanation</p>
                <div className="prose-chat text-gray-800">
                  <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>
                    {message.teacherCorrection.correctedExplanation}
                  </ReactMarkdown>
                </div>
              </div>
            )}

            {message.teacherCorrection.correctionDiagram && (
              <div
                data-testid="teacher-corrected-diagram"
                className="bg-white border border-teal-200 rounded-xl p-2.5 space-y-1.5"
              >
                <span className="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full bg-teal-100 text-teal-900">
                  Teacher Corrected Diagram
                </span>
                <AuthenticatedImage
                  src={message.teacherCorrection.correctionDiagram.url}
                  alt={message.teacherCorrection.correctionDiagram.caption || 'Teacher Corrected Diagram'}
                  unavailableLabel="Teacher diagram unavailable"
                  className="max-w-sm rounded-lg border border-teal-100"
                />
                {message.teacherCorrection.correctionDiagram.caption && (
                  <p className="text-[11px] text-gray-600">
                    {message.teacherCorrection.correctionDiagram.caption}
                  </p>
                )}
              </div>
            )}

            {message.teacherCorrection.followupRecommendation && (
              <p className="text-[11px] text-teal-900 bg-white/60 rounded-lg px-2.5 py-1.5">
                <span className="font-semibold">Next step / Recommendation: </span>
                {message.teacherCorrection.followupRecommendation}
              </p>
            )}

            <div
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] ${
                message.teacherCorrection.remainingContentVerified
                  ? 'bg-emerald-100/80 text-emerald-900 border border-emerald-200'
                  : 'bg-amber-50 text-amber-900 border border-amber-200'
              }`}
            >
              {message.teacherCorrection.remainingContentVerified ? (
                <>
                  <ShieldCheck size={13} className="flex-shrink-0" />
                  <span>Remaining AI answer content was verified by your teacher.</span>
                </>
              ) : (
                <>
                  <AlertTriangle size={13} className="flex-shrink-0" />
                  <span>
                    Only the flagged issue above was corrected; remaining AI answer content has not been
                    independently verified.
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        {/* AI actions */}
        {!isUser && !readOnly && (
          <div className="mt-2 px-1">
            <button
              onClick={() => setActionsExpanded(!actionsExpanded)}
              className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600 transition-colors"
            >
              {actionsExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              Actions
            </button>

            {actionsExpanded && (
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {/* Explanation modes */}
                  {MODE_BUTTONS.map(({ mode, label, icon }) => (
                    <button
                      key={mode}
                      onClick={() => onModeChange?.(mode)}
                      className="flex items-center gap-1 text-xs px-2.5 py-1.5 bg-gray-50 hover:bg-blue-50 hover:text-blue-700 border border-gray-200 hover:border-blue-200 rounded-lg transition-all"
                    >
                      <span>{icon}</span>
                      {label}
                    </button>
                  ))}

                  <div className="w-full h-px bg-gray-100 my-1" />

                  {/* Save & Flag */}
                  <button
                    onClick={() => {
                      if (!isSaved) setShowSaveNoteForm((v) => !v);
                    }}
                    disabled={isSaved}
                    className={cn(
                      'flex items-center gap-1 text-xs px-2.5 py-1.5 border rounded-lg transition-all',
                      isSaved
                        ? 'bg-green-50 text-green-700 border-green-200 cursor-default'
                        : 'bg-gray-50 hover:bg-green-50 hover:text-green-700 border-gray-200 hover:border-green-200'
                    )}
                  >
                    <Bookmark size={11} />
                    {isSaved ? 'Saved' : 'Save'}
                  </button>
                  <button
                    onClick={() => {
                      if (!isFlagged) setShowReportForm((v) => !v);
                    }}
                    disabled={!!isFlagged}
                    className={cn(
                      'flex items-center gap-1 text-xs px-2.5 py-1.5 border rounded-lg transition-all',
                      isFlagged
                        ? 'bg-red-50 text-red-600 border-red-200 cursor-default'
                        : 'bg-gray-50 hover:bg-red-50 hover:text-red-600 border-gray-200 hover:border-red-200'
                    )}
                  >
                    <Flag size={11} />
                    {isFlagged ? 'Reported' : 'Report'}
                  </button>
                  <button
                    onClick={() => {
                      if (!isHelpful) onHelpful?.(message.id);
                    }}
                    disabled={isHelpful}
                    className={cn(
                      'flex items-center gap-1 text-xs px-2.5 py-1.5 border rounded-lg transition-all',
                      isHelpful
                        ? 'bg-teal-50 text-teal-700 border-teal-200 cursor-default'
                        : 'bg-gray-50 hover:bg-teal-50 hover:text-teal-700 border-gray-200 hover:border-teal-200'
                    )}
                  >
                    <ThumbsUp size={11} />
                    {isHelpful ? 'Helpful ✓' : 'Helpful'}
                  </button>
                </div>

                {showSaveNoteForm && !isSaved && (
                  <div className="p-2.5 bg-green-50/70 border border-green-100 rounded-xl flex flex-wrap gap-2 items-center text-xs">
                    <input
                      type="text"
                      value={saveNote}
                      onChange={(e) => setSaveNote(e.target.value)}
                      placeholder="Optional revision note (e.g., Board 2-mark formula)"
                      maxLength={250}
                      className="flex-1 min-w-[180px] px-2.5 py-1 bg-white border border-green-200 rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onSave?.(message.id, saveNote.trim() || undefined);
                        setShowSaveNoteForm(false);
                        setSaveNote('');
                      }}
                      className="px-3 py-1 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700"
                    >
                      Save Answer
                    </button>
                  </div>
                )}

                {showReportForm && !isFlagged && (
                  <div className="p-2.5 bg-red-50/70 border border-red-100 rounded-xl space-y-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={reportCategory}
                        onChange={(e) => setReportCategory(e.target.value as ReportCategory)}
                        aria-label="Report category"
                        className="px-2 py-1 bg-white border border-red-200 rounded-lg"
                      >
                        {(Object.entries(REPORT_CATEGORY_LABELS) as Array<[ReportCategory, string]>).map(
                          ([cat, label]) => (
                            <option key={cat} value={cat}>
                              {label}
                            </option>
                          )
                        )}
                      </select>
                      <input
                        type="text"
                        value={reportComment}
                        onChange={(e) => setReportComment(e.target.value)}
                        placeholder="What looks wrong? (optional)"
                        maxLength={400}
                        className="flex-1 min-w-[160px] px-2.5 py-1 bg-white border border-red-200 rounded-lg"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const mappedType: 'incorrect' | 'unclear' =
                            reportCategory === 'incomplete_explanation' ? 'unclear' : 'incorrect';
                          onFlag?.(message.id, mappedType, reportComment.trim() || undefined, reportCategory);
                          setShowReportForm(false);
                          setReportComment('');
                        }}
                        className="px-3 py-1 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700"
                      >
                        Submit Report to Teacher
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowReportForm(false)}
                        className="px-2.5 py-1 bg-white text-gray-600 border border-gray-200 rounded-lg"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
