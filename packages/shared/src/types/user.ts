export type UserRole = 'platform_owner' | 'school_admin' | 'admin' | 'teacher' | 'student';
export type CanonicalRole = 'PLATFORM_OWNER' | 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT';
export type Language = 'auto' | 'english' | 'gujarati' | 'hindi';

export function isSchoolAdminRole(role?: string | null): boolean {
  return role === 'school_admin' || role === 'admin';
}

export function normalizeCanonicalRole(role?: string | null): CanonicalRole {
  if (role === 'platform_owner') return 'PLATFORM_OWNER';
  if (role === 'school_admin' || role === 'admin') return 'SCHOOL_ADMIN';
  if (role === 'teacher') return 'TEACHER';
  return 'STUDENT';
}

export interface School {
  id: string;
  name: string;
  board: string;
  medium: string;
  schoolCode?: string;
  academicYear?: string;
  strictGroundedMode?: boolean;
  allowedClasses?: number[];
  activeSubjects?: string[];
  dailyQuotaTokens?: number;
  status?: 'active' | 'suspended' | 'onboarding';
  suspendedReason?: string;
  aiPaused?: boolean;
  planTier?: 'pilot_v1' | 'standard' | 'enterprise';
  licensedStudentLimit?: number;
  maxDailyQuotaTokens?: number;
  maxStudentDailyQuestions?: number;
  maxStudentDailyImages?: number;
  featureFlags?: Record<string, boolean>;
  subscriptionMeta?: Record<string, unknown>;
  createdAt: string;
}

export interface SchoolMembershipSummary {
  schoolId: string;
  schoolName?: string;
  role: UserRole;
  permissions: string[];
  isActive: boolean;
}

export interface Profile {
  id: string;
  schoolId: string;
  role: UserRole;
  canonicalRole?: CanonicalRole;
  fullName: string;
  email?: string;
  admissionNumber?: string;
  loginIdentifier?: string;
  isSchoolIssuedIdentifier?: boolean;
  classLevel?: 11 | 12;
  section?: string;
  academicYear?: string;
  assignedSubjects?: string[];
  assignedClasses?: number[];
  isAcademicReviewer?: boolean;
  permissions?: string[];
  memberships?: SchoolMembershipSummary[];
  mustChangePassword?: boolean;
  isSynthetic?: boolean;
  syntheticMarker?: string;
  languagePreference: Language;
  isActive: boolean;
  createdAt: string;
}

export interface StudentProfile extends Profile {
  classLevel: 11 | 12;
  preferredSubjects: string[];
}

export interface AuthUser {
  id: string;
  email: string;
  profile: Profile;
}

export type UserDeletionStatus = 'pending' | 'completed' | 'failed';

export interface UserDeletionAffectedCounts {
  conversations: number;
  messages: number;
  savedAnswers: number;
  attachments: number;
  storageObjects: number;
  feedbacks: number;
  reportEvidences: number;
  tokenUsageRecords: number;
  schoolDocumentsToReassign: number;
  schoolDocumentReviewsToClear: number;
  correctionsToAnonymize: number;
}

export interface UserDeletionPreview {
  userId: string;
  schoolId: string;
  fullName: string;
  email?: string;
  role: UserRole;
  classLevel?: 11 | 12;
  isActive: boolean;
  affectedCounts: UserDeletionAffectedCounts;
  consequences: string[];
  retentionNote: string;
}

export interface UserDeletionJob {
  id: string;
  schoolId: string;
  targetUserId: string;
  targetRole: UserRole;
  targetName: string;
  requestedBy: string;
  status: UserDeletionStatus;
  affectedCounts: UserDeletionAffectedCounts;
  stepsCompleted: string[];
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type BulkImportTargetRole = 'student' | 'teacher';
export type BulkImportDuplicateMode = 'create_only' | 'skip_existing' | 'update_permitted';
export type BulkImportJobStatus =
  | 'preview'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';
export type BulkImportRowStatus =
  | 'valid_new'
  | 'valid_existing'
  | 'invalid'
  | 'duplicate_in_file'
  | 'created'
  | 'updated'
  | 'skipped'
  | 'failed';

export interface BulkImportRowSummary {
  id: string;
  rowNumber: number;
  rowStatus: BulkImportRowStatus;
  fullName?: string;
  admissionNumber?: string;
  email?: string;
  loginIdentifier?: string;
  classLevel?: number;
  section?: string;
  assignedSubjects?: string[];
  assignedClasses?: number[];
  validationErrors: string[];
  errorMessage?: string;
  createdUserId?: string;
}

export interface BulkImportJob {
  id: string;
  schoolId: string;
  createdBy?: string;
  targetRole: BulkImportTargetRole;
  fileName: string;
  fileFormat: 'csv' | 'xlsx';
  duplicateMode: BulkImportDuplicateMode;
  academicYear?: string;
  status: BulkImportJobStatus;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  existingRows: number;
  duplicateRows: number;
  estimatedNew: number;
  processedRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  lastError?: string;
  hasCredentialSlip?: boolean;
  credentialSlipId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  sampleRows?: BulkImportRowSummary[];
}

export interface OneTimeCredentialEntry {
  rowNumber?: number;
  userId: string;
  fullName: string;
  role: 'student' | 'teacher' | 'school_admin';
  admissionNumber?: string;
  classLevel?: number;
  section?: string;
  loginIdentifier: string;
  authEmail: string;
  temporaryPassword: string;
  mustChangePassword: boolean;
}

export interface BulkCredentialSlip {
  slipId: string;
  expiresAt: string;
  count: number;
  entries: OneTimeCredentialEntry[];
  warning: string;
}

export type BulkOperationType = 'disable' | 'enable' | 'delete';
export type BulkOperationStatus =
  | 'queued'
  | 'processing'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

export interface BulkOperationItem {
  id: string;
  targetUserId: string;
  targetName: string;
  targetRole: UserRole;
  status: 'pending' | 'succeeded' | 'skipped' | 'failed';
  errorMessage?: string;
  deletionJobId?: string;
}

export interface BulkOperationJob {
  id: string;
  schoolId: string;
  createdBy?: string;
  operationType: BulkOperationType;
  status: BulkOperationStatus;
  totalTargets: number;
  processedCount: number;
  succeededCount: number;
  failedCount: number;
  skippedCount: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  items?: BulkOperationItem[];
}

export interface SelectionSnapshotSummary {
  snapshotId: string;
  totalSelected: number;
  excludedProtectedCount: number;
  roleCounts: {
    student: number;
    teacher: number;
    admin: number;
  };
  sampleNames: string[];
  expiresAt: string;
}

export interface PaginatedUsersMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
