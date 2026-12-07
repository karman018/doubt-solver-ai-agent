export type SyllabusStatus = 'included' | 'excluded' | 'optional_advanced';
export type DocumentSourceType =
  | 'ncert_textbook'
  | 'gseb_syllabus'
  | 'teacher_notes'
  | 'verified_solutions'
  | 'school_material';
export type DocumentProcessingStatus =
  | 'pending'
  | 'queued'
  | 'processing'
  | 'indexed'
  | 'needs_ocr'
  | 'failed';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'archived';
export type GroundingStatus = 'approved_school_sources' | 'general_ai' | 'unverified';
export type DocumentVisualKind =
  | 'extracted_figure'
  | 'rendered_page_excerpt'
  | 'original_svg'
  | 'ai_generated';

export type VisualProvenanceType =
  | 'USER_UPLOADED_IMAGE'
  | 'RETRIEVED_SOURCE_FIGURE'
  | 'ORIGINAL_EXPLANATORY_DIAGRAM';

export type ReportCategory =
  | 'incorrect_explanation'
  | 'incorrect_figure'
  | 'incorrect_citation'
  | 'wrong_formula'
  | 'incomplete_explanation'
  | 'other';

export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  incorrect_explanation: 'Incorrect scientific explanation',
  incorrect_figure: 'Incorrect or unrelated figure',
  incorrect_citation: 'Incorrect source citation',
  wrong_formula: 'Wrong formula or calculation',
  incomplete_explanation: 'Incomplete explanation',
  other: 'Other',
};

export interface DocumentFigure {
  id: string;
  documentId: string;
  schoolId: string;
  academicYear: string;
  classLevel: 11 | 12;
  subjectName: string;
  chapterName?: string;
  pageNumber: number;
  figureLabel?: string;
  caption?: string;
  altText: string;
  keywords: string[];
  visualType: 'raster' | 'vector' | 'page_region' | 'scanned';
  mimeType: string;
  width?: number;
  height?: number;
  imageUrl: string;
  documentTitle?: string;
  sourceType?: DocumentSourceType;
  sourceAuthority?: string;
  version: number;
  approvalStatus: ApprovalStatus;
  createdAt: string;
}

export interface MessageVisual {
  id: string;
  kind: DocumentVisualKind;
  provenanceType?: VisualProvenanceType;
  assetId?: string;
  schoolId?: string;
  documentVersion?: number;
  selectedAt?: string;
  title: string;
  caption?: string;
  figureLabel?: string;
  sourceTitle?: string;
  sourceType?: DocumentSourceType;
  sourceAuthority?: string;
  documentId?: string;
  figureId?: string;
  pageNumber?: number | null;
  chapterName?: string;
  imageUrl?: string;
  svgMarkup?: string;
  attributionLabel: string;
  altText: string;
  placementHint?: string;
}

export interface SourceCitation {
  documentId: string;
  documentTitle: string;
  sourceType: DocumentSourceType;
  sourceAuthority?: string;
  sourceEdition?: string;
  classLevel: 11 | 12;
  subjectName: string;
  chapterName?: string;
  sectionTitle?: string;
  pageNumber?: number | null;
  academicYear: string;
  similarity: number;
  excerpt?: string;
  figureLabels?: string[];
}

export interface CurriculumTopic {
  id: string;
  schoolId: string;
  board: string;
  curriculumBasis: string;
  academicYear: string;
  classLevel: 11 | 12;
  subjectName: string;
  chapterName: string;
  topic: string;
  language: string;
  syllabusStatus: SyllabusStatus;
  sourceDocumentId?: string;
  approvalStatus: ApprovalStatus;
  createdAt: string;
}

export interface LearningDocument {
  id: string;
  schoolId: string;
  uploadedBy: string;
  uploadedByRole?: string;
  board: string;
  curriculumBasis: string;
  academicYear: string;
  classLevel: 11 | 12;
  subjectId?: string;
  subjectName: string;
  chapterId?: string;
  chapterName?: string;
  language: string;
  title: string;
  sourceType: DocumentSourceType;
  sourceAuthority?: string;
  sourceUrl?: string;
  sourceEdition?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewerNotes?: string;
  version: number;
  indexingVersion?: number;
  replacedByDocumentId?: string;
  archivedAt?: string;
  storagePath?: string;
  contentHash: string;
  mimeType: string;
  sizeBytes: number;
  processingStatus: DocumentProcessingStatus;
  approvalStatus: ApprovalStatus;
  chunkCount: number;
  figureCount?: number;
  allowFigureDisplay?: boolean;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentChunk {
  id: string;
  documentId: string;
  schoolId: string;
  academicYear: string;
  classLevel: 11 | 12;
  subjectName: string;
  chapterName?: string;
  sectionTitle?: string;
  topic?: string;
  language: string;
  pageNumber: number | null;
  chunkIndex: number;
  chunkText: string;
  embedding: number[];
  approvalStatus: ApprovalStatus;
  createdAt: string;
}
