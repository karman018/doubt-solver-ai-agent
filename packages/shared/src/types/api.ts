export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface PaginatedResponse<T> extends ApiResponse<T[]> {
  total: number;
  page: number;
  limit: number;
}

export interface SendMessageRequest {
  content: string;
  explanationMode?: string;
  imageBase64?: string;
  language?: string;
  referenceMessageId?: string;
  referenceAttachmentId?: string;
  clientRequestId?: string;
}

export interface CreateConversationRequest {
  subjectId: string;
  chapterId?: string;
  language?: string;
  title?: string;
}

export interface OcrPreviewResult {
  status: 'ok' | 'unreadable' | 'needs_diagram_description';
  extractedText: string;
  confidence: number;
  lineCount: number;
  diagramDetected: boolean;
  requiresDiagramDescription: boolean;
  blurScore: number;
  provider: 'paddleocr_local';
  cloudVisionUsed: boolean;
  warningMessage?: string;
}
