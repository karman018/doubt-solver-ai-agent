/**
 * Centralized Non-Gemini AI Model Registry & Provider Circuit Breakers
 *
 * Single source of truth for verified non-Gemini model identifiers, capabilities,
 * pricing metadata, and transient-failure circuit breaker state.
 */

export type RegistryProviderKind = 'openai' | 'custom_openai';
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
  supportsReasoningEffort: boolean;
  supportsStreaming: boolean;
  dimensions?: number;
}

export const CENTRALIZED_MODEL_REGISTRY: Record<string, RegisteredModelSpec> = {
  'gpt-6-luna': {
    id: 'gpt-6-luna',
    provider: 'openai',
    tier: 'easy',
    label: 'OpenAI GPT-6 Luna (Easy Default)',
    inputUsdPer1M: 0.10,
    cachedInputUsdPer1M: 0.01,
    outputUsdPer1M: 0.50,
    contextWindowTokens: 1_050_000,
    supportsVision: true,
    supportsReasoningEffort: true,
    supportsStreaming: true,
  },
  'gpt-4o-mini': {
    id: 'gpt-4o-mini',
    provider: 'openai',
    tier: 'medium',
    label: 'OpenAI GPT-4o Mini (Medium Economical)',
    inputUsdPer1M: 0.15,
    cachedInputUsdPer1M: 0.075,
    outputUsdPer1M: 0.60,
    contextWindowTokens: 128_000,
    supportsVision: true,
    supportsReasoningEffort: false,
    supportsStreaming: true,
  },
  'gpt-5.4-nano': {
    id: 'gpt-5.4-nano',
    provider: 'openai',
    tier: 'easy',
    label: 'OpenAI GPT-5.4 Nano',
    inputUsdPer1M: 0.20,
    outputUsdPer1M: 1.25,
    contextWindowTokens: 400_000,
    supportsVision: true,
    supportsReasoningEffort: true,
    supportsStreaming: true,
  },
  'gpt-6.1-terra': {
    id: 'gpt-6.1-terra',
    provider: 'openai',
    tier: 'medium',
    label: 'OpenAI GPT-6.1 Terra (Medium High-Reasoning)',
    inputUsdPer1M: 1.00,
    cachedInputUsdPer1M: 0.10,
    outputUsdPer1M: 5.00,
    contextWindowTokens: 922_000,
    supportsVision: true,
    supportsReasoningEffort: true,
    supportsStreaming: true,
  },
  'gpt-4o': {
    id: 'gpt-4o',
    provider: 'openai',
    tier: 'hard',
    label: 'OpenAI GPT-4o (Hard Fallback)',
    inputUsdPer1M: 2.50,
    cachedInputUsdPer1M: 1.25,
    outputUsdPer1M: 10.00,
    contextWindowTokens: 128_000,
    supportsVision: true,
    supportsReasoningEffort: false,
    supportsStreaming: true,
  },
  'claude-haiku-5.5': {
    id: 'claude-haiku-5.5',
    provider: 'custom_openai',
    tier: 'medium',
    label: 'Anthropic Claude Haiku 5.5 (<=100K rate)',
    inputUsdPer1M: 0.10,
    cachedInputUsdPer1M: 0.01,
    outputUsdPer1M: 0.50,
    contextWindowTokens: 1_000_000,
    supportsVision: true,
    supportsReasoningEffort: false,
    supportsStreaming: true,
  },
  'claude-sonnet-5.5': {
    id: 'claude-sonnet-5.5',
    provider: 'custom_openai',
    tier: 'hard',
    label: 'Anthropic Claude Sonnet 5.5 (Hard Tier Optional)',
    inputUsdPer1M: 2.00,
    cachedInputUsdPer1M: 0.10,
    outputUsdPer1M: 10.00,
    contextWindowTokens: 1_000_000,
    supportsVision: true,
    supportsReasoningEffort: false,
    supportsStreaming: true,
  },
  'claude-sonnet-4': {
    id: 'claude-sonnet-4',
    provider: 'custom_openai',
    tier: 'hard',
    label: 'Anthropic Claude Sonnet 4',
    inputUsdPer1M: 3.00,
    outputUsdPer1M: 15.00,
    contextWindowTokens: 200_000,
    supportsVision: true,
    supportsReasoningEffort: false,
    supportsStreaming: true,
  },
  'text-embedding-3-small': {
    id: 'text-embedding-3-small',
    provider: 'openai',
    tier: 'embedding',
    label: 'OpenAI text-embedding-3-small (768-dim compatible)',
    inputUsdPer1M: 0.02,
    outputUsdPer1M: 0,
    contextWindowTokens: 8_191,
    supportsVision: false,
    supportsReasoningEffort: false,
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
    // Cooldown expired: transition to half-open (allow one probe)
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
    openai: {
      open: isProviderCircuitOpen('openai'),
      consecutiveFailures: providerCircuits.get('openai')?.consecutiveFailures || 0,
    },
    custom_openai: {
      open: isProviderCircuitOpen('custom_openai'),
      consecutiveFailures: providerCircuits.get('custom_openai')?.consecutiveFailures || 0,
    },
  };
}

export function resetProviderCircuitsForTests(): void {
  providerCircuits.clear();
}
