export type ApprovedGeminiModel =
  | 'gemini-3.5-flash-lite'
  | 'gemini-2.5-flash-lite'
  | 'gemini-2.5-flash'
  | 'gemini-2.5-pro'
  | 'gemini-2.0-flash';

export interface ApprovedModelSpec {
  id: ApprovedGeminiModel;
  provider: 'gemini';
  label: string;
  costTier: 'low' | 'standard' | 'high';
  supportsVision: boolean;
  costWarning?: string;
}

export const APPROVED_GEMINI_MODELS: readonly ApprovedModelSpec[] = [
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    label: 'Gemini 3.5 Flash-Lite (Pilot Default)',
    costTier: 'low',
    supportsVision: true,
  },
  {
    id: 'gemini-2.5-flash-lite',
    provider: 'gemini',
    label: 'Gemini 2.5 Flash-Lite (Low Cost)',
    costTier: 'low',
    supportsVision: true,
  },
  {
    id: 'gemini-2.5-flash',
    provider: 'gemini',
    label: 'Gemini 2.5 Flash (Balanced)',
    costTier: 'standard',
    supportsVision: true,
    costWarning: 'Higher per-token cost than Flash-Lite. Confirm before enabling across schools.',
  },
  {
    id: 'gemini-2.5-pro',
    provider: 'gemini',
    label: 'Gemini 2.5 Pro (Deep Reasoning — High Cost)',
    costTier: 'high',
    supportsVision: true,
    costWarning: 'Substantially higher API cost & latency. Recommended only with tight school ceilings.',
  },
  {
    id: 'gemini-2.0-flash',
    provider: 'gemini',
    label: 'Gemini 2.0 Flash',
    costTier: 'low',
    supportsVision: true,
  },
] as const;

export type ApprovedEasyModel = 'gpt-6-luna' | 'gpt-4o-mini' | 'gpt-5.4-nano';
export type EasyReasoningEffort = 'none' | 'low' | 'medium';

export interface ApprovedEasyModelSpec {
  id: ApprovedEasyModel;
  provider: 'openai';
  label: string;
  costTier: 'low' | 'standard';
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  supportsVision: boolean;
  supportsReasoningEffort: boolean;
}

export const APPROVED_EASY_MODELS: readonly ApprovedEasyModelSpec[] = [
  {
    id: 'gpt-6-luna',
    provider: 'openai',
    label: 'OpenAI GPT-6 Luna (Easy Tier Default)',
    costTier: 'low',
    inputUsdPer1M: 0.10,
    outputUsdPer1M: 0.50,
    supportsVision: true,
    supportsReasoningEffort: true,
  },
  {
    id: 'gpt-4o-mini',
    provider: 'openai',
    label: 'OpenAI GPT-4o Mini',
    costTier: 'low',
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.60,
    supportsVision: true,
    supportsReasoningEffort: false,
  },
  {
    id: 'gpt-5.4-nano',
    provider: 'openai',
    label: 'OpenAI GPT-5.4 Nano',
    costTier: 'low',
    inputUsdPer1M: 0.20,
    outputUsdPer1M: 1.25,
    supportsVision: true,
    supportsReasoningEffort: true,
  },
] as const;

export type GroundingPolicyMode = 'school_configurable' | 'always_strict' | 'disabled_strict';
export type VisualExplanationPolicy =
  | 'source_first'
  | 'source_only'
  | 'conceptual_fallback_allowed';

export interface PlatformFeatureFlags {
  bulkImportEnabled: boolean;
  figureRagEnabled: boolean;
  imageQuestionsEnabled: boolean;
  visualExplanationsEnabled: boolean;
}

export interface PlatformAiSettings {
  id: string;
  activeProvider: 'gemini';
  activeModel: ApprovedGeminiModel;
  fallbackEnabled: boolean;
  fallbackModel: ApprovedGeminiModel | null;
  easyProvider?: 'openai' | 'custom_openai';
  easyModel?: ApprovedEasyModel;
  easyReasoningEffort?: EasyReasoningEffort;
  easyMaxOutputTokens?: number;
  blockGeminiChatFallback?: boolean;
  pilotGeminiDisabled?: boolean;
  localOcrOnly?: boolean;
  disableHardEscalation?: boolean;
  globalDailyUsdBudget?: number;
  temperature: number;
  maxOutputTokens: number;
  maxInputLengthChars: number;
  connectTimeoutMs: number;
  firstTokenTimeoutMs: number;
  streamIdleTimeoutMs: number;
  httpTimeoutMs: number;
  maxRetries: number;
  defaultVisualMode: VisualExplanationPolicy;
  groundingPolicy: GroundingPolicyMode;
  globalSystemInstructions: string;
  promptTemplateVersion: number;
  aiKillSwitchEnabled: boolean;
  globalDailySchoolTokenCeiling: number;
  globalDailyStudentTokenCeiling: number;
  globalDailyStudentQuestionCeiling: number;
  globalDailyStudentImageCeiling: number;
  featureFlags: PlatformFeatureFlags;
  updatedAt: string;
  updatedBy?: string;
}

export interface PlatformAiConfigVersion {
  id: string;
  versionNumber: number;
  changedBy?: string;
  changedByName?: string;
  changeReason?: string;
  configSnapshot: PlatformAiSettings;
  createdAt: string;
}

export interface ProviderErrorEvent {
  id: string;
  schoolId?: string;
  schoolName?: string;
  provider: string;
  model: string;
  errorCategory: string;
  statusCode?: number;
  summary: string;
  createdAt: string;
}

export interface SchoolAdminAssignment {
  userId: string;
  fullName: string;
  email?: string;
  loginIdentifier?: string;
  role: string;
  isActive: boolean;
  assignedAt: string;
  permissions?: string[];
}

export interface PlatformSchoolSummary {
  id: string;
  name: string;
  board: string;
  medium: string;
  schoolCode?: string;
  academicYear: string;
  status: 'active' | 'suspended' | 'onboarding';
  suspendedReason?: string;
  suspendedAt?: string;
  aiPaused: boolean;
  planTier: 'pilot_v1' | 'standard' | 'enterprise';
  licensedStudentLimit: number;
  maxDailyQuotaTokens: number;
  dailyQuotaTokens: number;
  maxStudentDailyQuestions: number;
  maxStudentDailyImages: number;
  strictGroundedMode: boolean;
  featureFlags: Record<string, boolean>;
  subscriptionMeta: Record<string, unknown>;
  studentCount: number;
  activeStudentCount: number;
  teacherCount: number;
  adminCount: number;
  admins?: SchoolAdminAssignment[];
  approvedDocumentCount: number;
  dailyTokensUsed: number;
  totalTokensUsed: number;
  todayQuestionsCount: number;
  createdAt: string;
}

export interface MaterialCoverageChapterRow {
  classLevel: 11 | 12;
  subjectName: string;
  chapterName: string;
  uploadedCount: number;
  indexedCount: number;
  approvedCount: number;
  pendingReviewCount: number;
  failedOrNeedsOcrCount: number;
  archivedCount: number;
  statusLabel: 'Covered (Approved)' | 'Pending Review' | 'Processing Failed / Needs OCR' | 'No Uploaded Material Yet';
}

export interface MaterialCoverageSummary {
  academicYear: string;
  availableAcademicYears?: string[];
  chapterMetadataSource?: string;
  totals: {
    totalDocuments: number;
    indexedDocuments: number;
    approvedDocuments: number;
    pendingReviewDocuments: number;
    failedOrNeedsOcrDocuments: number;
    archivedDocuments: number;
    chaptersWithApprovedMaterial: number;
    totalStandardChapters: number;
    chaptersWithMissingMaterial: number;
  };
  chapters: MaterialCoverageChapterRow[];
}
