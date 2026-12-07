import { FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Cpu,
  History,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  PauseCircle,
  PlayCircle,
  Plus,
  RotateCcw,
  Shield,
  ShieldAlert,
  Sliders,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import {
  APPROVED_EASY_MODELS,
  APPROVED_GEMINI_MODELS,
  type ApprovedEasyModel,
  type ApprovedGeminiModel,
  type EasyReasoningEffort,
  type GroundingPolicyMode,
  type PlatformAiConfigVersion,
  type PlatformAiSettings,
  type PlatformSchoolSummary,
  type ProviderErrorEvent,
  type SchoolAdminAssignment,
  type VisualExplanationPolicy,
} from '@doubtsolver/shared';
import { logoutSession, ownerApi } from '../../services/api';
import { useAuthStore } from '../../store/authStore';

type OwnerTab = 'overview' | 'schools' | 'ai-control' | 'health' | 'history' | 'audit';

interface ProviderKeyStatus {
  geminiConfigured: boolean;
  geminiDisabledByPilot?: boolean;
  openaiConfigured: boolean;
  claudeOrCustomConfigured?: boolean;
  customEndpointConfigured: boolean;
  embeddingProvider?: string;
  embeddingModel?: string;
  embeddingAvailable?: boolean;
  localOcrAvailable?: boolean;
  keyManagementMode: string;
}

interface OwnerOverviewResponse {
  summary: {
    totalSchools: number;
    activeSchools: number;
    suspendedSchools: number;
    onboardingSchools: number;
    totalRegisteredStudents: number;
    totalActiveStudents: number;
    totalTeachers: number;
    dailyAiRequests: number;
    weeklyAiRequests: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalTokens: number;
    estimatedOperatingApiCostUsd: number;
    costNote: string;
    recentProviderErrorsCount: number;
  };
  aiSettings: PlatformAiSettings;
  providerKeyStatus: ProviderKeyStatus;
  schools: PlatformSchoolSummary[];
}

interface OneTimeSlipData {
  slipId: string;
  entries: Array<{
    userId: string;
    fullName: string;
    loginIdentifier: string;
    temporaryPassword: string;
  }>;
}

export default function PlatformOwnerDashboard() {
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<OwnerTab>('overview');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // New School form state
  const [showCreateSchool, setShowCreateSchool] = useState(false);
  const [schoolName, setSchoolName] = useState('');
  const [schoolCode, setSchoolCode] = useState('');
  const [schoolBoard, setSchoolBoard] = useState('GSEB');
  const [schoolMedium, setSchoolMedium] = useState<'English' | 'Gujarati' | 'Hindi'>('English');
  const [schoolPlan, setSchoolPlan] = useState<'pilot_v1' | 'standard' | 'enterprise'>('pilot_v1');
  const [licensedStudentLimit, setLicensedStudentLimit] = useState(50);
  const [schoolQuotaTokens, setSchoolQuotaTokens] = useState(500000);
  const [initialAdminEmail, setInitialAdminEmail] = useState('');
  const [initialAdminName, setInitialAdminName] = useState('');

  // Assign Admin modal state
  const [assignAdminSchool, setAssignAdminSchool] = useState<PlatformSchoolSummary | null>(null);
  const [assignEmail, setAssignEmail] = useState('');
  const [assignName, setAssignName] = useState('');

  // Manage School Admins modal state (View / Revoke / Replace)
  const [manageAdminsSchool, setManageAdminsSchool] = useState<PlatformSchoolSummary | null>(null);
  const [replacingAdmin, setReplacingAdmin] = useState<SchoolAdminAssignment | null>(null);
  const [replaceEmail, setReplaceEmail] = useState('');
  const [replaceName, setReplaceName] = useState('');

  // Edit School Governance modal state
  const [editSchool, setEditSchool] = useState<PlatformSchoolSummary | null>(null);
  const [editPlan, setEditPlan] = useState<'pilot_v1' | 'standard' | 'enterprise'>('pilot_v1');
  const [editStudentLimit, setEditStudentLimit] = useState(50);
  const [editMaxDailyTokens, setEditMaxDailyTokens] = useState(500000);
  const [editMaxStudentQuestions, setEditMaxStudentQuestions] = useState(60);
  const [editMaxStudentImages, setEditMaxStudentImages] = useState(25);
  const [editSubStatus, setEditSubStatus] = useState('pilot_trial');
  const [editContractNotes, setEditContractNotes] = useState('');

  // Revealed One-Time Admin Credential Slip
  const [revealedSlip, setRevealedSlip] = useState<OneTimeSlipData | null>(null);

  // AI Control Center draft state
  const [aiDraft, setAiDraft] = useState<PlatformAiSettings | null>(null);
  const [changeReason, setChangeReason] = useState('');
  const [costWarningModal, setCostWarningModal] = useState<{
    message: string;
    pendingPatch: Record<string, unknown>;
  } | null>(null);

  const overviewQuery = useQuery<OwnerOverviewResponse>({
    queryKey: ['owner-overview'],
    queryFn: async () => (await ownerApi.overview()).data.data,
  });

  const aiConfigQuery = useQuery<{
    settings: PlatformAiSettings;
    providerKeyStatus: ProviderKeyStatus;
    versions: PlatformAiConfigVersion[];
  }>({
    queryKey: ['owner-ai-config'],
    queryFn: async () => (await ownerApi.getAiConfig()).data.data,
  });

  const healthQuery = useQuery<{
    version: string;
    timestamp: string;
    dbHealthy: boolean;
    demoMode: boolean;
    providerKeyStatus: ProviderKeyStatus;
    failedDocuments: number;
    needsOcrDocuments: number;
    failedImportJobs: number;
    failedBulkJobs: number;
    totalSchools: number;
    recentProviderErrors: ProviderErrorEvent[];
  }>({
    queryKey: ['owner-health'],
    queryFn: async () => (await ownerApi.health()).data.data,
    enabled: tab === 'health' || tab === 'ai-control' || tab === 'overview',
  });

  const auditQuery = useQuery<
    Array<{
      id: string;
      schoolId: string;
      actorId: string;
      actorRole: string;
      action: string;
      targetType: string;
      targetId?: string;
      metadata?: Record<string, unknown>;
      createdAt: string;
    }>
  >({
    queryKey: ['owner-audit'],
    queryFn: async () => (await ownerApi.auditLogs()).data.data,
    enabled: tab === 'audit',
  });

  useEffect(() => {
    if (aiConfigQuery.data?.settings && !aiDraft) {
      setAiDraft(aiConfigQuery.data.settings);
    }
  }, [aiConfigQuery.data, aiDraft]);

  function refreshAllOwnerQueries() {
    queryClient.invalidateQueries({ queryKey: ['owner-overview'] });
    queryClient.invalidateQueries({ queryKey: ['owner-ai-config'] });
    queryClient.invalidateQueries({ queryKey: ['owner-health'] });
    queryClient.invalidateQueries({ queryKey: ['owner-audit'] });
  }

  const createSchoolMutation = useMutation({
    mutationFn: () =>
      ownerApi.createSchool({
        name: schoolName.trim(),
        schoolCode: schoolCode.trim() || undefined,
        board: schoolBoard.trim() || 'GSEB',
        medium: schoolMedium,
        planTier: schoolPlan,
        licensedStudentLimit,
        maxDailyQuotaTokens: schoolQuotaTokens,
        initialAdminEmail: initialAdminEmail.trim() || undefined,
        initialAdminName: initialAdminName.trim() || undefined,
      }),
    onSuccess: async (res) => {
      const data = res.data.data as {
        school: PlatformSchoolSummary;
        initialAdminSlip?: { slipId: string; email: string };
      };
      setBanner({
        type: 'success',
        text: `School "${data.school.name}" registered with Class 11–12 subjects and chapters.`,
      });
      setShowCreateSchool(false);
      setSchoolName('');
      setSchoolCode('');
      setInitialAdminEmail('');
      setInitialAdminName('');
      refreshAllOwnerQueries();
      if (data.initialAdminSlip?.slipId) {
        try {
          const slipRes = await ownerApi.revealCredentialSlip(data.initialAdminSlip.slipId);
          setRevealedSlip(slipRes.data.data);
        } catch {
          // ignore reveal failure
        }
      }
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Failed to register school.';
      setBanner({ type: 'error', text: msg });
    },
  });

  const updateSchoolMutation = useMutation({
    mutationFn: ({ schoolId, payload }: { schoolId: string; payload: Record<string, unknown> }) =>
      ownerApi.updateSchool(schoolId, payload),
    onSuccess: () => {
      setBanner({ type: 'success', text: 'School governance settings updated.' });
      setEditSchool(null);
      refreshAllOwnerQueries();
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Failed to update school governance.';
      setBanner({ type: 'error', text: msg });
    },
  });

  const assignAdminMutation = useMutation({
    mutationFn: () =>
      ownerApi.assignSchoolAdmin(assignAdminSchool!.id, {
        email: assignEmail.trim(),
        fullName: assignName.trim(),
      }),
    onSuccess: async (res) => {
      const data = res.data.data as {
        admin: { email: string; fullName: string };
        slipId?: string;
      };
      setBanner({
        type: 'success',
        text: `Assigned School Admin ${data.admin.fullName} (${data.admin.email}).`,
      });
      setAssignAdminSchool(null);
      setAssignEmail('');
      setAssignName('');
      refreshAllOwnerQueries();
      queryClient.invalidateQueries({ queryKey: ['owner-school-admins'] });
      if (data.slipId) {
        try {
          const slipRes = await ownerApi.revealCredentialSlip(data.slipId);
          setRevealedSlip(slipRes.data.data);
        } catch {
          // ignore
        }
      }
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Failed to assign school admin.';
      setBanner({ type: 'error', text: msg });
    },
  });

  const schoolAdminsQuery = useQuery<SchoolAdminAssignment[]>({
    queryKey: ['owner-school-admins', manageAdminsSchool?.id],
    queryFn: async () => (await ownerApi.listSchoolAdmins(manageAdminsSchool!.id)).data.data,
    enabled: Boolean(manageAdminsSchool?.id),
  });

  const revokeAdminMutation = useMutation({
    mutationFn: ({ schoolId, userId }: { schoolId: string; userId: string }) =>
      ownerApi.revokeSchoolAdmin(schoolId, userId),
    onSuccess: () => {
      setBanner({ type: 'success', text: 'School administrator privileges revoked.' });
      refreshAllOwnerQueries();
      queryClient.invalidateQueries({ queryKey: ['owner-school-admins'] });
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Failed to revoke school administrator.';
      setBanner({ type: 'error', text: msg });
    },
  });

  const replaceAdminMutation = useMutation({
    mutationFn: () =>
      ownerApi.replaceSchoolAdmin(manageAdminsSchool!.id, {
        previousUserId: replacingAdmin!.userId,
        replacementEmail: replaceEmail.trim(),
        replacementFullName: replaceName.trim(),
      }),
    onSuccess: async (res) => {
      const data = res.data.data as {
        admin: { email: string; fullName: string };
        slipId?: string;
      };
      setBanner({
        type: 'success',
        text: `Replaced admin with ${data.admin.fullName} (${data.admin.email}). Previous account preserved safely.`,
      });
      setReplacingAdmin(null);
      setReplaceEmail('');
      setReplaceName('');
      refreshAllOwnerQueries();
      queryClient.invalidateQueries({ queryKey: ['owner-school-admins'] });
      if (data.slipId) {
        try {
          const slipRes = await ownerApi.revealCredentialSlip(data.slipId);
          setRevealedSlip(slipRes.data.data);
        } catch {
          // ignore
        }
      }
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Failed to replace school administrator.';
      setBanner({ type: 'error', text: msg });
    },
  });

  const saveAiConfigMutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) => ownerApi.updateAiConfig(payload),
    onSuccess: (res) => {
      const updated = res.data.data.settings as PlatformAiSettings;
      setAiDraft(updated);
      setChangeReason('');
      setCostWarningModal(null);
      setBanner({
        type: 'success',
        text: `AI Control Center updated (v${res.data.data.versionNumber}). Active model: ${updated.activeModel}.`,
      });
      refreshAllOwnerQueries();
    },
    onError: (err: unknown, variables) => {
      const resp = (err as {
        response?: { status?: number; data?: { error?: string; requiresCostConfirmation?: boolean } };
      })?.response;
      if (resp?.status === 409 && resp.data?.requiresCostConfirmation) {
        setCostWarningModal({
          message: resp.data.error || 'Confirm enabling higher-cost Gemini model.',
          pendingPatch: variables,
        });
        return;
      }
      setBanner({
        type: 'error',
        text: resp?.data?.error || 'Failed to update AI Control Center.',
      });
    },
  });

  const rollbackMutation = useMutation({
    mutationFn: (versionNumber: number) =>
      ownerApi.rollbackAiConfig(versionNumber, `Owner UI rollback to v${versionNumber}`),
    onSuccess: (res) => {
      const updated = res.data.data.settings as PlatformAiSettings;
      setAiDraft(updated);
      setBanner({
        type: 'success',
        text: `Rolled back AI configuration to snapshot (now v${res.data.data.versionNumber}).`,
      });
      refreshAllOwnerQueries();
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Failed to roll back configuration.';
      setBanner({ type: 'error', text: msg });
    },
  });

  function handleSaveAiDraft(e?: FormEvent) {
    if (e) e.preventDefault();
    if (!aiDraft) return;
    saveAiConfigMutation.mutate({
      activeModel: aiDraft.activeModel,
      fallbackEnabled: aiDraft.fallbackEnabled,
      fallbackModel: aiDraft.fallbackModel,
      easyModel: aiDraft.easyModel || 'gpt-6-luna',
      easyReasoningEffort: aiDraft.easyReasoningEffort || 'low',
      easyMaxOutputTokens: aiDraft.easyMaxOutputTokens ?? 1024,
      blockGeminiChatFallback: aiDraft.blockGeminiChatFallback ?? true,
      pilotGeminiDisabled: aiDraft.pilotGeminiDisabled ?? true,
      localOcrOnly: aiDraft.localOcrOnly ?? true,
      disableHardEscalation: aiDraft.disableHardEscalation ?? false,
      globalDailyUsdBudget: aiDraft.globalDailyUsdBudget ?? 5,
      temperature: aiDraft.temperature,
      maxOutputTokens: aiDraft.maxOutputTokens,
      maxInputLengthChars: aiDraft.maxInputLengthChars,
      connectTimeoutMs: aiDraft.connectTimeoutMs,
      firstTokenTimeoutMs: aiDraft.firstTokenTimeoutMs,
      streamIdleTimeoutMs: aiDraft.streamIdleTimeoutMs,
      httpTimeoutMs: aiDraft.httpTimeoutMs,
      maxRetries: aiDraft.maxRetries,
      defaultVisualMode: aiDraft.defaultVisualMode,
      groundingPolicy: aiDraft.groundingPolicy,
      globalSystemInstructions: aiDraft.globalSystemInstructions,
      aiKillSwitchEnabled: aiDraft.aiKillSwitchEnabled,
      globalDailySchoolTokenCeiling: aiDraft.globalDailySchoolTokenCeiling,
      globalDailyStudentTokenCeiling: aiDraft.globalDailyStudentTokenCeiling,
      globalDailyStudentQuestionCeiling: aiDraft.globalDailyStudentQuestionCeiling,
      globalDailyStudentImageCeiling: aiDraft.globalDailyStudentImageCeiling,
      featureFlags: aiDraft.featureFlags,
      changeReason: changeReason.trim() || undefined,
    });
  }

  function toggleEmergencyKillSwitch() {
    if (!aiDraft) return;
    const nextValue = !aiDraft.aiKillSwitchEnabled;
    setAiDraft({ ...aiDraft, aiKillSwitchEnabled: nextValue });
    saveAiConfigMutation.mutate({
      aiKillSwitchEnabled: nextValue,
      changeReason: nextValue
        ? 'EMERGENCY: Platform-wide AI kill switch activated by Founder'
        : 'Platform-wide AI kill switch lifted by Founder',
    });
  }

  async function handleLogout() {
    await logoutSession(queryClient);
    navigate('/login');
  }

  const overview = overviewQuery.data;
  const schools = overview?.schools || [];
  const versions = aiConfigQuery.data?.versions || [];
  const keyStatus = aiConfigQuery.data?.providerKeyStatus || overview?.providerKeyStatus;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Bar */}
      <header className="bg-slate-900 text-white border-b border-slate-800 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-teal-500 flex items-center justify-center shadow">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-base sm:text-lg tracking-tight">
                  DoubtSolver AI · Founder Control Plane
                </h1>
                <span className="px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide rounded-full bg-indigo-500/20 text-indigo-200 border border-indigo-400/30">
                  PLATFORM_OWNER
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Signed in as {user?.fullName} ({user?.email}) · Multi-School SaaS Governance
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {aiDraft?.aiKillSwitchEnabled && (
              <span className="px-2.5 py-1 rounded-full bg-red-600 text-white text-xs font-semibold flex items-center gap-1.5 animate-pulse">
                <ShieldAlert className="w-3.5 h-3.5" />
                AI KILL SWITCH ACTIVE
              </span>
            )}
            <button
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 border border-slate-700"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-wrap gap-1 border-t border-slate-800/80">
          {(
            [
              { id: 'overview', label: 'Overview', icon: Activity },
              { id: 'schools', label: 'Schools & Admins', icon: Building2 },
              { id: 'ai-control', label: 'AI Control Center', icon: Cpu },
              { id: 'health', label: 'Platform Health & Errors', icon: AlertTriangle },
              { id: 'history', label: 'Config Versions & Rollback', icon: History },
              { id: 'audit', label: 'Security & Audit', icon: Lock },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`px-3 py-2.5 text-xs font-medium flex items-center gap-1.5 border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-teal-400 text-teal-300 bg-slate-800/40'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {banner && (
          <div
            className={`p-3.5 rounded-xl border text-sm flex items-center justify-between gap-3 ${
              banner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
              )}
              <span>{banner.text}</span>
            </div>
            <button onClick={() => setBanner(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        )}

        {/* OVERVIEW TAB */}
        {tab === 'overview' && (
          <div className="space-y-6">
            {overviewQuery.isLoading ? (
              <div className="p-10 text-center text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin" /> Loading platform overview...
              </div>
            ) : overview ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <StatCard
                    title="Registered Schools"
                    value={String(overview.summary.totalSchools)}
                    sub={`${overview.summary.activeSchools} active · ${overview.summary.suspendedSchools} suspended`}
                  />
                  <StatCard
                    title="Registered Students"
                    value={String(overview.summary.totalRegisteredStudents)}
                    sub={`${overview.summary.totalActiveStudents} active · ${overview.summary.totalTeachers} teachers`}
                  />
                  <StatCard
                    title="AI Requests (Today / 7d)"
                    value={`${overview.summary.dailyAiRequests} / ${overview.summary.weeklyAiRequests}`}
                    sub={`${overview.summary.totalTokens.toLocaleString()} cumulative tokens`}
                  />
                  <StatCard
                    title="Est. LLM Operating Cost"
                    value={`$${overview.summary.estimatedOperatingApiCostUsd.toFixed(4)}`}
                    sub="Token API estimate only (billing disabled)"
                  />
                </div>

                {/* Active AI Model & Key Readiness */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="font-semibold text-sm flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-indigo-600" />
                        Active Platform AI Runtime
                      </h2>
                      <button
                        onClick={() => setTab('ai-control')}
                        className="text-xs text-indigo-600 font-medium hover:underline"
                      >
                        Open AI Control Center &rarr;
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <div className="text-slate-500">Primary Model</div>
                        <div className="font-semibold text-slate-900 mt-0.5">
                          {overview.aiSettings.activeModel}
                        </div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <div className="text-slate-500">Fallback Model</div>
                        <div className="font-semibold text-slate-900 mt-0.5">
                          {overview.aiSettings.fallbackEnabled
                            ? overview.aiSettings.fallbackModel || 'None'
                            : 'Disabled'}
                        </div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <div className="text-slate-500">Grounding Policy</div>
                        <div className="font-semibold text-slate-900 mt-0.5">
                          {overview.aiSettings.groundingPolicy}
                        </div>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <div className="text-slate-500">Global Kill Switch</div>
                        <div
                          className={`font-semibold mt-0.5 ${
                            overview.aiSettings.aiKillSwitchEnabled
                              ? 'text-red-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {overview.aiSettings.aiKillSwitchEnabled ? 'PAUSED (Active)' : 'Normal'}
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500">{overview.summary.costNote}</p>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                    <h2 className="font-semibold text-sm flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-teal-600" />
                      Server Environment Key Status (Secrets Never Exposed)
                    </h2>
                    <div className="space-y-2 text-xs">
                      <KeyStatusRow
                        label="GEMINI_API_KEY (Primary)"
                        configured={Boolean(keyStatus?.geminiConfigured)}
                      />
                      <KeyStatusRow
                        label="OPENAI_API_KEY (Optional Secondary)"
                        configured={Boolean(keyStatus?.openaiConfigured)}
                      />
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center justify-between">
                        <span className="text-slate-600">Key Management Policy</span>
                        <span className="font-semibold font-mono text-[11px]">
                          {keyStatus?.keyManagementMode || 'server_env_only'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        )}

        {/* SCHOOLS & ADMINS TAB */}
        {tab === 'schools' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold">Registered Schools & SaaS Governance</h2>
                <p className="text-xs text-slate-500">
                  Register schools, manage pilot/subscription capacity placeholders, suspend access, pause AI, and assign school administrators.
                </p>
              </div>
              <button
                onClick={() => setShowCreateSchool((s) => !s)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                Register School
              </button>
            </div>

            {showCreateSchool && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createSchoolMutation.mutate();
                }}
                className="bg-white border border-indigo-200 rounded-2xl p-5 space-y-4"
              >
                <h3 className="font-semibold text-sm">Register New Tenant School</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">School Name *</span>
                    <input
                      required
                      value={schoolName}
                      onChange={(e) => setSchoolName(e.target.value)}
                      placeholder="e.g., Gyanmanjari Vidyapith"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">School Code</span>
                    <input
                      value={schoolCode}
                      onChange={(e) => setSchoolCode(e.target.value)}
                      placeholder="GMV-BVN"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Board</span>
                    <input
                      value={schoolBoard}
                      onChange={(e) => setSchoolBoard(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Medium</span>
                    <select
                      value={schoolMedium}
                      onChange={(e) =>
                        setSchoolMedium(e.target.value as 'English' | 'Gujarati' | 'Hindi')
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    >
                      <option value="English">English</option>
                      <option value="Gujarati">Gujarati</option>
                      <option value="Hindi">Hindi</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Plan Tier</span>
                    <select
                      value={schoolPlan}
                      onChange={(e) =>
                        setSchoolPlan(e.target.value as 'pilot_v1' | 'standard' | 'enterprise')
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    >
                      <option value="pilot_v1">Pilot V1 (Free Pilot)</option>
                      <option value="standard">Standard School Plan (Future)</option>
                      <option value="enterprise">Enterprise Multi-Campus (Future)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Licensed Student Limit</span>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={licensedStudentLimit}
                      onChange={(e) => setLicensedStudentLimit(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Daily Token Ceiling</span>
                    <input
                      type="number"
                      min={1000}
                      max={50000000}
                      value={schoolQuotaTokens}
                      onChange={(e) => setSchoolQuotaTokens(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Initial School Admin Email</span>
                    <input
                      type="email"
                      value={initialAdminEmail}
                      onChange={(e) => setInitialAdminEmail(e.target.value)}
                      placeholder="principal@school.edu"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Initial Admin Name</span>
                    <input
                      value={initialAdminName}
                      onChange={(e) => setInitialAdminName(e.target.value)}
                      placeholder="Principal Name"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateSchool(false)}
                    className="px-3.5 py-2 text-xs border border-slate-200 rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={createSchoolMutation.isPending}
                    className="px-4 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-60"
                  >
                    {createSchoolMutation.isPending ? 'Creating...' : 'Create School'}
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-3">
              {schools.map((s) => (
                <div
                  key={s.id}
                  className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-bold text-sm text-slate-900">{s.name}</h3>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                        {s.board} · {s.medium}
                      </span>
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full font-semibold uppercase ${
                          s.status === 'active'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-red-50 text-red-700 border border-red-200'
                        }`}
                      >
                        {s.status}
                      </span>
                      {s.aiPaused && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                          AI PAUSED
                        </span>
                      )}
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-medium">
                        Plan: {s.planTier} · {s.academicYear}
                      </span>
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                          s.approvedDocumentCount > 0 && s.adminCount > 0
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {s.adminCount === 0
                          ? 'Setup: Needs Admin'
                          : s.approvedDocumentCount === 0
                            ? 'Setup: Needs Docs'
                            : 'Setup Ready'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      Students: <strong>{s.activeStudentCount}</strong>/{s.licensedStudentLimit} licensed ({s.studentCount} total) · Teachers:{' '}
                      <strong>{s.teacherCount}</strong> · Admins: <strong>{s.adminCount}</strong> · Approved Docs:{' '}
                      <strong>{s.approvedDocumentCount}</strong>
                    </p>
                    <p className="text-xs text-slate-500">
                      Quota Ceiling: <strong>{s.maxDailyQuotaTokens.toLocaleString()}</strong> tokens/day (School config:{' '}
                      {s.dailyQuotaTokens.toLocaleString()}) · Today: {s.dailyTokensUsed.toLocaleString()} tokens ({s.todayQuestionsCount} req)
                    </p>
                    <div className="pt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-semibold text-slate-600">Assigned Admins:</span>
                      {!s.admins || s.admins.length === 0 ? (
                        <span className="text-amber-700 bg-amber-50 px-2 py-0.5 rounded">
                          No School Admin assigned yet
                        </span>
                      ) : (
                        s.admins.map((adm) => (
                          <span
                            key={adm.userId}
                            className={`px-2 py-0.5 rounded border ${
                              adm.isActive
                                ? 'bg-slate-50 border-slate-200 text-slate-800'
                                : 'bg-red-50 border-red-200 text-red-700'
                            }`}
                          >
                            <strong>{adm.fullName}</strong> ({adm.email || adm.loginIdentifier || adm.userId.slice(0, 8)}) · {adm.isActive ? 'Active' : 'Disabled'}
                          </span>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => {
                        setManageAdminsSchool(s);
                        setReplacingAdmin(null);
                      }}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-indigo-200 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 flex items-center gap-1"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      Manage Admins ({s.adminCount})
                    </button>

                    <button
                      onClick={() => {
                        setEditSchool(s);
                        setEditPlan(s.planTier);
                        setEditStudentLimit(s.licensedStudentLimit);
                        setEditMaxDailyTokens(s.maxDailyQuotaTokens);
                        setEditMaxStudentQuestions(s.maxStudentDailyQuestions);
                        setEditMaxStudentImages(s.maxStudentDailyImages);
                        setEditSubStatus(String(s.subscriptionMeta?.subscriptionStatus || 'pilot_trial'));
                        setEditContractNotes(String(s.subscriptionMeta?.contractNotes || ''));
                      }}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center gap-1"
                    >
                      <Sliders className="w-3.5 h-3.5" />
                      Limits & Plan
                    </button>

                    <button
                      onClick={() => setAssignAdminSchool(s)}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Assign Admin
                    </button>

                    <button
                      onClick={() =>
                        updateSchoolMutation.mutate({
                          schoolId: s.id,
                          payload: { aiPaused: !s.aiPaused },
                        })
                      }
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border flex items-center gap-1 ${
                        s.aiPaused
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          : 'border-amber-200 bg-amber-50 text-amber-800'
                      }`}
                    >
                      {s.aiPaused ? (
                        <>
                          <PlayCircle className="w-3.5 h-3.5" /> Resume AI
                        </>
                      ) : (
                        <>
                          <PauseCircle className="w-3.5 h-3.5" /> Pause AI
                        </>
                      )}
                    </button>

                    <button
                      onClick={() =>
                        updateSchoolMutation.mutate({
                          schoolId: s.id,
                          payload: {
                            status: s.status === 'suspended' ? 'active' : 'suspended',
                            suspendedReason:
                              s.status === 'suspended'
                                ? undefined
                                : 'Suspended by Platform Owner governance',
                          },
                        })
                      }
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border ${
                        s.status === 'suspended'
                          ? 'border-emerald-300 bg-emerald-600 text-white'
                          : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                      }`}
                    >
                      {s.status === 'suspended' ? 'Reactivate School' : 'Suspend School'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* AI CONTROL CENTER TAB */}
        {tab === 'ai-control' && aiDraft && (
          <form onSubmit={handleSaveAiDraft} className="space-y-6">
            {/* Emergency Kill Switch Banner */}
            <div
              className={`p-5 rounded-2xl border flex flex-wrap items-center justify-between gap-4 ${
                aiDraft.aiKillSwitchEnabled
                  ? 'bg-red-50 border-red-300'
                  : 'bg-white border-slate-200'
              }`}
            >
              <div>
                <h2 className="text-sm font-bold flex items-center gap-2 text-slate-900">
                  <ShieldAlert
                    className={`w-4 h-4 ${
                      aiDraft.aiKillSwitchEnabled ? 'text-red-600' : 'text-amber-600'
                    }`}
                  />
                  Emergency Global AI Kill Switch
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Immediately pauses all student/teacher AI doubt solving across every school on the platform while keeping dashboards and reviewed reports online.
                </p>
              </div>
              <button
                type="button"
                onClick={toggleEmergencyKillSwitch}
                disabled={saveAiConfigMutation.isPending}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
                  aiDraft.aiKillSwitchEnabled
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-red-600 hover:bg-red-700 text-white'
                }`}
              >
                {aiDraft.aiKillSwitchEnabled ? 'Restore Platform AI' : 'Activate AI Kill Switch'}
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Section 1 & 2: Models & Fallback */}
              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                <h3 className="font-semibold text-sm">1. Providers, Routing &amp; Fallback</h3>
                <div className="space-y-3 text-xs">
                  {keyStatus && (
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-800">
                          Backend Provider Readiness (Keys Never Exposed)
                        </span>
                        <span className="text-[10px] text-slate-500">
                          Configured ≠ live API test
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded border border-slate-200">
                          <span>OpenAI</span>
                          <span
                            className={`font-semibold ${
                              keyStatus.openaiConfigured ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {keyStatus.openaiConfigured ? 'Configured' : 'Not configured'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded border border-slate-200">
                          <span>Claude / Custom</span>
                          <span
                            className={`font-semibold ${
                              keyStatus.claudeOrCustomConfigured ?? keyStatus.customEndpointConfigured
                                ? 'text-emerald-700'
                                : 'text-slate-500'
                            }`}
                          >
                            {keyStatus.claudeOrCustomConfigured ?? keyStatus.customEndpointConfigured
                              ? 'Configured'
                              : 'Not configured'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded border border-slate-200">
                          <span>Embeddings ({keyStatus.embeddingProvider || 'local'})</span>
                          <span
                            className={`font-semibold ${
                              keyStatus.embeddingAvailable ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {keyStatus.embeddingAvailable ? 'Available' : 'Unavailable'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded border border-slate-200">
                          <span>Local OCR (PaddleOCR)</span>
                          <span
                            className={`font-semibold ${
                              keyStatus.localOcrAvailable ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {keyStatus.localOcrAvailable ? 'Available' : 'Unavailable'}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="p-3 bg-indigo-50/70 border border-indigo-200 rounded-xl space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-indigo-950">
                        Easy Question Model (OpenAI Default)
                      </span>
                      <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-semibold">
                        Replaces Gemini for EASY tier
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <label className="block space-y-1 sm:col-span-2">
                        <span className="font-medium text-slate-700">Easy Model</span>
                        <select
                          aria-label="Easy Tier OpenAI Model"
                          value={aiDraft.easyModel || 'gpt-6-luna'}
                          onChange={(e) =>
                            setAiDraft({
                              ...aiDraft,
                              easyModel: e.target.value as ApprovedEasyModel,
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg"
                        >
                          {APPROVED_EASY_MODELS.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label} (${m.inputUsdPer1M}/${m.outputUsdPer1M} per 1M)
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span className="font-medium text-slate-700">Reasoning Effort</span>
                        <select
                          aria-label="Easy Reasoning Effort"
                          value={aiDraft.easyReasoningEffort || 'low'}
                          onChange={(e) =>
                            setAiDraft({
                              ...aiDraft,
                              easyReasoningEffort: e.target.value as EasyReasoningEffort,
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg"
                        >
                          <option value="low">low (recommended)</option>
                          <option value="none">none (fastest)</option>
                          <option value="medium">medium</option>
                        </select>
                      </label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                      <label className="block space-y-1">
                        <span className="font-medium text-slate-700">Easy Max Output Tokens</span>
                        <input
                          type="number"
                          aria-label="Easy Max Output Tokens"
                          min={256}
                          max={4096}
                          value={aiDraft.easyMaxOutputTokens ?? 1024}
                          onChange={(e) =>
                            setAiDraft({
                              ...aiDraft,
                              easyMaxOutputTokens: Number(e.target.value),
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg"
                        />
                      </label>
                      <label className="flex items-center gap-2 pt-4">
                        <input
                          type="checkbox"
                          checked={aiDraft.blockGeminiChatFallback ?? true}
                          onChange={(e) =>
                            setAiDraft({
                              ...aiDraft,
                              blockGeminiChatFallback: e.target.checked,
                            })
                          }
                        />
                        <span className="font-medium text-slate-700">
                          Block silent Gemini fallback on chat
                        </span>
                      </label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={aiDraft.pilotGeminiDisabled ?? true}
                          onChange={(e) =>
                            setAiDraft({
                              ...aiDraft,
                              pilotGeminiDisabled: e.target.checked,
                            })
                          }
                        />
                        <span className="font-medium text-slate-700">
                          Disable Gemini across pilot (answers, OCR, embeddings)
                        </span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={aiDraft.localOcrOnly ?? true}
                          onChange={(e) =>
                            setAiDraft({
                              ...aiDraft,
                              localOcrOnly: e.target.checked,
                            })
                          }
                        />
                        <span className="font-medium text-slate-700">
                          Local PaddleOCR only for student photos
                        </span>
                      </label>
                    </div>
                    <label className="flex items-center gap-2 pt-1">
                      <input
                        type="checkbox"
                        checked={Boolean(aiDraft.disableHardEscalation)}
                        onChange={(e) =>
                          setAiDraft({
                            ...aiDraft,
                            disableHardEscalation: e.target.checked,
                          })
                        }
                      />
                      <span className="font-medium text-slate-700">
                        Disable expensive Hard-tier model &amp; escalation (stay on Medium/Easy budget)
                      </span>
                    </label>
                    <p className="text-[11px] text-slate-600">
                      Medium &amp; Hard tiers preserve existing GPT/Claude routing when enabled; failed/low-confidence Easy answers escalate upward without calling Gemini.
                    </p>
                  </div>

                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">Legacy Gemini Integration Status</span>
                    <input
                      disabled
                      value={
                        (aiDraft.pilotGeminiDisabled ?? true)
                          ? 'Google Gemini (Disabled by Pilot Policy)'
                          : 'Google Gemini (Approved Server Integration)'
                      }
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-600"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">
                      {(aiDraft.pilotGeminiDisabled ?? true)
                        ? 'Legacy Gemini Model (Inactive while Gemini-Free Pilot is enabled)'
                        : 'Optional Gemini Fallback Model'}
                    </span>
                    <select
                      disabled={aiDraft.pilotGeminiDisabled ?? true}
                      value={aiDraft.activeModel}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, activeModel: e.target.value as ApprovedGeminiModel })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500"
                    >
                      {APPROVED_GEMINI_MODELS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label} [{m.costTier.toUpperCase()} COST]
                        </option>
                      ))}
                    </select>
                  </label>

                  {(() => {
                    const selectedSpec = APPROVED_GEMINI_MODELS.find(
                      (m) => m.id === aiDraft.activeModel
                    );
                    return selectedSpec?.costWarning ? (
                      <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-[11px]">
                        Cost Notice: {selectedSpec.costWarning}
                      </div>
                    ) : null;
                  })()}

                  <label className="flex items-center gap-2 pt-1">
                    <input
                      type="checkbox"
                      checked={aiDraft.fallbackEnabled}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, fallbackEnabled: e.target.checked })
                      }
                    />
                    <span className="font-medium text-slate-700">
                      Enable Automatic Fallback Model on Provider Timeout / 5xx
                    </span>
                  </label>

                  {aiDraft.fallbackEnabled && (
                    <label className="block space-y-1">
                      <span className="font-medium text-slate-700">Approved Fallback Model</span>
                      <select
                        value={aiDraft.fallbackModel || ''}
                        onChange={(e) =>
                          setAiDraft({
                            ...aiDraft,
                            fallbackModel: (e.target.value || null) as ApprovedGeminiModel | null,
                          })
                        }
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      >
                        {APPROVED_GEMINI_MODELS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>

              {/* Section 3 & 7: Model Parameters, Timeouts & Retries */}
              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                <h3 className="font-semibold text-sm">2. Generation Parameters, Limits & Timeouts</h3>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Temperature (0.0 – 1.5)</span>
                    <input
                      type="number"
                      step="0.05"
                      min={0}
                      max={1.5}
                      value={aiDraft.temperature}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, temperature: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Max Output Tokens</span>
                    <input
                      type="number"
                      min={256}
                      max={8192}
                      value={aiDraft.maxOutputTokens}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, maxOutputTokens: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Max Input Chars</span>
                    <input
                      type="number"
                      min={100}
                      max={10000}
                      value={aiDraft.maxInputLengthChars}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, maxInputLengthChars: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Max Provider Retries (0–4)</span>
                    <input
                      type="number"
                      min={0}
                      max={4}
                      value={aiDraft.maxRetries}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, maxRetries: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">First-Token Timeout (ms)</span>
                    <input
                      type="number"
                      min={2000}
                      max={60000}
                      value={aiDraft.firstTokenTimeoutMs}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, firstTokenTimeoutMs: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">HTTP Timeout (ms)</span>
                    <input
                      type="number"
                      min={5000}
                      max={120000}
                      value={aiDraft.httpTimeoutMs}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, httpTimeoutMs: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                </div>
              </div>

              {/* Section 4 & 5 & 6: Global Instructions, Grounding Policy & Visual Mode */}
              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                <h3 className="font-semibold text-sm">
                  3. Global Teaching Instructions, RAG Policy & Visual Mode
                </h3>
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="font-medium text-slate-700">Platform Grounding Policy</span>
                      <select
                        value={aiDraft.groundingPolicy}
                        onChange={(e) =>
                          setAiDraft({
                            ...aiDraft,
                            groundingPolicy: e.target.value as GroundingPolicyMode,
                          })
                        }
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      >
                        <option value="school_configurable">School Configurable</option>
                        <option value="always_strict">Always Strictly Grounded (Locked)</option>
                        <option value="disabled_strict">Disable Strict Refusal (Locked)</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium text-slate-700">Visual & Figure Mode</span>
                      <select
                        value={aiDraft.defaultVisualMode}
                        onChange={(e) =>
                          setAiDraft({
                            ...aiDraft,
                            defaultVisualMode: e.target.value as VisualExplanationPolicy,
                          })
                        }
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      >
                        <option value="source_first">Source Figures First (Recommended)</option>
                        <option value="source_only">Approved Textbook Figures Only</option>
                        <option value="conceptual_fallback_allowed">
                          Allow Conceptual Diagram Fallback
                        </option>
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">
                      Global System Instructions (Prompt Version v{aiDraft.promptTemplateVersion})
                    </span>
                    <textarea
                      rows={4}
                      value={aiDraft.globalSystemInstructions}
                      onChange={(e) =>
                        setAiDraft({ ...aiDraft, globalSystemInstructions: e.target.value })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-[11px]"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {(
                      [
                        ['figureRagEnabled', 'Figure RAG Retrieval'],
                        ['imageQuestionsEnabled', 'Student Image Questions'],
                        ['visualExplanationsEnabled', 'Visual Explanations'],
                        ['bulkImportEnabled', 'School Bulk Import'],
                      ] as const
                    ).map(([flagKey, label]) => (
                      <label key={flagKey} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={Boolean(aiDraft.featureFlags[flagKey])}
                          onChange={(e) =>
                            setAiDraft({
                              ...aiDraft,
                              featureFlags: {
                                ...aiDraft.featureFlags,
                                [flagKey]: e.target.checked,
                              },
                            })
                          }
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* Section 9: Owner Ceilings */}
              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                <h3 className="font-semibold text-sm">
                  4. Platform-Wide Quota & Rate Ceilings (Anti-Runaway Guardrails)
                </h3>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Max School Daily Tokens</span>
                    <input
                      type="number"
                      min={1000}
                      max={100000000}
                      value={aiDraft.globalDailySchoolTokenCeiling}
                      onChange={(e) =>
                        setAiDraft({
                          ...aiDraft,
                          globalDailySchoolTokenCeiling: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Max Student Daily Tokens</span>
                    <input
                      type="number"
                      min={500}
                      max={1000000}
                      value={aiDraft.globalDailyStudentTokenCeiling}
                      onChange={(e) =>
                        setAiDraft({
                          ...aiDraft,
                          globalDailyStudentTokenCeiling: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Max Student Questions / Day</span>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={aiDraft.globalDailyStudentQuestionCeiling}
                      onChange={(e) =>
                        setAiDraft({
                          ...aiDraft,
                          globalDailyStudentQuestionCeiling: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Max Student Image Doubts / Day</span>
                    <input
                      type="number"
                      min={0}
                      max={200}
                      value={aiDraft.globalDailyStudentImageCeiling}
                      onChange={(e) =>
                        setAiDraft({
                          ...aiDraft,
                          globalDailyStudentImageCeiling: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                  <label className="space-y-1 col-span-2">
                    <span className="font-medium text-slate-700">
                      Platform Daily USD Spend Guardrail ($0 = token caps only)
                    </span>
                    <input
                      type="number"
                      step="0.25"
                      min={0}
                      max={500}
                      value={aiDraft.globalDailyUsdBudget ?? 5}
                      onChange={(e) =>
                        setAiDraft({
                          ...aiDraft,
                          globalDailyUsdBudget: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </label>
                </div>
                <p className="text-[11px] text-slate-500">
                  Note: Application quotas and USD estimates are atomic in-process guardrails; always configure hard monthly spending caps directly in your OpenAI / Anthropic billing console as well.
                </p>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-slate-700">Change Note (recorded in config history)</span>
                  <input
                    value={changeReason}
                    onChange={(e) => setChangeReason(e.target.value)}
                    placeholder="e.g., Switched to Flash-Lite fallback & tightened timeouts"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </label>

                <div className="flex justify-end pt-2">
                  <button
                    type="submit"
                    disabled={saveAiConfigMutation.isPending}
                    className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-2"
                  >
                    {saveAiConfigMutation.isPending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    Save AI Control Center Settings
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}

        {/* HEALTH & ERRORS TAB */}
        {tab === 'health' && (
          <div className="space-y-5">
            {healthQuery.isLoading ? (
              <div className="p-8 text-center text-xs text-slate-500">Checking platform health...</div>
            ) : healthQuery.data ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <StatCard
                    title="Database Status"
                    value={healthQuery.data.dbHealthy ? 'Healthy' : 'Degraded'}
                    sub={healthQuery.data.demoMode ? 'Demo In-Memory' : 'Live Supabase'}
                  />
                  <StatCard
                    title="Failed / Needs OCR Docs"
                    value={`${healthQuery.data.failedDocuments} / ${healthQuery.data.needsOcrDocuments}`}
                    sub="Across all registered schools"
                  />
                  <StatCard
                    title="Failed Import / Bulk Jobs"
                    value={`${healthQuery.data.failedImportJobs} / ${healthQuery.data.failedBulkJobs}`}
                    sub="Background provisioning queues"
                  />
                  <StatCard
                    title="Provider Errors Logged"
                    value={String(healthQuery.data.recentProviderErrors.length)}
                    sub="Sanitized Gemini & RAG errors"
                  />
                </div>

                <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                  <h3 className="font-semibold text-sm">Recent Sanitized AI Provider Error Log</h3>
                  {healthQuery.data.recentProviderErrors.length === 0 ? (
                    <p className="text-xs text-slate-500">No provider errors recorded.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 text-slate-600">
                          <tr>
                            <th className="p-2.5">Timestamp</th>
                            <th className="p-2.5">Model</th>
                            <th className="p-2.5">Category</th>
                            <th className="p-2.5">Status</th>
                            <th className="p-2.5">Summary</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {healthQuery.data.recentProviderErrors.map((e) => (
                            <tr key={e.id}>
                              <td className="p-2.5 whitespace-nowrap text-slate-500">
                                {new Date(e.createdAt).toLocaleString()}
                              </td>
                              <td className="p-2.5 font-mono">{e.model}</td>
                              <td className="p-2.5">{e.errorCategory}</td>
                              <td className="p-2.5">{e.statusCode || '-'}</td>
                              <td className="p-2.5 text-slate-700">{e.summary}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        )}

        {/* CONFIG HISTORY & ROLLBACK TAB */}
        {tab === 'history' && (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-bold text-sm">AI Configuration Version History & Rollback</h2>
                <p className="text-xs text-slate-500">
                  Every AI Control Center update records an immutable snapshot for instant 1-click rollback.
                </p>
              </div>
            </div>
            {versions.length === 0 ? (
              <p className="text-xs text-slate-500">
                No configuration changes recorded yet. Updates saved in AI Control Center appear here.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="p-2.5">Version</th>
                      <th className="p-2.5">Changed At</th>
                      <th className="p-2.5">Model / Fallback</th>
                      <th className="p-2.5">Kill Switch</th>
                      <th className="p-2.5">Reason</th>
                      <th className="p-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {versions.map((v) => (
                      <tr key={v.id}>
                        <td className="p-2.5 font-bold">v{v.versionNumber}</td>
                        <td className="p-2.5 text-slate-500 whitespace-nowrap">
                          {new Date(v.createdAt).toLocaleString()}
                        </td>
                        <td className="p-2.5 font-mono">
                          {v.configSnapshot.activeModel}
                          {v.configSnapshot.fallbackEnabled && v.configSnapshot.fallbackModel
                            ? ` -> ${v.configSnapshot.fallbackModel}`
                            : ''}
                        </td>
                        <td className="p-2.5">
                          {v.configSnapshot.aiKillSwitchEnabled ? (
                            <span className="text-red-600 font-semibold">PAUSED</span>
                          ) : (
                            <span className="text-emerald-700">Active</span>
                          )}
                        </td>
                        <td className="p-2.5 text-slate-700">{v.changeReason || '-'}</td>
                        <td className="p-2.5 text-right">
                          <button
                            onClick={() => rollbackMutation.mutate(v.versionNumber)}
                            disabled={rollbackMutation.isPending}
                            className="px-2.5 py-1 rounded-lg border border-indigo-200 text-indigo-700 hover:bg-indigo-50 inline-flex items-center gap-1 font-medium"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Rollback
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* AUDIT & SECURITY TAB */}
        {tab === 'audit' && (
          <div className="space-y-4">
            <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 text-xs text-indigo-900 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <Lock className="w-4 h-4" />
                Platform Owner Security & Privacy Guardrails
              </div>
              <p>
                • School admins cannot escalate themselves to Platform Owner or alter platform ceilings.
                • Private student chat logs remain restricted unless flagged/reported through school review workflows.
                • Enable Supabase AAL2 MFA enforcement via server setting{' '}
                <code>PLATFORM_OWNER_MFA_REQUIRED=true</code> before commercial rollout.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <h3 className="font-semibold text-sm">Platform Security & Governance Audit Trail</h3>
              {auditQuery.isLoading ? (
                <p className="text-xs text-slate-500">Loading audit events...</p>
              ) : (auditQuery.data || []).length === 0 ? (
                <p className="text-xs text-slate-500">No audit records yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="p-2.5">Time</th>
                        <th className="p-2.5">Actor Role</th>
                        <th className="p-2.5">Action</th>
                        <th className="p-2.5">Target</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(auditQuery.data || []).map((log) => (
                        <tr key={log.id}>
                          <td className="p-2.5 whitespace-nowrap text-slate-500">
                            {new Date(log.createdAt).toLocaleString()}
                          </td>
                          <td className="p-2.5 font-semibold">{log.actorRole}</td>
                          <td className="p-2.5 font-mono">{log.action}</td>
                          <td className="p-2.5 text-slate-600">
                            {log.targetType} {log.targetId ? `(${log.targetId.slice(0, 8)})` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Manage School Administrators Modal */}
      {manageAdminsSchool && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-bold text-base text-slate-900">
                  School Administrators · {manageAdminsSchool.name}
                </h3>
                <p className="text-xs text-slate-500">
                  View who currently manages this school, assign or replace admins, or revoke admin privileges safely (account is demoted, never deleted; last active admin is protected).
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setManageAdminsSchool(null);
                  setReplacingAdmin(null);
                }}
                className="text-xs px-2.5 py-1 border border-slate-200 rounded-lg"
              >
                Close
              </button>
            </div>

            {schoolAdminsQuery.isLoading ? (
              <div className="py-6 text-center text-xs text-slate-500">
                Loading assigned administrators...
              </div>
            ) : !schoolAdminsQuery.data || schoolAdminsQuery.data.length === 0 ? (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                No administrator is currently assigned to this school. Use Assign Admin below to provision one.
              </div>
            ) : (
              <div className="space-y-2">
                {schoolAdminsQuery.data.map((adm) => {
                  const activeCount = (schoolAdminsQuery.data || []).filter((a) => a.isActive).length;
                  const isLastActive = adm.isActive && activeCount <= 1;
                  return (
                    <div
                      key={adm.userId}
                      className="p-3.5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">{adm.fullName}</span>
                          <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-medium text-[11px]">
                            {adm.role}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-semibold text-[11px] ${
                              adm.isActive
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-red-50 text-red-700'
                            }`}
                          >
                            {adm.isActive ? 'Active' : 'Disabled'}
                          </span>
                        </div>
                        <p className="text-slate-500">
                          {adm.email || adm.loginIdentifier || adm.userId} · Assigned:{' '}
                          {new Date(adm.assignedAt).toLocaleDateString()}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setReplacingAdmin(adm);
                            setReplaceEmail('');
                            setReplaceName('');
                          }}
                          className="px-2.5 py-1 rounded-lg border border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-medium"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          disabled={isLastActive || revokeAdminMutation.isPending}
                          title={
                            isLastActive
                              ? 'Last active school administrator cannot be revoked. Assign or Replace first.'
                              : 'Revoke school admin privileges'
                          }
                          onClick={() => {
                            if (
                              window.confirm(
                                `Revoke school admin privileges for "${adm.fullName}" (${adm.email || adm.userId})? Their account will not be deleted.`
                              )
                            ) {
                              revokeAdminMutation.mutate({
                                schoolId: manageAdminsSchool.id,
                                userId: adm.userId,
                              });
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg border border-red-200 text-red-700 bg-red-50 hover:bg-red-100 font-medium disabled:opacity-40"
                        >
                          {isLastActive ? 'Last Admin Protected' : 'Revoke'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {replacingAdmin && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  replaceAdminMutation.mutate();
                }}
                className="p-4 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-3 text-xs"
              >
                <div className="font-semibold text-indigo-900">
                  Replace School Admin ({replacingAdmin.fullName})
                </div>
                <p className="text-indigo-800/80">
                  Assigns the new administrator first, then safely revokes admin role from {replacingAdmin.fullName} without deleting their account.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    required
                    placeholder="Replacement Admin Full Name *"
                    value={replaceName}
                    onChange={(e) => setReplaceName(e.target.value)}
                    className="px-3 py-2 border border-indigo-200 rounded-lg bg-white"
                  />
                  <input
                    required
                    type="email"
                    placeholder="Replacement Admin Email *"
                    value={replaceEmail}
                    onChange={(e) => setReplaceEmail(e.target.value)}
                    className="px-3 py-2 border border-indigo-200 rounded-lg bg-white"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setReplacingAdmin(null)}
                    className="px-3 py-1.5 border border-slate-200 rounded-lg bg-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={replaceAdminMutation.isPending}
                    className="px-3.5 py-1.5 bg-indigo-600 text-white rounded-lg font-semibold"
                  >
                    {replaceAdminMutation.isPending ? 'Replacing...' : 'Confirm Replace Admin'}
                  </button>
                </div>
              </form>
            )}

            <div className="flex justify-between items-center pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setAssignAdminSchool(manageAdminsSchool);
                }}
                className="px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold flex items-center gap-1.5"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Assign New Admin
              </button>
              <button
                type="button"
                onClick={() => {
                  setManageAdminsSchool(null);
                  setReplacingAdmin(null);
                }}
                className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assign School Admin Modal */}
      {assignAdminSchool && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              assignAdminMutation.mutate();
            }}
            className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <h3 className="font-bold text-base">
              Assign School Admin · {assignAdminSchool.name}
            </h3>
            <p className="text-xs text-slate-600">
              Creates or promotes a school administrator scoped strictly to this school. New accounts receive a one-time temporary password slip.
            </p>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">Full Name *</span>
              <input
                required
                value={assignName}
                onChange={(e) => setAssignName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">School Admin Email *</span>
              <input
                required
                type="email"
                value={assignEmail}
                onChange={(e) => setAssignEmail(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAssignAdminSchool(null)}
                className="px-3.5 py-2 text-xs border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={assignAdminMutation.isPending}
                className="px-4 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-lg"
              >
                {assignAdminMutation.isPending ? 'Assigning...' : 'Assign Admin'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit School Limits & Subscription Metadata Modal */}
      {editSchool && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateSchoolMutation.mutate({
                schoolId: editSchool.id,
                payload: {
                  planTier: editPlan,
                  licensedStudentLimit: editStudentLimit,
                  maxDailyQuotaTokens: editMaxDailyTokens,
                  maxStudentDailyQuestions: editMaxStudentQuestions,
                  maxStudentDailyImages: editMaxStudentImages,
                  subscriptionMeta: {
                    subscriptionStatus: editSubStatus,
                    contractNotes: editContractNotes.trim() || undefined,
                  },
                },
              });
            }}
            className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl"
          >
            <h3 className="font-bold text-base">
              School Quotas, Plan & Capacity · {editSchool.name}
            </h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Plan Tier</span>
                <select
                  value={editPlan}
                  onChange={(e) =>
                    setEditPlan(e.target.value as 'pilot_v1' | 'standard' | 'enterprise')
                  }
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                >
                  <option value="pilot_v1">pilot_v1</option>
                  <option value="standard">standard</option>
                  <option value="enterprise">enterprise</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Licensed Student Limit</span>
                <input
                  type="number"
                  min={1}
                  max={20000}
                  value={editStudentLimit}
                  onChange={(e) => setEditStudentLimit(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Owner Max Daily Tokens</span>
                <input
                  type="number"
                  min={1000}
                  max={50000000}
                  value={editMaxDailyTokens}
                  onChange={(e) => setEditMaxDailyTokens(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Max Student Questions / Day</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={editMaxStudentQuestions}
                  onChange={(e) => setEditMaxStudentQuestions(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Max Student Images / Day</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={editMaxStudentImages}
                  onChange={(e) => setEditMaxStudentImages(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Subscription Placeholder Status</span>
                <select
                  value={editSubStatus}
                  onChange={(e) => setEditSubStatus(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                >
                  <option value="pilot_trial">Pilot Trial (No Billing)</option>
                  <option value="annual_contract_pending">Annual Contract Pending</option>
                  <option value="annual_active">Annual Active (Manual)</option>
                </select>
              </label>
            </div>
            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">Contract / Pilot Notes</span>
              <input
                value={editContractNotes}
                onChange={(e) => setEditContractNotes(e.target.value)}
                placeholder="e.g., Term 1 pilot agreement (25 students)"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditSchool(null)}
                className="px-3.5 py-2 text-xs border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={updateSchoolMutation.isPending}
                className="px-4 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-lg"
              >
                Save School Limits
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cost-Increase Confirmation Modal */}
      {costWarningModal && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl border border-amber-200">
            <h3 className="font-bold text-base text-amber-900 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-600" />
              Confirm Higher-Cost Model Selection
            </h3>
            <p className="text-xs text-slate-700">{costWarningModal.message}</p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setCostWarningModal(null)}
                className="px-3.5 py-2 text-xs border border-slate-200 rounded-lg"
              >
                Keep Lower-Cost Default
              </button>
              <button
                onClick={() =>
                  saveAiConfigMutation.mutate({
                    ...costWarningModal.pendingPatch,
                    confirmCostIncrease: true,
                  })
                }
                className="px-4 py-2 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg"
              >
                Confirm & Enable Model
              </button>
            </div>
          </div>
        </div>
      )}

      {/* One-Time School Admin Credential Slip Modal */}
      {revealedSlip && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-bold text-base text-slate-900">
              One-Time School Admin Credential Slip
            </h3>
            <p className="text-xs text-amber-700 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
              Save or share this temporary password securely. It is shown once and cannot be retrieved again.
            </p>
            <div className="space-y-2">
              {revealedSlip.entries.map((entry) => (
                <div
                  key={entry.userId}
                  className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1 font-mono"
                >
                  <div>Name: {entry.fullName}</div>
                  <div>Login: {entry.loginIdentifier}</div>
                  <div>Temp Password: {entry.temporaryPassword}</div>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setRevealedSlip(null)}
                className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg"
              >
                Done (Clear from Screen)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ title, value, sub }: { title: string; value: string; sub: string }) {
  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1">
      <div className="text-xs font-medium text-slate-500">{title}</div>
      <div className="text-2xl font-bold text-slate-900">{value}</div>
      <div className="text-[11px] text-slate-500">{sub}</div>
    </div>
  );
}

function KeyStatusRow({ label, configured }: { label: string; configured: boolean }) {
  return (
    <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center justify-between">
      <span className="font-mono text-slate-700">{label}</span>
      <span
        className={`px-2 py-0.5 rounded-full font-semibold ${
          configured
            ? 'bg-emerald-100 text-emerald-800'
            : 'bg-red-100 text-red-800'
        }`}
      >
        {configured ? 'Configured' : 'Not Configured'}
      </span>
    </div>
  );
}
