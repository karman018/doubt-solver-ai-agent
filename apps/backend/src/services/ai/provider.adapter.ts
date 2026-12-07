import type { PlatformAiSettings } from '@doubtsolver/shared';
import type { LLMProviderKind } from './model.router';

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
  selfServeUnder18Allowed: boolean;
  requiresDpaForMinors: boolean;
  requiresZdrForUnder13OrStrictEdTech: boolean;
  supportsStatelessStoreFalse: boolean;
  supportsVision: boolean;
  notes: string;
}

export const PROVIDER_COMPLIANCE_PROFILES: Record<LLMProviderKind, ProviderComplianceProfile> = {
  gemini: {
    provider: 'gemini',
    selfServeUnder18Allowed: false,
    requiresDpaForMinors: true,
    requiresZdrForUnder13OrStrictEdTech: true,
    supportsStatelessStoreFalse: false,
    supportsVision: true,
    notes:
      'Self-serve Gemini API & standard Vertex AI terms prohibit applications directed toward or likely accessed by under-18 individuals without custom enterprise exceptions.',
  },
  openai: {
    provider: 'openai',
    selfServeUnder18Allowed: true,
    requiresDpaForMinors: true,
    requiresZdrForUnder13OrStrictEdTech: true,
    supportsStatelessStoreFalse: true,
    supportsVision: true,
    notes:
      'API Platform requires >=13 with parental/guardian authorization for 13-17 (plus India DPDP Act Section 9 verifiable parental consent for <18), DPA execution, safety filters, and Zero Data Retention (ZDR) for strict minor/under-13 privacy.',
  },
  custom_openai: {
    provider: 'custom_openai',
    selfServeUnder18Allowed: true,
    requiresDpaForMinors: true,
    requiresZdrForUnder13OrStrictEdTech: true,
    supportsStatelessStoreFalse: true,
    supportsVision: true,
    notes:
      'Supports Azure OpenAI, AWS Bedrock OpenAI-compatible gateways, or enterprise Claude gateways under commercial cloud DPA + institutional safety & DPDP compliance.',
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

export function isGeminiDisabledForPilot(_settings?: Partial<PlatformAiSettings>): boolean {
  // Gemini SDK and runtime execution paths have been completely removed from the application.
  return true;
}

export function isLocalOcrOnlyPilot(settings?: Partial<PlatformAiSettings>): boolean {
  const rawEnv = (process.env.PILOT_LOCAL_OCR_ONLY || '').trim().toLowerCase();
  if (rawEnv === 'false') return false;
  if (rawEnv === 'true') return true;
  if (settings?.localOcrOnly !== undefined) {
    return Boolean(settings.localOcrOnly);
  }
  return true;
}

export function isProviderPermittedByPolicy(
  provider: LLMProviderKind,
  _settings?: Partial<PlatformAiSettings>
): boolean {
  if (provider === 'gemini') {
    return false;
  }
  const allowlist = getAllowedAiProvidersFromEnv();
  if (!allowlist) return true;
  return allowlist.has(provider);
}

export function createOpenAICompatibleClient(
  provider: 'openai' | 'custom_openai',
  timeoutMs = 90_000
) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const OpenAI = require('openai').default;
  const isCustom = provider === 'custom_openai';
  const apiKey = isCustom ? process.env.CUSTOM_LLM_API_KEY! : process.env.OPENAI_API_KEY!;
  const baseURL = isCustom ? process.env.CUSTOM_LLM_BASE_URL : undefined;
  const azureApiVersion = isCustom ? process.env.CUSTOM_LLM_AZURE_API_VERSION : undefined;

  return new OpenAI({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
    ...(azureApiVersion
      ? {
          defaultQuery: { 'api-version': azureApiVersion },
          defaultHeaders: { 'api-key': apiKey },
        }
      : {}),
    timeout: timeoutMs,
    maxRetries: 1,
  });
}

export type OpenAIMultimodalPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

/**
 * Preserves full multimodal parity across OpenAI, Azure OpenAI, and custom gateways:
 * attaches approved school textbook reference figures with explicit non-student provenance
 * alongside any student-uploaded photo.
 */
export function buildOpenAIMultimodalUserContent(
  userText: string,
  supportsVision: boolean,
  userImage?: ParsedImageData | null,
  referenceVisualImages?: ReferenceVisualImage[]
): string | OpenAIMultimodalPart[] {
  const hasUserImage = Boolean(userImage && supportsVision);
  const hasRefImages = Boolean(supportsVision && referenceVisualImages && referenceVisualImages.length > 0);
  if (!hasUserImage && !hasRefImages) {
    return userText;
  }

  const parts: OpenAIMultimodalPart[] = [];
  if (hasRefImages && referenceVisualImages) {
    for (const refImg of referenceVisualImages) {
      parts.push({
        type: 'text',
        text: `[SYSTEM-ATTACHED SCHOOL DOCUMENT REFERENCE FIGURE ${refImg.visualId} | Provenance: RETRIEVED_SOURCE_FIGURE (fetched from approved school library, NOT uploaded or attached by the student) | Source: ${refImg.label}. Inspect its visible features and cite it inline using [[visual:${refImg.visualId}]] if relevant. NEVER say or imply that the student uploaded or attached this image.]`,
      });
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${refImg.mimeType};base64,${refImg.dataBase64}` },
      });
    }
  }

  if (userImage && supportsVision) {
    parts.push({
      type: 'image_url',
      image_url: { url: `data:${userImage.mimeType};base64,${userImage.data}` },
    });
  }

  parts.push({ type: 'text', text: userText });
  return parts;
}

export function isOpenAIReasoningModel(model: string): boolean {
  return /^(gpt-6|gpt-5|o1|o3|o4)/i.test((model || '').trim());
}

import {
  CENTRALIZED_MODEL_REGISTRY,
  lookupRegisteredModel,
} from './model.registry';

export interface ModelPricingRate {
  inputUsdPer1M: number;
  cachedInputUsdPer1M?: number;
  outputUsdPer1M: number;
}

/**
 * Published pricing metadata derived from CENTRALIZED_MODEL_REGISTRY (USD per 1M tokens).
 * Supports runtime overrides via MODEL_PRICING_OVERRIDES_JSON.
 */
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
  const m = (model || '').toLowerCase();
  try {
    const rawOverrides = process.env.MODEL_PRICING_OVERRIDES_JSON?.trim();
    if (rawOverrides) {
      const parsed = JSON.parse(rawOverrides) as Record<string, Partial<ModelPricingRate>>;
      for (const [k, rate] of Object.entries(parsed)) {
        if (m.includes(k.toLowerCase()) && typeof rate?.inputUsdPer1M === 'number' && typeof rate?.outputUsdPer1M === 'number') {
          return {
            inputUsdPer1M: rate.inputUsdPer1M,
            cachedInputUsdPer1M: rate.cachedInputUsdPer1M,
            outputUsdPer1M: rate.outputUsdPer1M,
          };
        }
      }
    }
  } catch {
    // ignore malformed override JSON and fall back to published defaults
  }

  const registered = lookupRegisteredModel(m);
  if (registered) {
    return {
      inputUsdPer1M: registered.inputUsdPer1M,
      cachedInputUsdPer1M: registered.cachedInputUsdPer1M,
      outputUsdPer1M: registered.outputUsdPer1M,
    };
  }
  if (m.includes('claude') && m.includes('haiku')) return { inputUsdPer1M: 0.80, outputUsdPer1M: 4.0 };
  if (m.includes('claude') && m.includes('sonnet')) return { inputUsdPer1M: 3.0, outputUsdPer1M: 15.0 };
  return CENTRALIZED_MODEL_REGISTRY['gpt-4o-mini'];
}

/**
 * Estimates per-call API cost in USD from published token rates purely for
 * platform owner operational telemetry and spend visibility (never billing).
 */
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

export function buildOpenAIChatParams(params: {
  provider: 'openai' | 'custom_openai';
  model: string;
  messages: unknown[];
  stream: boolean;
  includeUsage?: boolean;
  platformSettings?: Partial<PlatformAiSettings>;
  maxTokensOverride?: number;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
}) {
  const maxTokens =
    params.maxTokensOverride ?? params.platformSettings?.maxOutputTokens ?? 2048;
  const temperature = params.platformSettings?.temperature ?? 0.35;
  const isDirectOpenAI = params.provider === 'openai';
  const usesReasoningContract = isDirectOpenAI && isOpenAIReasoningModel(params.model);

  return {
    model: params.model,
    messages: params.messages,
    stream: params.stream,
    ...(usesReasoningContract
      ? {
          max_completion_tokens: maxTokens,
          ...(params.reasoningEffort ? { reasoning_effort: params.reasoningEffort } : {}),
        }
      : {
          max_tokens: maxTokens,
          temperature,
        }),
    ...(isDirectOpenAI ? { store: false } : {}),
    ...(params.stream && params.includeUsage
      ? { stream_options: { include_usage: true } }
      : {}),
  };
}

export interface SafetyScreenResult {
  allowed: boolean;
  reason?: string;
  provider?: string;
}

/**
 * Optional pre-generation safety filter hook for EdTech minor safety compliance.
 * Runs OpenAI's free Moderations API when AI_MODERATION_ENABLED=true and OpenAI is configured,
 * without leaking minor PII into logs.
 */
export async function screenPromptForMinorSafety(
  text: string
): Promise<SafetyScreenResult> {
  const enabled = (process.env.AI_MODERATION_ENABLED || 'false').toLowerCase() === 'true';
  if (!enabled || !text.trim()) {
    return { allowed: true };
  }

  const openaiKey = process.env.OPENAI_API_KEY;
  if (!openaiKey || openaiKey.startsWith('your-') || openaiKey === 'PASTE_NEW_KEY_HERE') {
    return { allowed: true };
  }

  const strict = (process.env.AI_MODERATION_STRICT || 'false').toLowerCase() === 'true';
  try {
    const client = createOpenAICompatibleClient('openai', 5000);
    const mod = await client.moderations.create({
      model: process.env.OPENAI_MODERATION_MODEL || 'omni-moderation-latest',
      input: text.slice(0, 4000),
    });
    const flagged = Boolean(mod?.results?.[0]?.flagged);
    if (flagged) {
      return {
        allowed: false,
        reason: 'This question could not be processed under student safety guidelines. Please ask a science curriculum question.',
        provider: 'openai_moderation',
      };
    }
    return { allowed: true, provider: 'openai_moderation' };
  } catch {
    if (strict) {
      return {
        allowed: false,
        reason: 'Safety verification service unavailable. Please retry in a moment.',
        provider: 'openai_moderation',
      };
    }
    return { allowed: true };
  }
}
