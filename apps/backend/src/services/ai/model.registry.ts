/**
 * Centralized Google Gemini AI Model Registry & Circuit Breaker
 *
 * Single source of truth for verified official Google Gemini models
 * used across text doubts, multimodal image doubts, and NCERT RAG embeddings.
 */

export type RegistryProviderKind = 'gemini';
export type RegistryTier = 'easy' | 'medium' | 'hard' | 'embedding';

export interface RegisteredModelSpec {
  id: string;
  provider: RegistryProviderKind;
  tier: RegistryTier;
  label: string;
  inputUsdPer1M: number;
  cachedInputUsdPer1M?: number;
  outputUsdPer1M: number;
  contextWindowTokens: number;
  supportsVision: boolean;
  supportsThinkingLevel: boolean;
  supportsStreaming: boolean;
  dimensions?: number;
}

export const CENTRALIZED_MODEL_REGISTRY: Record<string, RegisteredModelSpec> = {
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    tier: 'easy',
    label: 'Google Gemini 3.5 Flash-Lite (Default Fast Multimodal)',
    inputUsdPer1M: 0.10,
    outputUsdPer1M: 0.40,
    contextWindowTokens: 1_048_576,
    supportsVision: true,
    supportsThinkingLevel: true,
    supportsStreaming: true,
  },
  'gemini-2.5-flash-lite': {
    id: 'gemini-2.5-flash-lite',
    provider: 'gemini',
    tier: 'easy',
    label: 'Google Gemini 2.5 Flash-Lite (Low Cost Fallback)',
    inputUsdPer1M: 0.10,
    outputUsdPer1M: 0.40,
    contextWindowTokens: 1_048_576,
    supportsVision: true,
    supportsThinkingLevel: false,
    supportsStreaming: true,
  },
  'gemini-2.0-flash': {
    id: 'gemini-2.0-flash',
    provider: 'gemini',
    tier: 'medium',
    label: 'Google Gemini 2.0 Flash',
    inputUsdPer1M: 0.10,
    outputUsdPer1M: 0.40,
    contextWindowTokens: 1_048_576,
    supportsVision: true,
    supportsThinkingLevel: false,
    supportsStreaming: true,
  },
  'gemini-2.5-pro': {
    id: 'gemini-2.5-pro',
    provider: 'gemini',
    tier: 'hard',
    label: 'Google Gemini 2.5 Pro (Optional Deep Reasoning)',
    inputUsdPer1M: 1.25,
    outputUsdPer1M: 10.00,
    contextWindowTokens: 1_048_576,
    supportsVision: true,
    supportsThinkingLevel: false,
    supportsStreaming: true,
  },
  'gemini-embedding-001': {
    id: 'gemini-embedding-001',
    provider: 'gemini',
    tier: 'embedding',
    label: 'Google Gemini Embedding 001 (768-dim Normalized)',
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0,
    contextWindowTokens: 2_048,
    supportsVision: false,
    supportsThinkingLevel: false,
    supportsStreaming: false,
    dimensions: 768,
  },
};

export function lookupRegisteredModel(modelId: string): RegisteredModelSpec | undefined {
  const normalized = (modelId || '').trim().toLowerCase();
  if (CENTRALIZED_MODEL_REGISTRY[normalized]) {
    return CENTRALIZED_MODEL_REGISTRY[normalized];
  }
  return Object.values(CENTRALIZED_MODEL_REGISTRY).find((spec) =>
    normalized.includes(spec.id.toLowerCase())
  );
}

// ── Per-Provider Transient Failure Circuit Breaker ────────────────────────────

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_COOLDOWN_MS = 30_000;

interface CircuitState {
  consecutiveFailures: number;
  openedAtMs: number | null;
}

const providerCircuits = new Map<RegistryProviderKind, CircuitState>();

export function isProviderCircuitOpen(provider: RegistryProviderKind): boolean {
  const st = providerCircuits.get(provider);
  if (!st || st.openedAtMs === null) return false;
  if (Date.now() - st.openedAtMs >= CIRCUIT_OPEN_COOLDOWN_MS) {
    st.openedAtMs = null;
    st.consecutiveFailures = 0;
    return false;
  }
  return true;
}

export function recordProviderSuccess(provider: RegistryProviderKind): void {
  providerCircuits.set(provider, { consecutiveFailures: 0, openedAtMs: null });
}

export function recordProviderFailure(provider: RegistryProviderKind): boolean {
  const prev = providerCircuits.get(provider) || { consecutiveFailures: 0, openedAtMs: null };
  const failures = prev.consecutiveFailures + 1;
  const openedAtMs = failures >= CIRCUIT_FAILURE_THRESHOLD ? Date.now() : null;
  providerCircuits.set(provider, { consecutiveFailures: failures, openedAtMs });
  return openedAtMs !== null;
}

export function getProviderCircuitSnapshot(): Record<
  RegistryProviderKind,
  { open: boolean; consecutiveFailures: number }
> {
  return {
    gemini: {
      open: isProviderCircuitOpen('gemini'),
      consecutiveFailures: providerCircuits.get('gemini')?.consecutiveFailures || 0,
    },
  };
}

export function resetProviderCircuitsForTests(): void {
  providerCircuits.clear();
}
