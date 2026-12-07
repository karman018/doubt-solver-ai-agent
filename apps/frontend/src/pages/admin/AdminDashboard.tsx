import { useState, useEffect, ChangeEvent, FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Shield,
  Users,
  Settings,
  BarChart3,
  LogOut,
  UserPlus,
  CheckCircle,
  AlertCircle,
  FileText,
  Eye,
  RotateCcw,
  Archive,
  Trash2,
  FileSpreadsheet,
  Download,
  Search,
  CheckSquare,
  KeyRound,
  Sparkles,
  Loader2,
  Printer,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  Award,
  Lock,
  History,
  LayoutDashboard,
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { authApi, adminApi, documentApi, logoutSession } from '../../services/api';
import DocumentPreviewModal, { type DocumentPreviewData } from '../../components/curriculum/DocumentPreviewModal';
import UserDeletionModal from '../../components/admin/UserDeletionModal';
import BulkImportModal from '../../components/admin/BulkImportModal';
import BulkDeleteModal, { type BulkDeletePreviewData } from '../../components/admin/BulkDeleteModal';
import {
  SUBJECTS,
  getDefaultAcademicYear,
  type BulkCredentialSlip,
  type BulkImportJob,
  type BulkImportTargetRole,
  type BulkOperationJob,
  type LearningDocument,
  type MaterialCoverageSummary,
  type PaginatedUsersMeta,
  type SelectionSnapshotSummary,
  type UserDeletionJob,
  type UserDeletionPreview,
} from '@doubtsolver/shared';

type AdminTab =
  | 'overview'
  | 'users'
  | 'documents'
  | 'coverage'
  | 'usage'
  | 'settings'
  | 'history';

export default function AdminDashboard() {
  const { user, school } = useAuthStore();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<AdminTab>('users');
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [sendInvite, setSendInvite] = useState(false);
  const [newRole, setNewRole] = useState<'student' | 'teacher'>('student');
  const [newClass, setNewClass] = useState<11 | 12>(11);
  const [resettingUserId, setResettingUserId] = useState<string | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletePreview, setDeletePreview] = useState<UserDeletionPreview | null>(null);
  const [loadingDeletePreview, setLoadingDeletePreview] = useState(false);
  const [deletePreviewError, setDeletePreviewError] = useState('');
  const [deleteExecError, setDeleteExecError] = useState('');
  const [deleteJobStatus, setDeleteJobStatus] = useState<'pending' | 'completed' | 'failed' | undefined>(undefined);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Bulk user management, pagination, search/filters & selection state
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'teacher'>('all');
  const [classFilter, setClassFilter] = useState<'all' | '11' | '12'>('all');
  const [sectionFilter, setSectionFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [userPage, setUserPage] = useState(1);
  const USER_PAGE_SIZE = 25;

  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [filterSnapshot, setFilterSnapshot] = useState<SelectionSnapshotSummary | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importTargetRole, setImportTargetRole] = useState<BulkImportTargetRole>('student');
  const [activeImportJob, setActiveImportJob] = useState<BulkImportJob | null>(null);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeletePreview, setBulkDeletePreview] = useState<BulkDeletePreviewData | null>(null);
  const [loadingBulkDeletePreview, setLoadingBulkDeletePreview] = useState(false);
  const [bulkDeleteError, setBulkDeleteError] = useState('');
  const [bulkDeleteSnapshotId, setBulkDeleteSnapshotId] = useState<string | undefined>(undefined);
  const [singleResetSlip, setSingleResetSlip] = useState<BulkCredentialSlip | null>(null);

  // Settings form drafts synchronized from overview
  const [schoolNameDraft, setSchoolNameDraft] = useState('');
  const [academicYearDraft, setAcademicYearDraft] = useState(getDefaultAcademicYear());
  const [dailyQuotaDraft, setDailyQuotaDraft] = useState(500000);
  const [allowedClassesDraft, setAllowedClassesDraft] = useState<number[]>([11, 12]);
  const [activeSubjectsDraft, setActiveSubjectsDraft] = useState<string[]>([...SUBJECTS]);

  // Document preview, coverage & teacher permission modal state
  const [previewData, setPreviewData] = useState<DocumentPreviewData | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [docApprovalFilter, setDocApprovalFilter] = useState<'all' | 'pending' | 'approved' | 'rejected' | 'archived'>('all');
  const [coverageYear, setCoverageYear] = useState<string>('');

  // Teacher Academic Reviewer & Subject/Class Scope Editor modal state
  const [editingPermUser, setEditingPermUser] = useState<{
    id: string;
    fullName: string;
    isAcademicReviewer: boolean;
    allSubjectsAuthorized: boolean;
    assignedSubjects: string[];
    assignedClasses: number[];
  } | null>(null);
  const [coverageFilter, setCoverageFilter] = useState<'all' | 'missing' | 'covered'>('all');

  // Operation History tab state
  const [historySearch, setHistorySearch] = useState('');
  const [historyCategory, setHistoryCategory] = useState<'all' | 'imports' | 'bulk' | 'deletions' | 'audit'>('all');
  const [historyStatus, setHistoryStatus] = useState('all');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyDetailItem, setHistoryDetailItem] = useState<{
    id: string;
    action: string;
    summary: string;
    actorName?: string;
    actorRole: string;
    status: string;
    createdAt: string;
    details?: Record<string, unknown>;
  } | null>(null);

  async function handleLogout() {
    await logoutSession(queryClient);
    navigate('/login');
  }

  const { data: overview, isError: overviewError, refetch: refetchOverview } = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => adminApi.overview(),
    select: (res) =>
      res.data.data as {
        settings: {
          name: string;
          medium: string;
          academicYear: string;
          strictGroundedMode: boolean;
          allowedClasses?: number[];
          activeSubjects?: string[];
          dailyQuotaTokens?: number;
          ownerImposedMaxDailyQuotaTokens?: number;
          platformGroundingPolicy?: 'school_configurable' | 'always_strict' | 'disabled_strict';
          platformAiKillSwitchEnabled?: boolean;
          status?: string;
          aiPaused?: boolean;
          licensedStudentLimit?: number;
          planTier?: string;
        } | null;
        stats: {
          totalStudents: number;
          totalTeachers: number;
          totalConversations: number;
          totalMessages: number;
          totalDocuments: number;
          indexedApprovedDocuments?: number;
          totalPromptTokens: number;
          totalCompletionTokens: number;
          totalTokens: number;
          dailyTokensUsed?: number;
          telemetry?: {
            todayQuestionsCount: number;
            todayImagesCount: number;
            aiCallsAttempted: number;
            aiCallsSucceeded: number;
            aiCallsFailed: number;
            providerFailures: number;
            strictBlocksCount: number;
            dailyQuestionQuotaPerStudent: number;
            dailyImageQuotaPerStudent: number;
            dailyTokenQuotaPerStudent: number;
            activeStudentsToday?: number;
            easyCount?: number;
            mediumCount?: number;
            hardCount?: number;
            todayEstimatedCostUsd?: number;
            totalEstimatedCostUsd?: number;
            remainingSchoolTokens?: number;
            remainingPlatformUsdBudget?: number;
            aiFailureRatePct?: number;
            ocrAttemptsCount?: number;
            ocrFailuresCount?: number;
            ocrFailureRatePct?: number;
            averageLatencyMs?: number;
            perStudentUsage?: Array<{
              studentId: string;
              fullName: string;
              questions: number;
              tokens: number;
              estimatedCostUsd: number;
            }>;
          };
        };
      },
  });

  useEffect(() => {
    if (!overview?.settings) return;
    setSchoolNameDraft(overview.settings.name || '');
    setAcademicYearDraft(overview.settings.academicYear || getDefaultAcademicYear());
    setDailyQuotaDraft(overview.settings.dailyQuotaTokens || 500000);
    setAllowedClassesDraft(overview.settings.allowedClasses || [11, 12]);
    setActiveSubjectsDraft(overview.settings.activeSubjects || [...SUBJECTS]);
  }, [overview?.settings]);

  const { data: usersResponse, isLoading: loadingUsers, isError: usersError } = useQuery({
    queryKey: ['admin-users', userSearch, roleFilter, classFilter, sectionFilter, activeFilter, userPage],
    queryFn: () =>
      adminApi.listUsers({
        search: userSearch.trim() || undefined,
        role: roleFilter !== 'all' ? roleFilter : undefined,
        classLevel: classFilter !== 'all' ? Number(classFilter) : undefined,
        section: sectionFilter.trim() || undefined,
        isActive: activeFilter === 'active' ? true : activeFilter === 'disabled' ? false : undefined,
        page: userPage,
        pageSize: USER_PAGE_SIZE,
      }),
    select: (res) => ({
      users: (res.data.data || []) as Array<{
        id: string;
        email?: string;
        fullName: string;
        role: string;
        admissionNumber?: string;
        loginIdentifier?: string;
        classLevel?: number;
        section?: string;
        assignedSubjects?: string[];
        assignedClasses?: number[];
        isAcademicReviewer?: boolean;
        permissions?: string[];
        mustChangePassword?: boolean;
        isSynthetic?: boolean;
        isActive: boolean;
      }>,
      pagination: (res.data.pagination || {
        page: 1,
        pageSize: USER_PAGE_SIZE,
        total: (res.data.data || []).length,
        totalPages: 1,
      }) as PaginatedUsersMeta,
    }),
  });

  const users = usersResponse?.users;
  const usersPagination = usersResponse?.pagination;

  const { data: importJobs } = useQuery({
    queryKey: ['admin-import-jobs'],
    queryFn: () => adminApi.listImportJobs(),
    select: (res) => (res.data.data || []) as BulkImportJob[],
    refetchInterval: (query) => {
      const list = (query.state.data as { data?: { data?: BulkImportJob[] } } | undefined)?.data?.data;
      return Array.isArray(list) && list.some((j) => j.status === 'processing' || j.status === 'queued')
        ? 1500
        : false;
    },
  });

  const { data: bulkOperations } = useQuery({
    queryKey: ['admin-bulk-operations'],
    queryFn: () => adminApi.listBulkOperations(),
    select: (res) => (res.data.data || []) as BulkOperationJob[],
    refetchInterval: (query) => {
      const list = (query.state.data as { data?: { data?: BulkOperationJob[] } } | undefined)?.data?.data;
      return Array.isArray(list) && list.some((j) => j.status === 'processing' || j.status === 'queued')
        ? 1500
        : false;
    },
  });

  const { data: syntheticPreview } = useQuery({
    queryKey: ['admin-synthetic-preview'],
    queryFn: () => adminApi.previewSyntheticAccounts(),
    select: (res) =>
      res.data.data as {
        count: number;
        accounts: Array<{ id: string; fullName: string; email: string; role: string; syntheticMarker: string }>;
      },
  });

  const { data: deletionJobs } = useQuery({
    queryKey: ['admin-user-deletions'],
    queryFn: () => adminApi.listUserDeletions(),
    select: (res) => (res.data.data || []) as UserDeletionJob[],
  });

  const { data: docs, isLoading: loadingDocs, isError: docsError } = useQuery({
    queryKey: ['admin-documents'],
    queryFn: () => documentApi.list(),
    select: (res) => res.data.data as LearningDocument[],
  });

  const { data: materialCoverage, isLoading: loadingCoverage } = useQuery({
    queryKey: ['admin-coverage', coverageYear],
    queryFn: () => documentApi.coverage(coverageYear || undefined),
    select: (res) => res.data.data as MaterialCoverageSummary,
  });

  const { data: operationHistoryRes, isLoading: loadingHistory } = useQuery({
    queryKey: ['admin-operation-history', historySearch, historyCategory, historyStatus, historyPage],
    queryFn: () =>
      adminApi.operationHistory({
        search: historySearch.trim() || undefined,
        category: historyCategory,
        status: historyStatus,
        page: historyPage,
        pageSize: 20,
      }),
    enabled: tab === 'history',
    select: (res) => ({
      items: (res.data.data || []) as Array<{
        id: string;
        sourceId: string;
        category: 'imports' | 'bulk' | 'deletions' | 'audit';
        action: string;
        summary: string;
        actorName?: string;
        actorRole: string;
        status: string;
        targetType: string;
        targetCount?: number;
        canRetry?: boolean;
        retryKind?: 'import' | 'bulk_delete';
        details?: Record<string, unknown>;
        createdAt: string;
      }>,
      pagination: (res.data.pagination || {
        page: 1,
        pageSize: 20,
        total: 0,
        totalPages: 1,
      }) as PaginatedUsersMeta,
    }),
  });

  const updatePermissionsMutation = useMutation({
    mutationFn: (payload: {
      id: string;
      isAcademicReviewer: boolean;
      allSubjectsAuthorized: boolean;
      assignedSubjects: string[];
      assignedClasses: number[];
    }) =>
      adminApi.updateUserPermissions(payload.id, {
        isAcademicReviewer: payload.isAcademicReviewer,
        allSubjectsAuthorized: payload.allSubjectsAuthorized,
        assignedSubjects: payload.assignedSubjects,
        assignedClasses: payload.assignedClasses,
      }),
    onSuccess: () => {
      setErrorMsg('');
      setStatusMsg('Teacher academic scope and reviewer permissions updated.');
      setEditingPermUser(null);
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-operation-history'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to update teacher permissions.');
    },
  });

  const createUserMutation = useMutation({
    mutationFn: () =>
      adminApi.createUser({
        email: newEmail.trim(),
        fullName: newName.trim(),
        role: newRole,
        classLevel: newRole === 'student' ? newClass : undefined,
        ...(sendInvite ? { sendInvite: true } : { password: newPassword, sendInvite: false }),
      }),
    onSuccess: (res) => {
      setErrorMsg('');
      const mode = res.data?.onboardingMode;
      setStatusMsg(
        mode === 'invite_email'
          ? 'Account created and invite email sent.'
          : mode === 'demo_invite_simulated'
          ? 'Demo user created (demo mode — use demo1234 / password provisioning for real accounts).'
          : 'Account created. User can sign in immediately with their email and password.'
      );
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setSendInvite(false);
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    },
    onError: (err: unknown) => {
      setStatusMsg('');
      const resp = (err as { response?: { data?: { error?: string; details?: Array<{ message?: string }> } } })?.response?.data;
      const detail = resp?.details?.[0]?.message;
      setErrorMsg(detail ? `${resp?.error || 'Validation failed'}: ${detail}` : resp?.error || 'Failed to provision user.');
    },
  });

  const toggleUserMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      adminApi.updateUserStatus(id, isActive),
    onSuccess: () => {
      setErrorMsg('');
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to update account status.');
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: (id: string) => adminApi.deleteUser(id),
    onSuccess: (res) => {
      setErrorMsg('');
      setDeleteExecError('');
      setDeleteJobStatus('completed');
      setStatusMsg(res.data?.message || 'Account permanently deleted.');
      setDeleteModalOpen(false);
      setDeletePreview(null);
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
      queryClient.invalidateQueries({ queryKey: ['admin-documents'] });
      queryClient.invalidateQueries({ queryKey: ['admin-user-deletions'] });
    },
    onError: (err: unknown) => {
      const resp = (err as { response?: { data?: { error?: string; status?: 'failed' | 'pending' } } })?.response?.data;
      setDeleteJobStatus(resp?.status || 'failed');
      setDeleteExecError(resp?.error || 'Permanent deletion failed before completion.');
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-user-deletions'] });
    },
  });

  async function openDeleteModal(userId: string) {
    setDeleteModalOpen(true);
    setDeletePreview(null);
    setDeletePreviewError('');
    setDeleteExecError('');
    setDeleteJobStatus(undefined);
    setLoadingDeletePreview(true);
    try {
      const res = await adminApi.previewUserDeletion(userId);
      setDeletePreview(res.data.data as UserDeletionPreview);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setDeletePreviewError(msg || 'Failed to inspect affected user data.');
    } finally {
      setLoadingDeletePreview(false);
    }
  }

  const resetPasswordMutation = useMutation({
    mutationFn: ({
      id,
      password,
      generateTemporary,
    }: {
      id: string;
      password?: string;
      generateTemporary?: boolean;
    }) =>
      adminApi.resetUserPassword(
        id,
        generateTemporary ? { generateTemporary: true } : password
      ),
    onSuccess: async (res) => {
      setErrorMsg('');
      setStatusMsg(res.data?.message || 'Password updated.');
      setResettingUserId(null);
      setResetPasswordValue('');
      const slipId = res.data?.credentialSlipId as string | undefined;
      if (slipId) {
        try {
          const revealRes = await adminApi.revealCredentialSlip(slipId);
          setSingleResetSlip(revealRes.data.data as BulkCredentialSlip);
        } catch {
          setErrorMsg('Temporary password generated, but could not load one-time slip.');
        }
      }
      queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err: unknown) => {
      const resp = (err as { response?: { data?: { error?: string; details?: Array<{ message?: string }> } } })?.response?.data;
      const detail = resp?.details?.[0]?.message;
      setErrorMsg(detail ? `${resp?.error || 'Validation failed'}: ${detail}` : resp?.error || 'Failed to update password.');
    },
  });

  const bulkStatusMutation = useMutation({
    mutationFn: async (action: 'disable' | 'enable') => {
      if (filterSnapshot) {
        return adminApi.bulkStatus({ action, snapshotId: filterSnapshot.snapshotId });
      }
      return adminApi.bulkStatus({ action, userIds: selectedUserIds });
    },
    onSuccess: (res) => {
      const job = res.data?.data as BulkOperationJob | undefined;
      setErrorMsg('');
      setStatusMsg(
        job
          ? `Bulk ${job.operationType}: ${job.succeededCount} succeeded, ${job.skippedCount} skipped, ${job.failedCount} failed.`
          : 'Bulk status update complete.'
      );
      setSelectedUserIds([]);
      setFilterSnapshot(null);
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-bulk-operations'] });
      queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to run bulk account status update.');
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: (confirmText: string) =>
      adminApi.executeBulkDelete({
        ...(bulkDeleteSnapshotId ? { snapshotId: bulkDeleteSnapshotId } : { userIds: selectedUserIds }),
        confirmPermanentDelete: true,
        confirmText,
      }),
    onSuccess: (res) => {
      const job = res.data?.data as BulkOperationJob | undefined;
      setBulkDeleteOpen(false);
      setBulkDeleteError('');
      setSelectedUserIds([]);
      setFilterSnapshot(null);
      setStatusMsg(
        job
          ? `Bulk deletion job started for ${job.totalTargets} user(s). Progress appears in Bulk Operations below.`
          : 'Bulk deletion job queued.'
      );
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-bulk-operations'] });
      queryClient.invalidateQueries({ queryKey: ['admin-user-deletions'] });
      queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBulkDeleteError(msg || 'Failed to execute bulk deletion.');
    },
  });

  const syntheticCleanupMutation = useMutation({
    mutationFn: () => adminApi.cleanupSyntheticAccounts(),
    onSuccess: (res) => {
      const count = res.data?.data?.deletedCount ?? 0;
      setErrorMsg('');
      setStatusMsg(
        count > 0
          ? `Started permanent cleanup for ${count} verified synthetic test account(s).`
          : 'No verified synthetic test accounts remain.'
      );
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-synthetic-preview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-bulk-operations'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to clean up synthetic test accounts.');
    },
  });

  async function handleSelectAllMatching() {
    setErrorMsg('');
    try {
      const res = await adminApi.createSelectionSnapshot({
        mode: 'filter',
        filters: {
          search: userSearch.trim() || undefined,
          role: roleFilter !== 'all' ? roleFilter : undefined,
          classLevel: classFilter !== 'all' ? Number(classFilter) : undefined,
          section: sectionFilter.trim() || undefined,
          isActive: activeFilter === 'active' ? true : activeFilter === 'disabled' ? false : undefined,
        },
      });
      setFilterSnapshot(res.data.data as SelectionSnapshotSummary);
      setSelectedUserIds([]);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'No eligible users match current filters.');
    }
  }

  async function handleOpenBulkDeleteModal() {
    setBulkDeleteOpen(true);
    setBulkDeletePreview(null);
    setBulkDeleteError('');
    setLoadingBulkDeletePreview(true);
    try {
      let snapshotId = filterSnapshot?.snapshotId;
      if (!snapshotId) {
        const snapRes = await adminApi.createSelectionSnapshot({
          mode: 'ids',
          userIds: selectedUserIds,
        });
        snapshotId = (snapRes.data.data as SelectionSnapshotSummary).snapshotId;
      }
      setBulkDeleteSnapshotId(snapshotId);
      const prevRes = await adminApi.previewBulkDelete({ snapshotId });
      setBulkDeletePreview(prevRes.data.data as BulkDeletePreviewData);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBulkDeleteError(msg || 'Could not preview bulk deletion.');
    } finally {
      setLoadingBulkDeletePreview(false);
    }
  }

  const updateSettingsMutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) => adminApi.updateSettings(payload),
    onSuccess: () => {
      setErrorMsg('');
      setStatusMsg('School settings updated and persisted.');
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to update school settings.');
    },
  });

  const docApprovalMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'approved' | 'rejected' | 'pending' | 'archived' }) =>
      documentApi.updateApproval(id, status),
    onSuccess: () => {
      setErrorMsg('');
      setStatusMsg('Document status updated.');
      queryClient.invalidateQueries({ queryKey: ['admin-documents'] });
      queryClient.invalidateQueries({ queryKey: ['admin-coverage'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-operation-history'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to update document status.');
    },
  });

  const docReprocessMutation = useMutation({
    mutationFn: (id: string) => documentApi.reprocess(id),
    onSuccess: () => {
      setErrorMsg('');
      setStatusMsg('Document reprocessed.');
      queryClient.invalidateQueries({ queryKey: ['admin-documents'] });
      queryClient.invalidateQueries({ queryKey: ['admin-coverage'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to reprocess document.');
    },
  });

  const docDeleteMutation = useMutation({
    mutationFn: (id: string) => documentApi.delete(id),
    onSuccess: () => {
      setErrorMsg('');
      setStatusMsg('Document deleted permanently.');
      queryClient.invalidateQueries({ queryKey: ['admin-documents'] });
      queryClient.invalidateQueries({ queryKey: ['admin-coverage'] });
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['admin-operation-history'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setErrorMsg(msg || 'Failed to delete document.');
    },
  });

  async function handleOpenPreview(docId: string) {
    setLoadingPreview(true);
    setPreviewData(null);
    try {
      const res = await documentApi.preview(docId);
      setPreviewData(res.data.data as DocumentPreviewData);
    } catch {
      setErrorMsg('Failed to load document chunk preview.');
    } finally {
      setLoadingPreview(false);
    }
  }

  function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    if (!newEmail.trim() || !newName.trim()) return;
    if (!sendInvite && newPassword.length < 8) {
      setErrorMsg('Please enter an initial password (at least 8 characters) or choose invite email.');
      return;
    }
    createUserMutation.mutate();
  }

  const activeImports = (importJobs || []).filter(
    (j) => j.status === 'processing' || j.status === 'queued'
  );
  const activeBulkOps = (bulkOperations || []).filter(
    (j) => j.status === 'processing' || j.status === 'queued'
  );
  const activeOpsCount = activeImports.length + activeBulkOps.length;
  const pendingDocsCount = (docs || []).filter((d) => d.approvalStatus === 'pending').length;

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-gradient-to-br from-purple-500 to-blue-500 rounded-xl flex items-center justify-center">
            <Shield size={16} className="text-white" />
          </div>
          <div>
            <p className="font-bold text-gray-900 text-sm">DoubtSolver AI</p>
            <p className="text-xs text-gray-400">{overview?.settings?.name || school?.name || 'Admin Portal'}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-600">{user?.fullName}</span>
          <button onClick={handleLogout} className="text-gray-500 hover:text-red-600 transition-colors">
            <LogOut size={16} />
          </button>
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-gray-900">School Admin Dashboard</h1>
            <p className="text-xs sm:text-sm text-gray-500">
              {overview?.settings?.name || school?.name} · Academic Year{' '}
              <strong>{overview?.settings?.academicYear || getDefaultAcademicYear()}</strong>
            </p>
          </div>
        </div>

        {/* Clean 7-Tab Navigation */}
        <nav className="bg-white rounded-2xl border border-gray-100 p-1.5 flex flex-wrap gap-1 mb-6">
          {(
            [
              { id: 'overview', label: 'Overview', icon: LayoutDashboard },
              { id: 'users', label: 'Manage Users', icon: Users },
              {
                id: 'documents',
                label: pendingDocsCount > 0 ? `Material Approvals (${pendingDocsCount})` : 'Material Approvals',
                icon: Shield,
              },
              { id: 'coverage', label: 'Material Coverage', icon: BookOpen },
              { id: 'usage', label: 'Usage & Quotas', icon: BarChart3 },
              { id: 'settings', label: 'School Settings', icon: Settings },
              { id: 'history', label: 'Operation History', icon: History },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium transition-colors ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                <Icon size={14} />
                {item.label}
              </button>
            );
          })}
        </nav>

        {overviewError && (
          <div className="mb-4 flex items-center justify-between gap-2 text-xs text-red-600 bg-red-50 p-3 rounded-xl">
            <span>Failed to load school overview metrics.</span>
            <button type="button" onClick={() => refetchOverview()} className="underline font-medium">
              Retry
            </button>
          </div>
        )}

        {statusMsg && (
          <div className="mb-4 flex items-center gap-2 text-xs text-green-700 bg-green-50 p-3 rounded-xl">
            <CheckCircle size={14} /> {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="mb-4 flex items-center gap-2 text-xs text-red-600 bg-red-50 p-3 rounded-xl">
            <AlertCircle size={14} /> {errorMsg}
          </div>
        )}

        {tab === 'overview' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white rounded-2xl border border-gray-100 p-4">
                <p className="text-xs text-gray-500">Active Students &amp; Staff</p>
                <p className="text-2xl font-bold text-gray-900 mt-1">
                  {overview?.stats.totalStudents || 0} / {overview?.stats.totalTeachers || 0}
                </p>
                <p className="text-[11px] text-gray-400 mt-0.5">Students · Teachers</p>
              </div>
              <div className="bg-white rounded-2xl border border-gray-100 p-4">
                <p className="text-xs text-gray-500">Approved Study Materials</p>
                <p className="text-2xl font-bold text-emerald-700 mt-1">
                  {overview?.stats.indexedApprovedDocuments ?? 0}
                </p>
                <p className="text-[11px] text-gray-400 mt-0.5">
                  {pendingDocsCount} pending review · {overview?.stats.totalDocuments || 0} total
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-gray-100 p-4">
                <p className="text-xs text-gray-500">Today&apos;s AI Usage</p>
                <p className="text-2xl font-bold text-blue-600 mt-1">
                  {(overview?.stats.dailyTokensUsed || 0).toLocaleString()}
                </p>
                <p className="text-[11px] text-gray-400 mt-0.5">
                  Limit: {(overview?.settings?.dailyQuotaTokens || 500000).toLocaleString()} tokens/day
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-gray-100 p-4">
                <p className="text-xs text-gray-500">Grounding &amp; Year</p>
                <p className="text-lg font-bold text-gray-900 mt-1">
                  {overview?.settings?.academicYear || getDefaultAcademicYear()}
                </p>
                <p className="text-[11px] text-gray-400 mt-0.5">
                  {overview?.settings?.strictGroundedMode ? 'Strict Grounded Mode' : 'Standard AI Mode'}
                </p>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-gray-100 p-5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <p className="font-semibold text-gray-900">Pilot Operational Workflows</p>
                <p className="text-gray-500 mt-0.5">
                  Teachers upload class materials; Designated Academic Reviewers &amp; School Admins verify and approve them. Use Operation History to inspect all import, bulk, and deletion jobs.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setTab('users')}
                  className="px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 font-medium"
                >
                  Manage Users
                </button>
                <button
                  type="button"
                  onClick={() => setTab('documents')}
                  className="px-3 py-1.5 rounded-lg bg-purple-50 text-purple-700 font-medium"
                >
                  Review Materials
                </button>
                <button
                  type="button"
                  onClick={() => setTab('coverage')}
                  className="px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 font-medium"
                >
                  Material Coverage
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-6">
            {/* Bulk Toolbar & Synthetic Cleanup Governance */}
            <div className="bg-white rounded-2xl border border-gray-100 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setImportTargetRole('student');
                    setActiveImportJob(null);
                    setImportModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                >
                  <FileSpreadsheet size={14} />
                  Import Students
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportTargetRole('teacher');
                    setActiveImportJob(null);
                    setImportModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
                >
                  <FileSpreadsheet size={14} />
                  Import Teachers
                </button>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setTemplateMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gray-100 text-gray-800 text-xs font-medium hover:bg-gray-200"
                  >
                    <Download size={14} />
                    Download Template
                  </button>
                  {templateMenuOpen && (
                    <div className="absolute left-0 mt-1.5 w-52 bg-white border border-gray-200 rounded-xl shadow-lg z-30 py-1 text-xs">
                      {[
                        { role: 'students' as const, format: 'xlsx' as const, label: 'Students Excel (.xlsx)' },
                        { role: 'students' as const, format: 'csv' as const, label: 'Students CSV (.csv)' },
                        { role: 'teachers' as const, format: 'xlsx' as const, label: 'Teachers Excel (.xlsx)' },
                        { role: 'teachers' as const, format: 'csv' as const, label: 'Teachers CSV (.csv)' },
                      ].map((t) => (
                        <button
                          key={`${t.role}-${t.format}`}
                          type="button"
                          onClick={async () => {
                            setTemplateMenuOpen(false);
                            const res = await adminApi.downloadTemplate(t.role, t.format);
                            const url = URL.createObjectURL(res.data as Blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `doubtsolver-${t.role}-template.${t.format}`;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            URL.revokeObjectURL(url);
                          }}
                          className="w-full text-left px-3 py-2 hover:bg-blue-50 text-gray-700"
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {syntheticPreview && syntheticPreview.count > 0 && (
                <button
                  type="button"
                  disabled={syntheticCleanupMutation.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Clean up ${syntheticPreview.count} verified synthetic test account(s) tagged by test runners? Real accounts will never be touched.`
                      )
                    ) {
                      syntheticCleanupMutation.mutate();
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium hover:bg-amber-100"
                >
                  <Sparkles size={13} />
                  Clean Up {syntheticPreview.count} Synthetic Test Account(s)
                </button>
              )}
            </div>

            {/* Single-User Provisioning Preserved */}
            <form onSubmit={handleCreateUser} className="bg-white rounded-2xl border border-gray-100 p-6 space-y-3">
              <h2 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                <UserPlus size={15} /> Provision Single Student / Teacher Account
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Full name"
                  required
                  className="px-3 py-2 border border-gray-200 rounded-xl text-xs"
                />
                <input
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="Email address"
                  required
                  className="px-3 py-2 border border-gray-200 rounded-xl text-xs"
                />
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as 'student' | 'teacher')}
                  className="px-3 py-2 border border-gray-200 rounded-xl text-xs"
                >
                  <option value="student">Student</option>
                  <option value="teacher">Teacher</option>
                </select>
                {newRole === 'student' && (
                  <select
                    value={newClass}
                    onChange={(e) => setNewClass(Number(e.target.value) as 11 | 12)}
                    className="px-3 py-2 border border-gray-200 rounded-xl text-xs"
                  >
                    <option value={11}>Class 11</option>
                    <option value={12}>Class 12</option>
                  </select>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {!sendInvite && (
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Initial password (min 8 chars)"
                    minLength={8}
                    required={!sendInvite}
                    className="px-3 py-2 border border-gray-200 rounded-xl text-xs w-64"
                  />
                )}
                <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sendInvite}
                    onChange={(e) => setSendInvite(e.target.checked)}
                    className="rounded border-gray-300"
                  />
                  Send invite email instead
                </label>
              </div>
              <button
                type="submit"
                disabled={createUserMutation.isPending}
                className="px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-medium hover:bg-blue-700"
              >
                Create Account
              </button>
            </form>

            {singleResetSlip && (
              <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-amber-950 flex items-center gap-1.5">
                    <KeyRound size={14} />
                    One-Time Password Recovery Slip (Not stored after close)
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-amber-300 rounded-lg text-amber-900 font-medium"
                    >
                      <Printer size={12} /> Print
                    </button>
                    <button
                      type="button"
                      onClick={() => setSingleResetSlip(null)}
                      className="px-2.5 py-1 bg-amber-900 text-white rounded-lg font-medium"
                    >
                      Done &amp; Clear
                    </button>
                  </div>
                </div>
                {singleResetSlip.entries.map((entry) => (
                  <div key={entry.userId} className="bg-white rounded-xl p-2.5 border border-amber-200 flex flex-wrap gap-4">
                    <span>Name: <strong>{entry.fullName}</strong></span>
                    <span>Login ID: <strong className="font-mono">{entry.loginIdentifier}</strong></span>
                    <span>Temp Password: <strong className="font-mono text-blue-700">{entry.temporaryPassword}</strong></span>
                  </div>
                ))}
              </div>
            )}

            {/* School Accounts: Search, Filters, Pagination & Cross-Page Bulk Selection */}
            <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-gray-900">
                  School Accounts ({usersPagination?.total ?? users?.length ?? 0})
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-xs">
                <div className="sm:col-span-2 relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => {
                      setUserSearch(e.target.value);
                      setUserPage(1);
                      setFilterSnapshot(null);
                    }}
                    placeholder="Search name, email, admission #, login ID..."
                    className="w-full pl-8 pr-3 py-2 border border-gray-200 rounded-xl"
                  />
                </div>
                <select
                  value={roleFilter}
                  onChange={(e) => {
                    setRoleFilter(e.target.value as 'all' | 'student' | 'teacher');
                    setUserPage(1);
                    setFilterSnapshot(null);
                  }}
                  className="px-3 py-2 border border-gray-200 rounded-xl bg-white"
                >
                  <option value="all">All Roles</option>
                  <option value="student">Students</option>
                  <option value="teacher">Teachers</option>
                </select>
                <select
                  value={classFilter}
                  onChange={(e) => {
                    setClassFilter(e.target.value as 'all' | '11' | '12');
                    setUserPage(1);
                    setFilterSnapshot(null);
                  }}
                  className="px-3 py-2 border border-gray-200 rounded-xl bg-white"
                >
                  <option value="all">All Classes</option>
                  <option value="11">Class 11</option>
                  <option value="12">Class 12</option>
                </select>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={sectionFilter}
                    onChange={(e) => {
                      setSectionFilter(e.target.value);
                      setUserPage(1);
                      setFilterSnapshot(null);
                    }}
                    placeholder="Section"
                    className="w-1/2 px-2.5 py-2 border border-gray-200 rounded-xl"
                  />
                  <select
                    value={activeFilter}
                    onChange={(e) => {
                      setActiveFilter(e.target.value as 'all' | 'active' | 'disabled');
                      setUserPage(1);
                      setFilterSnapshot(null);
                    }}
                    className="w-1/2 px-2 py-2 border border-gray-200 rounded-xl bg-white"
                  >
                    <option value="all">Any Status</option>
                    <option value="active">Active</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>
              </div>

              {/* Bulk Selection & Actions Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 border border-gray-200 rounded-xl p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const visibleIds = (users || [])
                        .filter((u) => u.id !== user?.id && u.role !== 'admin')
                        .map((u) => u.id);
                      setFilterSnapshot(null);
                      setSelectedUserIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-gray-200 font-medium text-gray-700 hover:bg-gray-100"
                  >
                    <CheckSquare size={12} />
                    Select Visible
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectAllMatching}
                    className="px-2.5 py-1 rounded-lg bg-white border border-gray-200 font-medium text-blue-700 hover:bg-blue-50"
                  >
                    Select All Matching ({usersPagination?.total ?? 0})
                  </button>
                  {(selectedUserIds.length > 0 || filterSnapshot) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUserIds([]);
                        setFilterSnapshot(null);
                      }}
                      className="px-2.5 py-1 rounded-lg text-gray-600 hover:bg-gray-200"
                    >
                      Clear Selection
                    </button>
                  )}
                  <span className="text-gray-600 font-medium">
                    {filterSnapshot
                      ? `${filterSnapshot.totalSelected} account(s) matched (server snapshot)`
                      : `${selectedUserIds.length} selected`}
                  </span>
                </div>

                {(selectedUserIds.length > 0 || filterSnapshot) && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={bulkStatusMutation.isPending}
                      onClick={() => bulkStatusMutation.mutate('disable')}
                      className="px-3 py-1 rounded-lg bg-amber-100 text-amber-900 font-medium hover:bg-amber-200 disabled:opacity-50"
                    >
                      Bulk Disable
                    </button>
                    <button
                      type="button"
                      disabled={bulkStatusMutation.isPending}
                      onClick={() => bulkStatusMutation.mutate('enable')}
                      className="px-3 py-1 rounded-lg bg-emerald-100 text-emerald-900 font-medium hover:bg-emerald-200 disabled:opacity-50"
                    >
                      Bulk Enable
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenBulkDeleteModal}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-red-600 text-white font-medium hover:bg-red-700"
                    >
                      <Trash2 size={12} />
                      Bulk Delete
                    </button>
                  </div>
                )}
              </div>

              {loadingUsers ? (
                <p className="text-xs text-gray-400">Loading accounts...</p>
              ) : usersError ? (
                <p className="text-xs text-red-600">Failed to load school accounts.</p>
              ) : !users || users.length === 0 ? (
                <p className="text-xs text-gray-400">No matching accounts found.</p>
              ) : (
                <div className="space-y-2">
                  {users.map((u) => {
                    const isProtectedAdmin =
                      u.role === 'admin' || u.role === 'school_admin' || u.role === 'platform_owner';
                    const selectable = u.id !== user?.id && !isProtectedAdmin;
                    const isChecked =
                      Boolean(filterSnapshot && selectable) || selectedUserIds.includes(u.id);
                    return (
                      <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-gray-100 text-xs">
                        <div className="flex items-start gap-2.5 min-w-0">
                          {selectable ? (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                setFilterSnapshot(null);
                                if (e.target.checked) {
                                  setSelectedUserIds((prev) => Array.from(new Set([...prev, u.id])));
                                } else {
                                  setSelectedUserIds((prev) => prev.filter((id) => id !== u.id));
                                }
                              }}
                              aria-label={`Select ${u.fullName}`}
                              className="mt-1 rounded border-gray-300"
                            />
                          ) : (
                            <span className="w-4" />
                          )}
                          <div className="min-w-0">
                            <p className="font-semibold text-gray-900 flex flex-wrap items-center gap-1.5">
                              <span>{u.fullName}</span>
                              <span className="text-gray-400 font-normal capitalize">
                                ({u.role}
                                {u.classLevel ? ` · Class ${u.classLevel}` : ''}
                                {u.section ? `-${u.section}` : ''})
                              </span>
                              {u.admissionNumber && (
                                <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 font-mono text-[10px]">
                                  {u.admissionNumber}
                                </span>
                              )}
                              {u.isAcademicReviewer && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold">
                                  Academic Reviewer / HOD
                                </span>
                              )}
                              {u.mustChangePassword && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 text-[10px] font-medium">
                                  First-login password pending
                                </span>
                              )}
                              {u.isSynthetic && (
                                <span className="px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 text-[10px] font-medium">
                                  Synthetic Test
                                </span>
                              )}
                            </p>
                            <p className="text-gray-400 truncate">
                              {u.loginIdentifier || u.email}
                              {u.assignedSubjects && u.assignedSubjects.length > 0
                                ? ` · ${u.assignedSubjects.join(', ')}`
                                : ''}
                              {u.assignedClasses && u.assignedClasses.length > 0
                                ? ` (Class ${u.assignedClasses.join('/')})`
                                : ''}
                            </p>
                          </div>
                        </div>
                        {u.id !== user?.id && (
                          <div className="flex flex-wrap items-center gap-2">
                            {resettingUserId === u.id ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  if (resetPasswordValue.length < 8) {
                                    setErrorMsg('New password must be at least 8 characters.');
                                    return;
                                  }
                                  resetPasswordMutation.mutate({ id: u.id, password: resetPasswordValue });
                                }}
                                className="flex flex-wrap items-center gap-1.5"
                              >
                                <input
                                  type="password"
                                  value={resetPasswordValue}
                                  onChange={(e) => setResetPasswordValue(e.target.value)}
                                  placeholder="New password (8+ chars)"
                                  minLength={8}
                                  required
                                  className="px-2.5 py-1 border border-gray-200 rounded-lg text-xs w-40"
                                />
                                <button
                                  type="submit"
                                  disabled={resetPasswordMutation.isPending}
                                  className="px-2.5 py-1 rounded-lg bg-blue-600 text-white hover:bg-blue-700 font-medium"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  disabled={resetPasswordMutation.isPending}
                                  onClick={() =>
                                    resetPasswordMutation.mutate({ id: u.id, generateTemporary: true })
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 font-medium"
                                >
                                  Temp Slip
                                </button>
                                <button
                                  type="button"
                                  disabled={resetPasswordMutation.isPending}
                                  onClick={() => resetPasswordMutation.mutate({ id: u.id })}
                                  title="Send password recovery email link via Supabase Auth"
                                  className="px-2.5 py-1 rounded-lg bg-purple-50 text-purple-700 hover:bg-purple-100 font-medium"
                                >
                                  Email Link
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResettingUserId(null);
                                    setResetPasswordValue('');
                                  }}
                                  className="px-2 py-1 rounded-lg bg-gray-100 text-gray-600 hover:bg-gray-200"
                                >
                                  Cancel
                                </button>
                              </form>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setResettingUserId(u.id);
                                  setResetPasswordValue('');
                                  setErrorMsg('');
                                }}
                                className="px-2.5 py-1 rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 font-medium"
                              >
                                Set / Reset Password
                              </button>
                            )}
                            <button
                              onClick={() => {
                                const action = u.isActive ? 'deactivate' : 'reactivate';
                                if (window.confirm(`Are you sure you want to ${action} "${u.fullName}"?`)) {
                                  toggleUserMutation.mutate({ id: u.id, isActive: !u.isActive });
                                }
                              }}
                              disabled={toggleUserMutation.isPending}
                              className={`px-3 py-1 rounded-lg font-medium ${
                                u.isActive ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'
                              }`}
                            >
                              {u.isActive ? 'Active (Disable)' : 'Disabled (Enable)'}
                            </button>
                            {u.role === 'teacher' && (
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingPermUser({
                                    id: u.id,
                                    fullName: u.fullName,
                                    isAcademicReviewer: Boolean(u.isAcademicReviewer),
                                    allSubjectsAuthorized: Boolean(u.permissions?.includes('all_subjects')),
                                    assignedSubjects: u.assignedSubjects || [],
                                    assignedClasses: u.assignedClasses || [],
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-medium"
                              >
                                <Award size={12} />
                                {u.isAcademicReviewer ? 'Reviewer Scope' : 'Assign Scope / Reviewer'}
                              </button>
                            )}
                            {!isProtectedAdmin && (
                              <button
                                type="button"
                                onClick={() => openDeleteModal(u.id)}
                                disabled={deleteUserMutation.isPending}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 font-medium disabled:opacity-50"
                              >
                                <Trash2 size={12} />
                                Delete Permanently
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {usersPagination && usersPagination.totalPages > 1 && (
                <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs text-gray-600">
                  <span>
                    Page {usersPagination.page} of {usersPagination.totalPages} ({usersPagination.total} total)
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={userPage <= 1}
                      onClick={() => setUserPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 disabled:opacity-40"
                    >
                      <ChevronLeft size={13} /> Prev
                    </button>
                    <button
                      type="button"
                      disabled={userPage >= usersPagination.totalPages}
                      onClick={() => setUserPage((p) => p + 1)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 disabled:opacity-40"
                    >
                      Next <ChevronRight size={13} />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Compact Active Operation Indicator (full history lives in Operation History tab) */}
            {activeOpsCount > 0 && (
              <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-blue-900">
                <div className="flex items-center gap-2">
                  <Loader2 size={15} className="animate-spin text-blue-600" />
                  <span>
                    <strong>{activeOpsCount}</strong> background batch operation(s) currently running (
                    {activeImports.length} import, {activeBulkOps.length} bulk user op).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('history')}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-700"
                >
                  Open Operation History
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'documents' && (
          <div className="space-y-6">
            <div className="bg-blue-50/70 border border-blue-100 rounded-2xl p-4 text-xs text-blue-900 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">Role Separation Policy: Faculty Upload · Admin &amp; Reviewers Approve</p>
                <p className="text-blue-800/80 mt-0.5">
                  Teachers upload study materials in the Teacher Portal. School Admins review source provenance &amp; metadata, approve official NCERT/GSEB texts, reject invalid drafts, or archive superseded editions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTab('coverage')}
                className="px-3 py-1.5 rounded-lg bg-white border border-blue-200 text-blue-700 font-medium"
              >
                View Material Coverage &rarr;
              </button>
            </div>

            <div className="bg-white rounded-2xl border border-gray-100 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h3 className="text-sm font-semibold text-gray-900">
                  School Documents &amp; Official Source Approvals
                </h3>
                <div className="flex flex-wrap gap-1 text-xs">
                  {(['all', 'pending', 'approved', 'rejected', 'archived'] as const).map((statusOpt) => (
                    <button
                      key={statusOpt}
                      type="button"
                      onClick={() => setDocApprovalFilter(statusOpt)}
                      className={`px-2.5 py-1 rounded-lg capitalize font-medium ${
                        docApprovalFilter === statusOpt
                          ? 'bg-purple-600 text-white'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      {statusOpt}
                    </button>
                  ))}
                </div>
              </div>
              {loadingDocs ? (
                <p className="text-xs text-gray-400">Loading documents...</p>
              ) : docsError ? (
                <p className="text-xs text-red-600">Failed to load documents.</p>
              ) : !docs || docs.filter((d) => docApprovalFilter === 'all' || d.approvalStatus === docApprovalFilter).length === 0 ? (
                <p className="text-xs text-gray-400">No curriculum documents match this filter.</p>
              ) : (
                <div className="space-y-2.5">
                  {docs
                    .filter((d) => docApprovalFilter === 'all' || d.approvalStatus === docApprovalFilter)
                    .map((doc) => (
                    <div key={doc.id} className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-gray-100 text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText size={15} className="text-purple-600 flex-shrink-0" />
                        <div className="min-w-0">
                          <p className="font-semibold text-gray-900 truncate">
                            {doc.title} <span className="text-gray-400 font-normal">v{doc.version}</span>
                          </p>
                          <p className="text-gray-500">
                            Class {doc.classLevel} {doc.subjectName}
                            {doc.chapterName ? ` · ${doc.chapterName}` : ''} · {doc.academicYear} · {doc.sourceType} ·{' '}
                            {doc.processingStatus} ({doc.chunkCount} chunks) ·{' '}
                            <span
                              className={
                                doc.approvalStatus === 'approved'
                                  ? 'text-emerald-700 font-semibold'
                                  : doc.approvalStatus === 'archived'
                                  ? 'text-gray-500 font-semibold'
                                  : doc.approvalStatus === 'rejected'
                                  ? 'text-red-600 font-semibold'
                                  : 'text-amber-700 font-semibold'
                              }
                            >
                              {doc.approvalStatus}
                            </span>
                            {doc.sourceAuthority ? ` · ${doc.sourceAuthority}` : ''}
                          </p>
                          {doc.errorMessage && <p className="text-red-600 mt-0.5">{doc.errorMessage}</p>}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenPreview(doc.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200"
                        >
                          <Eye size={12} /> Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => docReprocessMutation.mutate(doc.id)}
                          disabled={docReprocessMutation.isPending}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-blue-50 text-blue-700 rounded-lg hover:bg-blue-100"
                        >
                          <RotateCcw size={12} /> Reprocess
                        </button>
                        {doc.approvalStatus !== 'approved' && doc.approvalStatus !== 'archived' && doc.processingStatus === 'indexed' && (
                          <button
                            type="button"
                            onClick={() => docApprovalMutation.mutate({ id: doc.id, status: 'approved' })}
                            className="px-2.5 py-1 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium"
                          >
                            Approve Official / Source
                          </button>
                        )}
                        {doc.approvalStatus !== 'rejected' && doc.approvalStatus !== 'archived' && (
                          <button
                            type="button"
                            onClick={() => docApprovalMutation.mutate({ id: doc.id, status: 'rejected' })}
                            className="px-2 py-1 bg-amber-50 text-amber-700 rounded-lg hover:bg-amber-100"
                          >
                            Reject
                          </button>
                        )}
                        {doc.approvalStatus === 'approved' && (
                          <button
                            type="button"
                            onClick={() => {
                              if (window.confirm(`Archive "${doc.title}"?`)) {
                                docApprovalMutation.mutate({ id: doc.id, status: 'archived' });
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200"
                          >
                            <Archive size={12} /> Archive
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(`Delete "${doc.title}"?`)) {
                              docDeleteMutation.mutate(doc.id);
                            }
                          }}
                          className="p-1.5 text-gray-400 hover:text-red-500 rounded-lg"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'coverage' && (
          <div className="space-y-4">
            {loadingCoverage ? (
              <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center text-xs text-gray-400">
                Loading Material Coverage...
              </div>
            ) : materialCoverage ? (
              <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                      <BookOpen size={15} className="text-blue-600" />
                      School Material Coverage ({materialCoverage.academicYear})
                    </h3>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {materialCoverage.chapterMetadataSource ||
                        'Tracks standard Class 11–12 chapters with approved materials vs. chapters with No Uploaded Material Yet.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {materialCoverage.availableAcademicYears &&
                      materialCoverage.availableAcademicYears.length > 0 && (
                        <select
                          value={coverageYear || materialCoverage.academicYear}
                          onChange={(e) => setCoverageYear(e.target.value)}
                          className="px-2.5 py-1.5 border border-gray-200 rounded-lg bg-white text-gray-700"
                        >
                          {materialCoverage.availableAcademicYears.map((yr) => (
                            <option key={yr} value={yr}>
                              Year: {yr}
                            </option>
                          ))}
                        </select>
                      )}
                    {(
                      [
                        { id: 'all', label: 'All Chapters' },
                        { id: 'missing', label: 'Missing Material' },
                        { id: 'covered', label: 'Covered' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setCoverageFilter(f.id)}
                        className={`px-2.5 py-1 rounded-lg font-medium ${
                          coverageFilter === f.id
                            ? 'bg-blue-600 text-white'
                            : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 bg-blue-50/70 rounded-xl">
                    <div className="text-blue-700">Uploaded / Indexed</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.totalDocuments} / {materialCoverage.totals.indexedDocuments}
                    </div>
                  </div>
                  <div className="p-3 bg-emerald-50/70 rounded-xl">
                    <div className="text-emerald-700">Approved Materials</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.approvedDocuments}
                    </div>
                  </div>
                  <div className="p-3 bg-amber-50/70 rounded-xl">
                    <div className="text-amber-800">Pending / Failed</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.pendingReviewDocuments} /{' '}
                      {materialCoverage.totals.failedOrNeedsOcrDocuments}
                    </div>
                  </div>
                  <div className="p-3 bg-gray-100 rounded-xl">
                    <div className="text-gray-600">No Uploaded Material Yet</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.chaptersWithMissingMaterial} /{' '}
                      {materialCoverage.totals.totalStandardChapters} ch
                    </div>
                  </div>
                </div>

                <div className="max-h-96 overflow-y-auto divide-y divide-gray-100 border border-gray-100 rounded-xl text-xs">
                  {materialCoverage.chapters
                    .filter((ch) =>
                      coverageFilter === 'missing'
                        ? ch.statusLabel === 'No Uploaded Material Yet'
                        : coverageFilter === 'covered'
                          ? ch.statusLabel === 'Covered (Approved)'
                          : true
                    )
                    .map((ch) => (
                      <div
                        key={`${ch.classLevel}-${ch.subjectName}-${ch.chapterName}`}
                        className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <span className="font-medium text-gray-900">
                            Class {ch.classLevel} {ch.subjectName}
                          </span>{' '}
                          · <span className="text-gray-600">{ch.chapterName}</span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            ch.statusLabel === 'Covered (Approved)'
                              ? 'bg-emerald-50 text-emerald-700'
                              : ch.statusLabel === 'Pending Review'
                                ? 'bg-amber-50 text-amber-800'
                                : ch.statusLabel === 'Processing Failed / Needs OCR'
                                  ? 'bg-red-50 text-red-700'
                                  : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          {ch.statusLabel}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            ) : null}
          </div>
        )}

        {tab === 'settings' && overview?.settings && (
          <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-5">
            <h2 className="text-sm font-semibold text-gray-900">School Configuration, Curriculum Year &amp; Quotas</h2>

            {(overview.settings.platformAiKillSwitchEnabled || overview.settings.aiPaused) && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center gap-2">
                <Lock size={14} className="shrink-0" />
                <span>
                  {overview.settings.platformAiKillSwitchEnabled
                    ? 'Platform-wide AI is currently paused by the Platform Owner.'
                    : 'AI doubt solving for this school is currently paused by the Platform Owner.'}
                </span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                updateSettingsMutation.mutate({
                  name: schoolNameDraft.trim(),
                  academicYear: academicYearDraft.trim(),
                  dailyQuotaTokens: Math.min(
                    Number(dailyQuotaDraft),
                    overview.settings?.ownerImposedMaxDailyQuotaTokens || 50_000_000
                  ),
                  allowedClasses: allowedClassesDraft.length > 0 ? allowedClassesDraft : [11, 12],
                  activeSubjects: activeSubjectsDraft.length > 0 ? activeSubjectsDraft : [...SUBJECTS],
                });
              }}
              className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs"
            >
              <div>
                <label className="block font-medium text-gray-700 mb-1">School Name</label>
                <input
                  type="text"
                  value={schoolNameDraft}
                  onChange={(e) => setSchoolNameDraft(e.target.value)}
                  minLength={2}
                  required
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-medium text-gray-700 mb-1">Active Academic Year</label>
                <div className="flex gap-1.5">
                  <select
                    value={['2025-2026', '2026-2027', '2027-2028'].includes(academicYearDraft) ? academicYearDraft : '__custom__'}
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') setAcademicYearDraft(e.target.value);
                    }}
                    className="px-2.5 py-2 border border-gray-200 rounded-xl bg-white"
                  >
                    <option value="2026-2027">2026-2027</option>
                    <option value="2025-2026">2025-2026</option>
                    <option value="2027-2028">2027-2028</option>
                    <option value="__custom__">Custom</option>
                  </select>
                  <input
                    type="text"
                    value={academicYearDraft}
                    onChange={(e) => setAcademicYearDraft(e.target.value)}
                    minLength={4}
                    maxLength={20}
                    required
                    placeholder={getDefaultAcademicYear()}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl"
                  />
                </div>
                <p className="text-[11px] text-gray-400 mt-1">
                  New uploads inherit this active year; historical materials stay preserved under their uploaded year.
                </p>
              </div>
              <div>
                <label className="block font-medium text-gray-700 mb-1">
                  Daily School AI Token Quota
                  {overview.settings.ownerImposedMaxDailyQuotaTokens && (
                    <span className="text-[11px] text-gray-400 font-normal ml-1">
                      (Max ceiling: {overview.settings.ownerImposedMaxDailyQuotaTokens.toLocaleString()})
                    </span>
                  )}
                </label>
                <input
                  type="number"
                  value={dailyQuotaDraft}
                  onChange={(e) => setDailyQuotaDraft(Number(e.target.value))}
                  min={1000}
                  max={overview.settings.ownerImposedMaxDailyQuotaTokens || 50000000}
                  step={1000}
                  required
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-medium text-gray-700 mb-1">Allowed Classes</label>
                <div className="flex gap-3 pt-1">
                  {[11, 12].map((cls) => (
                    <label key={cls} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={allowedClassesDraft.includes(cls)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setAllowedClassesDraft((p) => Array.from(new Set([...p, cls])).sort());
                          } else if (allowedClassesDraft.length > 1) {
                            setAllowedClassesDraft((p) => p.filter((c) => c !== cls));
                          }
                        }}
                      />
                      Class {cls}
                    </label>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className="block font-medium text-gray-700 mb-1">Active Subjects</label>
                <div className="flex flex-wrap gap-3 pt-1">
                  {SUBJECTS.map((subj) => (
                    <label key={subj} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={activeSubjectsDraft.includes(subj)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setActiveSubjectsDraft((p) => Array.from(new Set([...p, subj])));
                          } else if (activeSubjectsDraft.length > 1) {
                            setActiveSubjectsDraft((p) => p.filter((s) => s !== subj));
                          }
                        }}
                      />
                      {subj}
                    </label>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-3 flex justify-end">
                <button
                  type="submit"
                  disabled={updateSettingsMutation.isPending}
                  className="px-4 py-2 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 disabled:opacity-50"
                >
                  {updateSettingsMutation.isPending ? 'Saving...' : 'Save School Settings'}
                </button>
              </div>
            </form>

            <div className="flex items-center justify-between p-4 rounded-xl bg-gray-50 border border-gray-100">
              <div>
                <p className="text-sm font-medium text-gray-900">
                  Strict Approved-Source Grounded Mode
                  {overview.settings.platformGroundingPolicy &&
                    overview.settings.platformGroundingPolicy !== 'school_configurable' && (
                      <span className="ml-2 px-2 py-0.5 text-[11px] rounded bg-indigo-50 text-indigo-700">
                        Locked by Platform Owner ({overview.settings.platformGroundingPolicy})
                      </span>
                    )}
                </p>
                <p className="text-xs text-gray-500">
                  When enabled, text and image doubts without matching approved school/NCERT documents are marked unverified instead of answering from general AI.
                </p>
              </div>
              <button
                onClick={() =>
                  updateSettingsMutation.mutate({
                    strictGroundedMode: !overview.settings!.strictGroundedMode,
                  })
                }
                disabled={
                  updateSettingsMutation.isPending ||
                  (overview.settings.platformGroundingPolicy !== undefined &&
                    overview.settings.platformGroundingPolicy !== 'school_configurable')
                }
                className={`px-4 py-2 rounded-xl text-xs font-medium disabled:opacity-50 ${
                  overview.settings.strictGroundedMode
                    ? 'bg-emerald-600 text-white'
                    : 'bg-gray-200 text-gray-700'
                }`}
              >
                {overview.settings.strictGroundedMode ? 'Enabled' : 'Disabled'}
              </button>
            </div>
          </div>
        )}

        {tab === 'usage' && (
          <div className="space-y-4">
            <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
              <h2 className="text-sm font-semibold text-gray-900">Aggregated School Usage &amp; Daily Quota Monitoring</h2>
              <div className="p-3.5 bg-blue-50/60 border border-blue-100 rounded-xl space-y-1.5 text-xs">
                <div className="flex items-center justify-between font-medium text-blue-900">
                  <span>Today&apos;s School Daily Token Quota</span>
                  <span>
                    {(overview?.stats.dailyTokensUsed ?? 0).toLocaleString()} /{' '}
                    {(overview?.settings?.dailyQuotaTokens ?? 500000).toLocaleString()} tokens
                  </span>
                </div>
                <div className="w-full h-2 bg-white rounded-full overflow-hidden border border-blue-100">
                  <div
                    className="h-full bg-blue-600 transition-all"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          ((overview?.stats.dailyTokensUsed ?? 0) /
                            Math.max(1, overview?.settings?.dailyQuotaTokens ?? 500000)) *
                            100
                        )
                      )}%`,
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="p-3 bg-gray-50 rounded-xl">
                  <p className="text-gray-500">Conversations</p>
                  <p className="text-lg font-bold text-gray-900">{overview?.stats.totalConversations || 0}</p>
                </div>
                <div className="p-3 bg-gray-50 rounded-xl">
                  <p className="text-gray-500">Total Messages</p>
                  <p className="text-lg font-bold text-gray-900">{overview?.stats.totalMessages || 0}</p>
                </div>
                <div className="p-3 bg-gray-50 rounded-xl">
                  <p className="text-gray-500">Prompt Tokens</p>
                  <p className="text-lg font-bold text-gray-900">{overview?.stats.totalPromptTokens || 0}</p>
                </div>
                <div className="p-3 bg-gray-50 rounded-xl">
                  <p className="text-gray-500">Completion Tokens</p>
                  <p className="text-lg font-bold text-gray-900">{overview?.stats.totalCompletionTokens || 0}</p>
                </div>
                <div className="p-3 bg-gray-50 rounded-xl">
                  <p className="text-gray-500">Total Tokens</p>
                  <p className="text-lg font-bold text-blue-600">{overview?.stats.totalTokens || 0}</p>
                </div>
              </div>

              {overview?.stats.telemetry && (
                <div className="p-4 rounded-xl bg-gray-50 border border-gray-100 space-y-3 text-xs">
                  <p className="font-semibold text-gray-800">Pilot Guardrails &amp; Daily AI Call Telemetry</p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <p className="text-gray-500">Today&apos;s Questions / Students</p>
                      <p className="font-semibold text-gray-900">
                        {overview.stats.telemetry.todayQuestionsCount} q ·{' '}
                        {overview.stats.telemetry.activeStudentsToday ?? 0} active
                      </p>
                    </div>
                    <div>
                      <p className="text-gray-500">Difficulty Mix (E / M / H)</p>
                      <p className="font-semibold text-gray-900">
                        {overview.stats.telemetry.easyCount ?? 0} /{' '}
                        {overview.stats.telemetry.mediumCount ?? 0} /{' '}
                        {overview.stats.telemetry.hardCount ?? 0}
                      </p>
                    </div>
                    <div>
                      <p className="text-gray-500">AI Calls (OK / Fail / Rate)</p>
                      <p className="font-semibold text-gray-900">
                        {overview.stats.telemetry.aiCallsSucceeded} /{' '}
                        {overview.stats.telemetry.aiCallsFailed} (
                        {overview.stats.telemetry.aiFailureRatePct ?? 0}%)
                      </p>
                    </div>
                    <div>
                      <p className="text-gray-500">OCR Failures / Avg Latency</p>
                      <p className="font-semibold text-gray-900">
                        {overview.stats.telemetry.ocrFailureRatePct ?? 0}% ·{' '}
                        {overview.stats.telemetry.averageLatencyMs ?? 0} ms
                      </p>
                    </div>
                    <div>
                      <p className="text-gray-500">Today&apos;s Image Doubts</p>
                      <p className="font-semibold text-gray-900">{overview.stats.telemetry.todayImagesCount}</p>
                    </div>
                    <div>
                      <p className="text-gray-500">Est. Spend (Today / Total)</p>
                      <p className="font-semibold text-gray-900">
                        ${(overview.stats.telemetry.todayEstimatedCostUsd ?? 0).toFixed(4)} / $
                        {(overview.stats.telemetry.totalEstimatedCostUsd ?? 0).toFixed(4)}
                      </p>
                    </div>
                    <div>
                      <p className="text-gray-500">Remaining School Tokens</p>
                      <p className="font-semibold text-gray-900">
                        {(overview.stats.telemetry.remainingSchoolTokens ?? 0).toLocaleString()}
                      </p>
                    </div>
                    <div>
                      <p className="text-gray-500">Per-Student Daily Caps</p>
                      <p className="font-semibold text-gray-900">
                        {overview.stats.telemetry.dailyQuestionQuotaPerStudent} q ·{' '}
                        {overview.stats.telemetry.dailyImageQuotaPerStudent} img
                      </p>
                    </div>
                  </div>
                  {(overview.stats.telemetry.perStudentUsage?.length ?? 0) > 0 && (
                    <div className="pt-2 border-t border-gray-200">
                      <p className="font-medium text-gray-700 mb-1.5">Per-Student AI Usage (Recent)</p>
                      <div className="max-h-36 overflow-y-auto space-y-1">
                        {overview.stats.telemetry.perStudentUsage!.slice(0, 10).map((row) => (
                          <div key={row.studentId} className="flex items-center justify-between text-[11px] text-gray-700">
                            <span className="truncate max-w-[45%]">{row.fullName}</span>
                            <span>{row.questions} q · {row.tokens.toLocaleString()} tok · ${row.estimatedCostUsd.toFixed(4)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'history' && (
          <div className="space-y-4">
            <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-gray-900">School Operation History</h2>
                  <p className="text-xs text-gray-500">
                    Immutable record of bulk imports, user operations, deletions, and governance audit logs (credentials are never stored or exposed).
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="relative">
                  <Search size={13} className="absolute left-3 top-2.5 text-gray-400" />
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => {
                      setHistorySearch(e.target.value);
                      setHistoryPage(1);
                    }}
                    placeholder="Search actions, actor, file name..."
                    className="w-full pl-8 pr-3 py-2 border border-gray-200 rounded-xl"
                  />
                </div>
                <select
                  value={historyCategory}
                  onChange={(e) => {
                    setHistoryCategory(
                      e.target.value as 'all' | 'imports' | 'bulk' | 'deletions' | 'audit'
                    );
                    setHistoryPage(1);
                  }}
                  className="px-3 py-2 border border-gray-200 rounded-xl bg-white"
                >
                  <option value="all">All Categories</option>
                  <option value="imports">Bulk Imports</option>
                  <option value="bulk">Bulk User Ops</option>
                  <option value="deletions">User Deletions</option>
                  <option value="audit">Governance Audit Logs</option>
                </select>
                <select
                  value={historyStatus}
                  onChange={(e) => {
                    setHistoryStatus(e.target.value);
                    setHistoryPage(1);
                  }}
                  className="px-3 py-2 border border-gray-200 rounded-xl bg-white"
                >
                  <option value="all">All Statuses</option>
                  <option value="completed">Completed</option>
                  <option value="completed_with_errors">Completed With Errors</option>
                  <option value="processing">Processing</option>
                  <option value="failed">Failed</option>
                </select>
              </div>

              {loadingHistory ? (
                <p className="text-xs text-gray-400 py-4 text-center">Loading operation history...</p>
              ) : !operationHistoryRes || operationHistoryRes.items.length === 0 ? (
                <p className="text-xs text-gray-400 py-4 text-center">No matching operation history entries.</p>
              ) : (
                <div className="overflow-x-auto border border-gray-100 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-gray-50 text-gray-600">
                      <tr>
                        <th className="p-2.5">Date / Time</th>
                        <th className="p-2.5">Action &amp; Summary</th>
                        <th className="p-2.5">Actor</th>
                        <th className="p-2.5">Target</th>
                        <th className="p-2.5">Status</th>
                        <th className="p-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {operationHistoryRes.items.map((item) => (
                        <tr key={item.id}>
                          <td className="p-2.5 whitespace-nowrap text-gray-500">
                            {new Date(item.createdAt).toLocaleString()}
                          </td>
                          <td className="p-2.5">
                            <div className="font-medium text-gray-900">{item.action}</div>
                            <div className="text-[11px] text-gray-500">{item.summary}</div>
                          </td>
                          <td className="p-2.5 whitespace-nowrap text-gray-700">
                            {item.actorName || item.actorRole}
                          </td>
                          <td className="p-2.5 whitespace-nowrap text-gray-600">
                            {item.targetType}
                            {item.targetCount !== undefined ? ` (${item.targetCount})` : ''}
                          </td>
                          <td className="p-2.5 whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium capitalize ${
                                item.status === 'completed'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : item.status === 'failed'
                                    ? 'bg-red-50 text-red-700'
                                    : 'bg-amber-50 text-amber-800'
                              }`}
                            >
                              {item.status.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="p-2.5 text-right whitespace-nowrap space-x-1.5">
                            <button
                              type="button"
                              onClick={() => setHistoryDetailItem(item)}
                              className="px-2 py-1 rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 font-medium"
                            >
                              View Details
                            </button>
                            {item.canRetry && (
                              <button
                                type="button"
                                onClick={async () => {
                                  if (item.retryKind === 'import') {
                                    await adminApi.retryImport(item.sourceId);
                                  } else if (item.retryKind === 'bulk_delete') {
                                    await adminApi.retryBulkOperation(item.sourceId);
                                  }
                                  queryClient.invalidateQueries({ queryKey: ['admin-operation-history'] });
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-600 text-white hover:bg-blue-700 font-medium"
                              >
                                <RotateCcw size={11} /> Retry
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {operationHistoryRes && operationHistoryRes.pagination.totalPages > 1 && (
                <div className="flex items-center justify-between pt-2 text-xs text-gray-600">
                  <span>
                    Page {operationHistoryRes.pagination.page} of{' '}
                    {operationHistoryRes.pagination.totalPages} ({operationHistoryRes.pagination.total} entries)
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={historyPage <= 1}
                      onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 disabled:opacity-40"
                    >
                      <ChevronLeft size={13} /> Prev
                    </button>
                    <button
                      type="button"
                      disabled={historyPage >= operationHistoryRes.pagination.totalPages}
                      onClick={() => setHistoryPage((p) => p + 1)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 disabled:opacity-40"
                    >
                      Next <ChevronRight size={13} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <DocumentPreviewModal
        preview={previewData}
        loading={loadingPreview}
        onClose={() => {
          setPreviewData(null);
          setLoadingPreview(false);
        }}
      />
      <UserDeletionModal
        open={deleteModalOpen}
        loadingPreview={loadingDeletePreview}
        previewError={deletePreviewError}
        preview={deletePreview}
        isDeleting={deleteUserMutation.isPending}
        deleteError={deleteExecError}
        deleteJobStatus={deleteJobStatus}
        onClose={() => {
          if (!deleteUserMutation.isPending) {
            setDeleteModalOpen(false);
          }
        }}
        onConfirmDelete={(userId) => deleteUserMutation.mutate(userId)}
      />
      <BulkImportModal
        open={importModalOpen}
        targetRole={importTargetRole}
        defaultAcademicYear={overview?.settings?.academicYear || getDefaultAcademicYear()}
        initialJob={activeImportJob}
        onClose={() => {
          setImportModalOpen(false);
          setActiveImportJob(null);
        }}
        onJobUpdated={() => {
          queryClient.invalidateQueries({ queryKey: ['admin-users'] });
          queryClient.invalidateQueries({ queryKey: ['admin-import-jobs'] });
          queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
          queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
        }}
      />
      <BulkDeleteModal
        open={bulkDeleteOpen}
        loading={loadingBulkDeletePreview}
        executing={bulkDeleteMutation.isPending}
        preview={bulkDeletePreview}
        error={bulkDeleteError}
        onClose={() => {
          if (!bulkDeleteMutation.isPending) {
            setBulkDeleteOpen(false);
          }
        }}
        onConfirm={(confirmText) => bulkDeleteMutation.mutate(confirmText)}
      />
      {editingPermUser && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-bold text-base text-gray-900">
              Academic Scope &amp; Reviewer · {editingPermUser.fullName}
            </h3>
            <p className="text-xs text-gray-600">
              Assign subjects/classes taught and optionally designate as an Academic Reviewer / HOD able to approve peer-uploaded school materials (never self-uploads or official NCERT/GSEB texts).
            </p>
            <label className="flex items-center gap-2 p-3 rounded-xl bg-indigo-50 border border-indigo-100 text-xs font-medium text-indigo-900">
              <input
                type="checkbox"
                checked={editingPermUser.isAcademicReviewer}
                onChange={(e) =>
                  setEditingPermUser({
                    ...editingPermUser,
                    isAcademicReviewer: e.target.checked,
                  })
                }
              />
              Designate as Academic Reviewer / HOD
            </label>

            <label className="flex items-center gap-2 p-3 rounded-xl bg-amber-50 border border-amber-100 text-xs font-medium text-amber-900">
              <input
                type="checkbox"
                checked={editingPermUser.allSubjectsAuthorized}
                onChange={(e) =>
                  setEditingPermUser({
                    ...editingPermUser,
                    allSubjectsAuthorized: e.target.checked,
                  })
                }
              />
              Authorize All Science Subjects (Explicit School-Wide Teacher Grant)
            </label>

            <div className="space-y-1.5 text-xs">
              <div className="font-medium text-gray-700">Assigned Classes (Required for Teacher Access)</div>
              <div className="flex gap-4">
                {[11, 12].map((cls) => (
                  <label key={cls} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={editingPermUser.assignedClasses.includes(cls)}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? Array.from(new Set([...editingPermUser.assignedClasses, cls])).sort()
                          : editingPermUser.assignedClasses.filter((c) => c !== cls);
                        setEditingPermUser({ ...editingPermUser, assignedClasses: next });
                      }}
                    />
                    Class {cls}
                  </label>
                ))}
              </div>
            </div>

            {!editingPermUser.allSubjectsAuthorized && (
              <div className="space-y-1.5 text-xs">
                <div className="font-medium text-gray-700">
                  Assigned Subjects (Default-deny when empty)
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {SUBJECTS.map((subj) => (
                    <label key={subj} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={editingPermUser.assignedSubjects.includes(subj)}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? Array.from(new Set([...editingPermUser.assignedSubjects, subj]))
                            : editingPermUser.assignedSubjects.filter((s) => s !== subj);
                          setEditingPermUser({ ...editingPermUser, assignedSubjects: next });
                        }}
                      />
                      {subj}
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingPermUser(null)}
                className="px-3.5 py-2 text-xs border border-gray-200 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={updatePermissionsMutation.isPending}
                onClick={() => updatePermissionsMutation.mutate(editingPermUser)}
                className="px-4 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl hover:bg-indigo-700"
              >
                {updatePermissionsMutation.isPending ? 'Saving...' : 'Save Permissions'}
              </button>
            </div>
          </div>
        </div>
      )}
      {historyDetailItem && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-3 shadow-xl">
            <h3 className="font-bold text-sm text-gray-900">{historyDetailItem.action}</h3>
            <p className="text-xs text-gray-600">{historyDetailItem.summary}</p>
            <p className="text-[11px] text-gray-400">
              Actor: {historyDetailItem.actorName || historyDetailItem.actorRole} · Status: {historyDetailItem.status} ·{' '}
              {new Date(historyDetailItem.createdAt).toLocaleString()}
            </p>
            {historyDetailItem.details && (
              <pre className="p-3 bg-gray-50 border border-gray-100 rounded-xl text-[11px] overflow-x-auto text-gray-700">
                {JSON.stringify(historyDetailItem.details, null, 2)}
              </pre>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setHistoryDetailItem(null)}
                className="px-3.5 py-1.5 text-xs bg-gray-900 text-white rounded-lg"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
