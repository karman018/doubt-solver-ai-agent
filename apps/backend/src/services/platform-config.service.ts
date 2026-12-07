import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import {
  APPROVED_EASY_MODELS,
  APPROVED_GEMINI_MODELS,
  type ApprovedEasyModel,
  type ApprovedGeminiModel,
  type EasyReasoningEffort,
  type PlatformAiConfigVersion,
  type PlatformAiSettings,
  type ProviderErrorEvent,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { DEFAULT_PLATFORM_AI_SETTINGS, demoStore } from '../demo/data';
import { isConfiguredApiKey } from './ai/model.router';
import { isGeminiDisabledForPilot } from './ai/provider.adapter';
import { getConfiguredEmbeddingMetadata, isDenseNeuralEmbeddingProvider } from './rag/embedder';
import { resolvePaddleOcrPythonPath, resolvePaddleOcrWorkerScriptPath } from './ocr/paddle-ocr.service';
import { recordAuditLog } from './audit.service';

const CACHE_TTL_MS = 5_000;
let cachedSettings: { value: PlatformAiSettings; expiresAt: number } | null = null;

export class PlatformConfigValidationError extends Error {
  statusCode: number;
  requiresCostConfirmation?: boolean;
  constructor(message: string, statusCode = 400, requiresCostConfirmation = false) {
    super(message);
    this.name = 'PlatformConfigValidationError';
    this.statusCode = statusCode;
    this.requiresCostConfirmation = requiresCostConfirmation;
  }
}

export function getApprovedModelSpec(modelId: string) {
  return APPROVED_GEMINI_MODELS.find((m) => m.id === modelId);
}

export function getProviderKeyStatus() {
  const embedMeta = getConfiguredEmbeddingMetadata();
  const ocrPython = resolvePaddleOcrPythonPath();
  const ocrScript = resolvePaddleOcrWorkerScriptPath();
  const localOcrAvailable =
    fs.existsSync(ocrScript) &&
    (ocrPython.includes('.venv-ocr') || fs.existsSync(ocrPython));
  const customConfigured =
    isConfiguredApiKey(process.env.CUSTOM_LLM_API_KEY) &&
    isConfiguredApiKey(process.env.CUSTOM_LLM_BASE_URL);

  return {
    geminiConfigured: isConfiguredApiKey(process.env.GEMINI_API_KEY),
    geminiDisabledByPilot: isGeminiDisabledForPilot(),
    openaiConfigured: isConfiguredApiKey(process.env.OPENAI_API_KEY),
    claudeOrCustomConfigured: customConfigured,
    customEndpointConfigured: customConfigured,
    embeddingProvider: embedMeta.provider,
    embeddingModel: embedMeta.model,
    embeddingAvailable: isDenseNeuralEmbeddingProvider(embedMeta.provider),
    localOcrAvailable,
    keyManagementMode: 'server_env_only',
  };
}

function mapSupabaseAiRow(row: Record<string, unknown>): PlatformAiSettings {
  const rawFlags =
    row.feature_flags && typeof row.feature_flags === 'object'
      ? (row.feature_flags as Record<string, unknown>)
      : {};
  const easyCfg =
    rawFlags.__easyRouting && typeof rawFlags.__easyRouting === 'object'
      ? (rawFlags.__easyRouting as Record<string, unknown>)
      : {};
  const cleanFeatureFlags = {
    bulkImportEnabled:
      rawFlags.bulkImportEnabled !== undefined
        ? Boolean(rawFlags.bulkImportEnabled)
        : DEFAULT_PLATFORM_AI_SETTINGS.featureFlags.bulkImportEnabled,
    figureRagEnabled:
      rawFlags.figureRagEnabled !== undefined
        ? Boolean(rawFlags.figureRagEnabled)
        : DEFAULT_PLATFORM_AI_SETTINGS.featureFlags.figureRagEnabled,
    imageQuestionsEnabled:
      rawFlags.imageQuestionsEnabled !== undefined
        ? Boolean(rawFlags.imageQuestionsEnabled)
        : DEFAULT_PLATFORM_AI_SETTINGS.featureFlags.imageQuestionsEnabled,
    visualExplanationsEnabled:
      rawFlags.visualExplanationsEnabled !== undefined
        ? Boolean(rawFlags.visualExplanationsEnabled)
        : DEFAULT_PLATFORM_AI_SETTINGS.featureFlags.visualExplanationsEnabled,
  };

  return {
    id: String(row.id || 'global'),
    activeProvider: 'gemini',
    activeModel: (row.active_model as ApprovedGeminiModel) || 'gemini-3.5-flash-lite',
    fallbackEnabled: row.fallback_enabled !== undefined ? Boolean(row.fallback_enabled) : true,
    fallbackModel: (row.fallback_model as ApprovedGeminiModel | null) ?? 'gemini-2.5-flash-lite',
    easyProvider: (easyCfg.easyProvider as 'openai' | 'custom_openai') || 'openai',
    easyModel: (easyCfg.easyModel as ApprovedEasyModel) || 'gpt-6-luna',
    easyReasoningEffort: (easyCfg.easyReasoningEffort as EasyReasoningEffort) || 'low',
    easyMaxOutputTokens:
      typeof easyCfg.easyMaxOutputTokens === 'number' ? easyCfg.easyMaxOutputTokens : 1024,
    blockGeminiChatFallback:
      easyCfg.blockGeminiChatFallback !== undefined
        ? Boolean(easyCfg.blockGeminiChatFallback)
        : true,
    pilotGeminiDisabled:
      easyCfg.pilotGeminiDisabled !== undefined
        ? Boolean(easyCfg.pilotGeminiDisabled)
        : true,
    localOcrOnly:
      easyCfg.localOcrOnly !== undefined
        ? Boolean(easyCfg.localOcrOnly)
        : true,
    disableHardEscalation:
      easyCfg.disableHardEscalation !== undefined
        ? Boolean(easyCfg.disableHardEscalation)
        : false,
    globalDailyUsdBudget:
      typeof easyCfg.globalDailyUsdBudget === 'number'
        ? easyCfg.globalDailyUsdBudget
        : DEFAULT_PLATFORM_AI_SETTINGS.globalDailyUsdBudget,
    temperature: typeof row.temperature === 'number' ? Number(row.temperature) : 0.35,
    maxOutputTokens:
      typeof row.max_output_tokens === 'number' ? row.max_output_tokens : 2048,
    maxInputLengthChars:
      typeof row.max_input_length_chars === 'number' ? row.max_input_length_chars : 10000,
    connectTimeoutMs:
      typeof row.connect_timeout_ms === 'number' ? row.connect_timeout_ms : 25000,
    firstTokenTimeoutMs:
      typeof row.first_token_timeout_ms === 'number' ? row.first_token_timeout_ms : 35000,
    streamIdleTimeoutMs:
      typeof row.stream_idle_timeout_ms === 'number' ? row.stream_idle_timeout_ms : 25000,
    httpTimeoutMs: typeof row.http_timeout_ms === 'number' ? row.http_timeout_ms : 90000,
    maxRetries: typeof row.max_retries === 'number' ? row.max_retries : 2,
    defaultVisualMode:
      (row.default_visual_mode as PlatformAiSettings['defaultVisualMode']) || 'source_first',
    groundingPolicy:
      (row.grounding_policy as PlatformAiSettings['groundingPolicy']) || 'school_configurable',
    globalSystemInstructions:
      (row.global_system_instructions as string) ||
      DEFAULT_PLATFORM_AI_SETTINGS.globalSystemInstructions,
    promptTemplateVersion:
      typeof row.prompt_template_version === 'number' ? row.prompt_template_version : 1,
    aiKillSwitchEnabled: Boolean(row.ai_kill_switch_enabled),
    globalDailySchoolTokenCeiling:
      typeof row.global_daily_school_token_ceiling === 'number'
        ? row.global_daily_school_token_ceiling
        : 2_000_000,
    globalDailyStudentTokenCeiling:
      typeof row.global_daily_student_token_ceiling === 'number'
        ? row.global_daily_student_token_ceiling
        : 50_000,
    globalDailyStudentQuestionCeiling:
      typeof row.global_daily_student_question_ceiling === 'number'
        ? row.global_daily_student_question_ceiling
        : 60,
    globalDailyStudentImageCeiling:
      typeof row.global_daily_student_image_ceiling === 'number'
        ? row.global_daily_student_image_ceiling
        : 25,
    featureFlags: cleanFeatureFlags,
    updatedAt: (row.updated_at as string) || new Date().toISOString(),
    updatedBy: (row.updated_by as string | null) ?? undefined,
  };
}

export function invalidatePlatformAiCache(): void {
  cachedSettings = null;
}

export async function getPlatformAiSettings(): Promise<PlatformAiSettings> {
  if (isDemoMode) {
    return {
      ...demoStore.platformAiSettings,
      featureFlags: { ...demoStore.platformAiSettings.featureFlags },
    };
  }

  if (cachedSettings && cachedSettings.expiresAt > Date.now()) {
    return cachedSettings.value;
  }

  if (!supabase) {
    return { ...DEFAULT_PLATFORM_AI_SETTINGS };
  }

  try {
    const { data, error } = await supabase
      .from('platform_ai_settings')
      .select('*')
      .eq('id', 'global')
      .maybeSingle();

    if (error || !data) {
      return { ...DEFAULT_PLATFORM_AI_SETTINGS };
    }
    const mapped = mapSupabaseAiRow(data as Record<string, unknown>);
    cachedSettings = { value: mapped, expiresAt: Date.now() + CACHE_TTL_MS };
    return mapped;
  } catch {
    return { ...DEFAULT_PLATFORM_AI_SETTINGS };
  }
}

export interface UpdatePlatformAiSettingsInput {
  activeModel?: string;
  fallbackEnabled?: boolean;
  fallbackModel?: string | null;
  easyModel?: string;
  easyReasoningEffort?: EasyReasoningEffort;
  easyMaxOutputTokens?: number;
  blockGeminiChatFallback?: boolean;
  pilotGeminiDisabled?: boolean;
  localOcrOnly?: boolean;
  disableHardEscalation?: boolean;
  globalDailyUsdBudget?: number;
  temperature?: number;
  maxOutputTokens?: number;
  maxInputLengthChars?: number;
  connectTimeoutMs?: number;
  firstTokenTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
  httpTimeoutMs?: number;
  maxRetries?: number;
  defaultVisualMode?: PlatformAiSettings['defaultVisualMode'];
  groundingPolicy?: PlatformAiSettings['groundingPolicy'];
  globalSystemInstructions?: string;
  aiKillSwitchEnabled?: boolean;
  globalDailySchoolTokenCeiling?: number;
  globalDailyStudentTokenCeiling?: number;
  globalDailyStudentQuestionCeiling?: number;
  globalDailyStudentImageCeiling?: number;
  featureFlags?: Partial<PlatformAiSettings['featureFlags']>;
  changeReason?: string;
  confirmCostIncrease?: boolean;
}

export function validateAndMergePlatformAiConfig(
  current: PlatformAiSettings,
  patch: UpdatePlatformAiSettingsInput,
  actorId: string
): PlatformAiSettings {
  const nextActiveModel = (patch.activeModel ?? current.activeModel) as string;
  const activeSpec = getApprovedModelSpec(nextActiveModel);
  if (!activeSpec) {
    throw new PlatformConfigValidationError(
      `Unsupported model "${nextActiveModel}". Choose from approved Gemini models only.`,
      400
    );
  }

  // Cost warning confirmation gate before upgrading from low-cost tier to standard/high cost tier
  const prevSpec = getApprovedModelSpec(current.activeModel);
  if (
    patch.activeModel &&
    patch.activeModel !== current.activeModel &&
    activeSpec.costTier !== 'low' &&
    prevSpec?.costTier === 'low' &&
    !patch.confirmCostIncrease
  ) {
    throw new PlatformConfigValidationError(
      activeSpec.costWarning ||
        `Switching to ${activeSpec.label} increases API cost. Confirm cost warning before saving.`,
      409,
      true
    );
  }

  let nextFallbackModel: ApprovedGeminiModel | null = current.fallbackModel;
  if (patch.fallbackModel === null || patch.fallbackModel === '') {
    nextFallbackModel = null;
  } else if (patch.fallbackModel !== undefined) {
    const fbSpec = getApprovedModelSpec(patch.fallbackModel);
    if (!fbSpec) {
      throw new PlatformConfigValidationError(
        `Unsupported fallback model "${patch.fallbackModel}".`,
        400
      );
    }
    nextFallbackModel = fbSpec.id;
  }

  const nextEasyModel = (patch.easyModel ?? current.easyModel ?? 'gpt-6-luna') as string;
  const easySpec = APPROVED_EASY_MODELS.find((m) => m.id === nextEasyModel);
  if (!easySpec) {
    throw new PlatformConfigValidationError(
      `Unsupported easy model "${nextEasyModel}". Choose from approved OpenAI easy models.`,
      400
    );
  }
  const nextEasyEffort =
    patch.easyReasoningEffort ?? current.easyReasoningEffort ?? 'low';
  if (!['none', 'low', 'medium'].includes(nextEasyEffort)) {
    throw new PlatformConfigValidationError(
      'easyReasoningEffort must be "none", "low", or "medium".',
      400
    );
  }
  const nextEasyMaxOut = patch.easyMaxOutputTokens ?? current.easyMaxOutputTokens ?? 1024;
  if (nextEasyMaxOut < 256 || nextEasyMaxOut > 4096) {
    throw new PlatformConfigValidationError(
      'easyMaxOutputTokens must be between 256 and 4096.',
      400
    );
  }

  const nextTemp = patch.temperature ?? current.temperature;
  if (nextTemp < 0 || nextTemp > 1.2) {
    throw new PlatformConfigValidationError('temperature must be between 0.0 and 1.2.', 400);
  }

  const nextMaxOut = patch.maxOutputTokens ?? current.maxOutputTokens;
  if (nextMaxOut < 256 || nextMaxOut > 8192) {
    throw new PlatformConfigValidationError('maxOutputTokens must be between 256 and 8192.', 400);
  }

  const nextMaxIn = patch.maxInputLengthChars ?? current.maxInputLengthChars;
  if (nextMaxIn < 500 || nextMaxIn > 20000) {
    throw new PlatformConfigValidationError(
      'maxInputLengthChars must be between 500 and 20000.',
      400
    );
  }

  const nextConnectMs = patch.connectTimeoutMs ?? current.connectTimeoutMs;
  const nextFirstTokMs = patch.firstTokenTimeoutMs ?? current.firstTokenTimeoutMs;
  const nextIdleMs = patch.streamIdleTimeoutMs ?? current.streamIdleTimeoutMs;
  const nextHttpMs = patch.httpTimeoutMs ?? current.httpTimeoutMs;
  if (
    nextConnectMs < 3000 ||
    nextConnectMs > 60000 ||
    nextFirstTokMs < 5000 ||
    nextFirstTokMs > 90000 ||
    nextIdleMs < 5000 ||
    nextIdleMs > 90000 ||
    nextHttpMs < 10000 ||
    nextHttpMs > 120000
  ) {
    throw new PlatformConfigValidationError('Timeout values are outside safe operational bounds.', 400);
  }

  const nextRetries = patch.maxRetries ?? current.maxRetries;
  if (nextRetries < 0 || nextRetries > 4) {
    throw new PlatformConfigValidationError('maxRetries must be between 0 and 4.', 400);
  }

  const nextInstructions =
    patch.globalSystemInstructions !== undefined
      ? patch.globalSystemInstructions.trim()
      : current.globalSystemInstructions;
  if (nextInstructions.length < 10 || nextInstructions.length > 4000) {
    throw new PlatformConfigValidationError(
      'globalSystemInstructions must be between 10 and 4000 characters.',
      400
    );
  }

  const instructionsChanged = nextInstructions !== current.globalSystemInstructions;

  return {
    ...current,
    activeProvider: 'gemini',
    activeModel: activeSpec.id,
    fallbackEnabled: patch.fallbackEnabled ?? current.fallbackEnabled,
    fallbackModel: nextFallbackModel,
    easyProvider: 'openai',
    easyModel: easySpec.id,
    easyReasoningEffort: nextEasyEffort,
    easyMaxOutputTokens: Math.round(nextEasyMaxOut),
    blockGeminiChatFallback:
      patch.blockGeminiChatFallback ?? current.blockGeminiChatFallback ?? true,
    pilotGeminiDisabled:
      patch.pilotGeminiDisabled ?? current.pilotGeminiDisabled ?? true,
    localOcrOnly:
      patch.localOcrOnly ?? current.localOcrOnly ?? true,
    disableHardEscalation:
      patch.disableHardEscalation ?? current.disableHardEscalation ?? false,
    globalDailyUsdBudget: Math.max(
      0,
      Math.min(
        500,
        Number(
          (
            patch.globalDailyUsdBudget ??
            current.globalDailyUsdBudget ??
            DEFAULT_PLATFORM_AI_SETTINGS.globalDailyUsdBudget ??
            5
          ).toFixed(2)
        )
      )
    ),
    temperature: Number(nextTemp.toFixed(2)),
    maxOutputTokens: Math.round(nextMaxOut),
    maxInputLengthChars: Math.round(nextMaxIn),
    connectTimeoutMs: Math.round(nextConnectMs),
    firstTokenTimeoutMs: Math.round(nextFirstTokMs),
    streamIdleTimeoutMs: Math.round(nextIdleMs),
    httpTimeoutMs: Math.round(nextHttpMs),
    maxRetries: Math.round(nextRetries),
    defaultVisualMode: patch.defaultVisualMode ?? current.defaultVisualMode,
    groundingPolicy: patch.groundingPolicy ?? current.groundingPolicy,
    globalSystemInstructions: nextInstructions,
    promptTemplateVersion: instructionsChanged
      ? current.promptTemplateVersion + 1
      : current.promptTemplateVersion,
    aiKillSwitchEnabled: patch.aiKillSwitchEnabled ?? current.aiKillSwitchEnabled,
    globalDailySchoolTokenCeiling: Math.max(
      10_000,
      Math.min(
        50_000_000,
        patch.globalDailySchoolTokenCeiling ?? current.globalDailySchoolTokenCeiling
      )
    ),
    globalDailyStudentTokenCeiling: Math.max(
      1_000,
      Math.min(
        1_000_000,
        patch.globalDailyStudentTokenCeiling ?? current.globalDailyStudentTokenCeiling
      )
    ),
    globalDailyStudentQuestionCeiling: Math.max(
      1,
      Math.min(
        1_000,
        patch.globalDailyStudentQuestionCeiling ?? current.globalDailyStudentQuestionCeiling
      )
    ),
    globalDailyStudentImageCeiling: Math.max(
      0,
      Math.min(
        500,
        patch.globalDailyStudentImageCeiling ?? current.globalDailyStudentImageCeiling
      )
    ),
    featureFlags: {
      ...current.featureFlags,
      ...(patch.featureFlags || {}),
    },
    updatedAt: new Date().toISOString(),
    updatedBy: actorId,
  };
}

export async function updatePlatformAiSettings(params: {
  actorId: string;
  actorName: string;
  schoolId: string;
  patch: UpdatePlatformAiSettingsInput;
}): Promise<{ settings: PlatformAiSettings; versionNumber: number }> {
  const current = await getPlatformAiSettings();
  const next = validateAndMergePlatformAiConfig(current, params.patch, params.actorId);
  const now = next.updatedAt;

  if (isDemoMode) {
    demoStore.platformAiSettings = next;
    const nextVersion =
      (demoStore.platformAiConfigVersions[0]?.versionNumber ||
        demoStore.platformAiConfigVersions.length ||
        0) + 1;
    demoStore.platformAiConfigVersions.unshift({
      id: uuidv4(),
      versionNumber: nextVersion,
      changedBy: params.actorId,
      changedByName: params.actorName,
      changeReason: params.patch.changeReason?.trim() || 'Platform AI Control Center update',
      configSnapshot: { ...next, featureFlags: { ...next.featureFlags } },
      createdAt: now,
    });
    await recordAuditLog({
      schoolId: params.schoolId,
      actorId: params.actorId,
      actorRole: 'platform_owner',
      action: 'platform.ai_config.updated',
      targetType: 'platform_ai_settings',
      targetId: 'global',
      metadata: {
        versionNumber: nextVersion,
        activeModel: next.activeModel,
        aiKillSwitchEnabled: next.aiKillSwitchEnabled,
        groundingPolicy: next.groundingPolicy,
      },
    });
    invalidatePlatformAiCache();
    return { settings: next, versionNumber: nextVersion };
  }

  const { error: upsertErr } = await supabase!.from('platform_ai_settings').upsert({
    id: 'global',
    active_provider: 'gemini',
    active_model: next.activeModel,
    fallback_enabled: next.fallbackEnabled,
    fallback_model: next.fallbackModel,
    temperature: next.temperature,
    max_output_tokens: next.maxOutputTokens,
    max_input_length_chars: next.maxInputLengthChars,
    connect_timeout_ms: next.connectTimeoutMs,
    first_token_timeout_ms: next.firstTokenTimeoutMs,
    stream_idle_timeout_ms: next.streamIdleTimeoutMs,
    http_timeout_ms: next.httpTimeoutMs,
    max_retries: next.maxRetries,
    default_visual_mode: next.defaultVisualMode,
    grounding_policy: next.groundingPolicy,
    global_system_instructions: next.globalSystemInstructions,
    prompt_template_version: next.promptTemplateVersion,
    ai_kill_switch_enabled: next.aiKillSwitchEnabled,
    global_daily_school_token_ceiling: next.globalDailySchoolTokenCeiling,
    global_daily_student_token_ceiling: next.globalDailyStudentTokenCeiling,
    global_daily_student_question_ceiling: next.globalDailyStudentQuestionCeiling,
    global_daily_student_image_ceiling: next.globalDailyStudentImageCeiling,
    feature_flags: {
      ...next.featureFlags,
      __easyRouting: {
        easyProvider: next.easyProvider,
        easyModel: next.easyModel,
        easyReasoningEffort: next.easyReasoningEffort,
        easyMaxOutputTokens: next.easyMaxOutputTokens,
        blockGeminiChatFallback: next.blockGeminiChatFallback,
        pilotGeminiDisabled: next.pilotGeminiDisabled,
        localOcrOnly: next.localOcrOnly,
        disableHardEscalation: next.disableHardEscalation,
        globalDailyUsdBudget: next.globalDailyUsdBudget,
      },
    },
    updated_by: params.actorId,
    updated_at: now,
  });
  if (upsertErr) throw upsertErr;

  const { data: latestVer } = await supabase!
    .from('platform_ai_config_versions')
    .select('version_number')
    .order('version_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  const nextVersion = Number((latestVer as { version_number?: number } | null)?.version_number || 0) + 1;
  await supabase!.from('platform_ai_config_versions').insert({
    version_number: nextVersion,
    changed_by: params.actorId,
    changed_by_name: params.actorName,
    change_reason: params.patch.changeReason?.trim() || 'Platform AI Control Center update',
    config_snapshot: next,
    created_at: now,
  });

  await recordAuditLog({
    schoolId: params.schoolId,
    actorId: params.actorId,
    actorRole: 'platform_owner',
    action: 'platform.ai_config.updated',
    targetType: 'platform_ai_settings',
    targetId: 'global',
    metadata: {
      versionNumber: nextVersion,
      activeModel: next.activeModel,
      aiKillSwitchEnabled: next.aiKillSwitchEnabled,
      groundingPolicy: next.groundingPolicy,
    },
  });

  invalidatePlatformAiCache();
  return { settings: next, versionNumber: nextVersion };
}

export async function listPlatformAiConfigVersions(limit = 30): Promise<PlatformAiConfigVersion[]> {
  if (isDemoMode) {
    return demoStore.platformAiConfigVersions.slice(0, limit);
  }
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('platform_ai_config_versions')
    .select('*')
    .order('version_number', { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return (data as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    versionNumber: Number(r.version_number),
    changedBy: (r.changed_by as string | null) ?? undefined,
    changedByName: (r.changed_by_name as string | null) ?? undefined,
    changeReason: (r.change_reason as string | null) ?? undefined,
    configSnapshot: r.config_snapshot as PlatformAiSettings,
    createdAt: String(r.created_at),
  }));
}

export async function rollbackPlatformAiConfig(params: {
  versionNumber: number;
  actorId: string;
  actorName: string;
  schoolId: string;
  reason?: string;
}): Promise<{ settings: PlatformAiSettings; versionNumber: number }> {
  const history = await listPlatformAiConfigVersions(100);
  const target = history.find((v) => v.versionNumber === params.versionNumber);
  if (!target) {
    throw new PlatformConfigValidationError(
      `Configuration version v${params.versionNumber} not found.`,
      404
    );
  }
  const snap = target.configSnapshot;
  return updatePlatformAiSettings({
    actorId: params.actorId,
    actorName: params.actorName,
    schoolId: params.schoolId,
    patch: {
      activeModel: snap.activeModel,
      fallbackEnabled: snap.fallbackEnabled,
      fallbackModel: snap.fallbackModel,
      temperature: snap.temperature,
      maxOutputTokens: snap.maxOutputTokens,
      maxInputLengthChars: snap.maxInputLengthChars,
      connectTimeoutMs: snap.connectTimeoutMs,
      firstTokenTimeoutMs: snap.firstTokenTimeoutMs,
      streamIdleTimeoutMs: snap.streamIdleTimeoutMs,
      httpTimeoutMs: snap.httpTimeoutMs,
      maxRetries: snap.maxRetries,
      defaultVisualMode: snap.defaultVisualMode,
      groundingPolicy: snap.groundingPolicy,
      globalSystemInstructions: snap.globalSystemInstructions,
      aiKillSwitchEnabled: snap.aiKillSwitchEnabled,
      globalDailySchoolTokenCeiling: snap.globalDailySchoolTokenCeiling,
      globalDailyStudentTokenCeiling: snap.globalDailyStudentTokenCeiling,
      globalDailyStudentQuestionCeiling: snap.globalDailyStudentQuestionCeiling,
      globalDailyStudentImageCeiling: snap.globalDailyStudentImageCeiling,
      featureFlags: snap.featureFlags,
      confirmCostIncrease: true,
      changeReason:
        params.reason?.trim() || `Rollback to configuration v${params.versionNumber}`,
    },
  });
}

export async function recordProviderErrorEvent(params: {
  schoolId?: string;
  provider: string;
  model: string;
  errorCategory: string;
  statusCode?: number;
  summary: string;
}): Promise<void> {
  const evt: ProviderErrorEvent = {
    id: uuidv4(),
    schoolId: params.schoolId,
    provider: params.provider,
    model: params.model,
    errorCategory: params.errorCategory,
    statusCode: params.statusCode,
    summary: params.summary.slice(0, 300),
    createdAt: new Date().toISOString(),
  };
  if (isDemoMode) {
    demoStore.providerErrorEvents.unshift(evt);
    if (demoStore.providerErrorEvents.length > 200) demoStore.providerErrorEvents.length = 200;
    return;
  }
  if (!supabase) return;
  try {
    await supabase.from('provider_error_events').insert({
      id: evt.id,
      school_id: params.schoolId ?? null,
      provider: evt.provider,
      model: evt.model,
      error_category: evt.errorCategory,
      status_code: evt.statusCode ?? null,
      summary: evt.summary,
      created_at: evt.createdAt,
    });
  } catch {
    // Non-fatal telemetry log
  }
}

export async function listProviderErrorEvents(limit = 50): Promise<ProviderErrorEvent[]> {
  if (isDemoMode) {
    return demoStore.providerErrorEvents.slice(0, limit);
  }
  if (!supabase) return [];
  try {
    const { data, error } = await supabase
      .from('provider_error_events')
      .select('id, school_id, provider, model, error_category, status_code, summary, created_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return (data as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      schoolId: (r.school_id as string | null) ?? undefined,
      provider: String(r.provider),
      model: String(r.model),
      errorCategory: String(r.error_category),
      statusCode: (r.status_code as number | null) ?? undefined,
      summary: String(r.summary),
      createdAt: String(r.created_at),
    }));
  } catch {
    return [];
  }
}
