import type {
  GroundingStatus,
  MessageVisual,
  ReportCategory,
  SourceCitation,
} from './curriculum';

export interface ReportEvidenceSnapshot {
  id?: string;
  messageId: string;
  conversationId: string;
  schoolId: string;
  questionMessageId?: string;
  questionContent?: string;
  questionImageUrl?: string;
  answerContent: string;
  answerCreatedAt: string;
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
  reportCategory: ReportCategory;
  reportReason?: string;
  reportedAt: string;
}

export type ExplanationMode = 'simple' | 'detailed' | 'steps' | 'exam' | 'practice';
export type MessageRole = 'user' | 'assistant' | 'system';

export type ReportWorkflowStatus = 'pending' | 'in_review' | 'resolved' | 'reopened';

export type TeacherIssueCategory =
  | 'wrong_explanation'
  | 'wrong_figure'
  | 'incorrect_formula'
  | 'incorrect_citation'
  | 'incomplete_answer'
  | 'other';

export const TEACHER_ISSUE_LABELS: Record<TeacherIssueCategory, string> = {
  wrong_explanation: 'Wrong scientific explanation',
  wrong_figure: 'Wrong or unrelated figure',
  incorrect_formula: 'Incorrect formula',
  incorrect_citation: 'Incorrect source citation',
  incomplete_answer: 'Incomplete answer',
  other: 'Other',
};

export interface TeacherCorrectionVisual {
  assetId: string;
  url: string;
  mimeType: string;
  caption?: string;
  uploadedAt: string;
}

export interface TeacherReviewEntry {
  id: string;
  reportId?: string;
  schoolId: string;
  conversationId: string;
  messageId: string;
  teacherId: string;
  teacherName?: string;
  status?: 'approved_as_is' | 'corrected';
  reviewStatus: ReportWorkflowStatus;
  issueCategory: TeacherIssueCategory;
  mistakeExplanation?: string;
  correctedExplanation?: string;
  followupRecommendation?: string;
  remainingContentVerified: boolean;
  correctionDiagram?: TeacherCorrectionVisual | null;
  isDraft: boolean;
  version: number;
  sentToStudentAt?: string;
  resolvedAt?: string;
  reopenedAt?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ReportReviewHistoryItem {
  id: string;
  correctionId: string;
  schoolId: string;
  conversationId: string;
  messageId: string;
  reviewerId: string;
  action: 'start_review' | 'save_draft' | 'send_feedback' | 'resolve' | 'reopen';
  reviewStatus: ReportWorkflowStatus;
  issueCategory?: TeacherIssueCategory;
  mistakeExplanation?: string;
  correctedExplanation?: string;
  remainingContentVerified: boolean;
  version: number;
  createdAt: string;
}

export interface StudentNotification {
  id: string;
  schoolId: string;
  recipientUserId: string;
  type: 'report_correction';
  title: string;
  body: string;
  conversationId: string;
  messageId: string;
  correctionId?: string;
  subjectName?: string;
  isRead: boolean;
  readAt?: string;
  createdAt: string;
}

export interface Conversation {
  id: string;
  studentId: string;
  schoolId: string;
  subjectId: string;
  subjectName?: string;
  classLevel?: number;
  chapterId?: string;
  chapterName?: string;
  title: string;
  language: string;
  createdAt: string;
  updatedAt: string;
  subject?: {
    name: string;
    classLevel: number;
  };
  subjects?: {
    name: string;
    class_level: number;
  };
}

export interface MessageAttachment {
  id: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
}

export interface Message {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  explanationMode?: ExplanationMode;
  imageUrl?: string;
  attachment?: MessageAttachment | null;
  replyToMessageId?: string;
  referenceAttachmentId?: string;
  clientRequestId?: string;
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
  teacherCorrection?: TeacherReviewEntry | null;
  tokenCount?: number;
  isFlagged: boolean;
  createdAt: string;
}

export interface SavedAnswer {
  id: string;
  studentId: string;
  messageId: string;
  note?: string;
  createdAt: string;
  message?: Message;
}
