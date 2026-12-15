import type { PlatformAiSettings } from '@doubtsolver/shared';
import type { LLMProviderKind } from './model.router';
import {
  CENTRALIZED_MODEL_REGISTRY,
  lookupRegisteredModel,
} from './model.registry';

export interface ParsedImageData {
  mimeType: string;
  data: string;
}

export interface ReferenceVisualImage {
  visualId: string;
  label: string;
  mimeType: 'image/png';
  dataBase64: string;
}

export interface ProviderComplianceProfile {
  provider: LLMProviderKind;
  supportsVision: boolean;
  notes: string;
}

export const PROVIDER_COMPLIANCE_PROFILES: Record<LLMProviderKind, ProviderComplianceProfile> = {
  gemini: {
    provider: 'gemini',
    supportsVision: true,
    notes:
      'Primary Google Gemini API provider via official @google/genai SDK (academic / portfolio deployment, backend-only GEMINI_API_KEY).',
  },
  openai: {
    provider: 'openai',
    supportsVision: true,
    notes: 'Disabled in single-provider Gemini academic mode.',
  },
  custom_openai: {
    provider: 'custom_openai',
    supportsVision: true,
    notes: 'Disabled in single-provider Gemini academic mode.',
  },
};

export function getAllowedAiProvidersFromEnv(): Set<LLMProviderKind> | null {
  const raw = (process.env.ALLOWED_AI_PROVIDERS || '').trim().toLowerCase();
  if (!raw) return null;
  const parsed = raw
    .split(',')
    .map((p) => p.trim())
    .filter((p): p is LLMProviderKind => p === 'gemini' || p === 'openai' || p === 'custom_openai');
  return parsed.length > 0 ? new Set(parsed) : null;
}

/**
 * Gemini is ENABLED by default for the academic/portfolio build.
 * Can still be explicitly paused via PILOT_GEMINI_DISABLED=true if needed.
 */
export function isGeminiDisabledForPilot(settings?: { pilotGeminiDisabled?: boolean }): boolean {
  const rawEnv = (process.env.PILOT_GEMINI_DISABLED || '').trim().toLowerCase();
  if (rawEnv === 'true') return true;
  if (rawEnv === 'false') return false;
  if (settings?.pilotGeminiDisabled === true) return true;
  return false;
}

/**
 * Gemini multimodal vision handles student question images directly by default.
 * Optional local PaddleOCR preview can be re-enabled via PILOT_LOCAL_OCR_ONLY=true.
 */
export function isLocalOcrOnlyPilot(settings?: { localOcrOnly?: boolean }): boolean {
  const rawEnv = (process.env.PILOT_LOCAL_OCR_ONLY || '').trim().toLowerCase();
  if (rawEnv === 'true') return true;
  if (rawEnv === 'false') return false;
  if (settings?.localOcrOnly === true) return true;
  return false;
}

export function isProviderPermittedByPolicy(
  provider: LLMProviderKind,
  settings?: { pilotGeminiDisabled?: boolean }
): boolean {
  if (provider !== 'gemini') {
    return false;
  }
  if (isGeminiDisabledForPilot(settings)) {
    return false;
  }
  const allowlist = getAllowedAiProvidersFromEnv();
  if (!allowlist) return true;
  return allowlist.has('gemini');
}

export interface ModelPricingRate {
  inputUsdPer1M: number;
  cachedInputUsdPer1M?: number;
  outputUsdPer1M: number;
}

export const PUBLISHED_MODEL_PRICING_USD_PER_1M: Record<string, ModelPricingRate> =
  Object.fromEntries(
    Object.entries(CENTRALIZED_MODEL_REGISTRY).map(([id, spec]) => [
      id,
      {
        inputUsdPer1M: spec.inputUsdPer1M,
        cachedInputUsdPer1M: spec.cachedInputUsdPer1M,
        outputUsdPer1M: spec.outputUsdPer1M,
      },
    ])
  );

function resolveModelPricingRate(model: string): ModelPricingRate {
  const registered = lookupRegisteredModel(model);
  if (registered) {
    return {
      inputUsdPer1M: registered.inputUsdPer1M,
      cachedInputUsdPer1M: registered.cachedInputUsdPer1M,
      outputUsdPer1M: registered.outputUsdPer1M,
    };
  }
  return CENTRALIZED_MODEL_REGISTRY['gemini-3.5-flash-lite'];
}

export function estimateTokenCostUsd(params: {
  model: string;
  provider?: string;
  promptTokens: number;
  cachedPromptTokens?: number;
  completionTokens: number;
}): number {
  const m = (params.model || '').toLowerCase();
  if (params.provider === 'demo' || m === 'demo') {
    return 0;
  }

  const rate = resolveModelPricingRate(m);
  const totalPrompt = Math.max(0, params.promptTokens);
  const cachedPrompt = Math.min(totalPrompt, Math.max(0, params.cachedPromptTokens || 0));
  const uncachedPrompt = Math.max(0, totalPrompt - cachedPrompt);
  const cachedRate = rate.cachedInputUsdPer1M ?? rate.inputUsdPer1M;

  const usd =
    (uncachedPrompt / 1_000_000) * rate.inputUsdPer1M +
    (cachedPrompt / 1_000_000) * cachedRate +
    (Math.max(0, params.completionTokens) / 1_000_000) * rate.outputUsdPer1M;
  return Number(usd.toFixed(6));
}

export interface SafetyScreenResult {
  allowed: boolean;
  reason?: string;
  provider?: string;
}

export async function screenPromptForMinorSafety(_text: string): Promise<SafetyScreenResult> {
  return { allowed: true };
}
