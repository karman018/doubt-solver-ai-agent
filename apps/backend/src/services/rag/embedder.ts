import { isConfiguredApiKey } from '../ai/model.router';
import {
  createOpenAICompatibleClient,
  isProviderPermittedByPolicy,
} from '../ai/provider.adapter';

export const EMBEDDING_DIM = 768;
export const LEGACY_GEMINI_EMBEDDING_SPACE_KEY = 'gemini:gemini-embedding-001:768';

export type EmbeddingProvider = 'openai' | 'custom_openai' | 'local';

export interface EmbeddingMetadata {
  provider: EmbeddingProvider;
  model: string;
  dimensions: number;
  isDenseNeural: boolean;
  vectorSpaceKey: string;
}

export function isDenseNeuralEmbeddingProvider(provider: string): boolean {
  return provider === 'openai' || provider === 'custom_openai';
}

export function getConfiguredEmbeddingProvider(): EmbeddingProvider {
  const explicit = (process.env.EMBEDDING_PROVIDER || '').toLowerCase();
  if (explicit === 'local') return 'local';

  const hasOpenAI =
    isConfiguredApiKey(process.env.OPENAI_API_KEY) && isProviderPermittedByPolicy('openai');
  const hasCustom =
    isConfiguredApiKey(process.env.CUSTOM_LLM_API_KEY) &&
    isConfiguredApiKey(process.env.CUSTOM_LLM_BASE_URL) &&
    isConfiguredApiKey(process.env.CUSTOM_EMBEDDING_MODEL) &&
    isProviderPermittedByPolicy('custom_openai');

  if (explicit === 'openai' && hasOpenAI) return 'openai';
  if (explicit === 'custom_openai' && hasCustom) return 'custom_openai';

  if (process.env.NODE_ENV !== 'test') {
    const preferredAi = (process.env.AI_PROVIDER || '').toLowerCase();
    if (preferredAi === 'openai' && hasOpenAI) return 'openai';
    if (preferredAi === 'custom_openai' && hasCustom) return 'custom_openai';
    if (hasOpenAI) return 'openai';
    if (hasCustom) return 'custom_openai';
  }
  return 'local';
}

export function getConfiguredEmbeddingMetadata(): EmbeddingMetadata {
  const provider = getConfiguredEmbeddingProvider();
  const model =
    provider === 'openai'
      ? process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small'
      : provider === 'custom_openai'
        ? process.env.CUSTOM_EMBEDDING_MODEL || 'text-embedding-3-small'
        : 'local-fnv1a-hash';
  return {
    provider,
    model,
    dimensions: EMBEDDING_DIM,
    isDenseNeural: isDenseNeuralEmbeddingProvider(provider),
    vectorSpaceKey: `${provider}:${model}:${EMBEDDING_DIM}`,
  };
}

/**
 * Vectors from distinct neural providers/models occupy incompatible latent spaces
 * even when truncated/projected to identical 768 dimensionality. Re-embedding is mandatory
 * before switching query providers over previously indexed chunks.
 */
export function areEmbeddingSpacesCompatible(
  indexedSpaceKey: string | undefined | null,
  querySpaceKey: string
): boolean {
  if (!indexedSpaceKey) return false;
  return indexedSpaceKey.trim().toLowerCase() === querySpaceKey.trim().toLowerCase();
}

/**
 * Deterministic 768-dim local feature-hash embedding used ONLY when
 * offline/test/demo mode has no live embedding API available.
 */
export function localDeterministicEmbed(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIM).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\u0a80-\u0aff\u0900-\u097f\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % EMBEDDING_DIM;
    vec[idx] += 1;
  }

  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  }
  return vec;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRetryDelayMs(err: unknown, attempt: number): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const isRateLimited =
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('quota exceeded') ||
    msg.toLowerCase().includes('rate limit');

  if (!isRateLimited) return null;

  if (process.env.NODE_ENV === 'test') return 25;

  const secMatch = msg.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  if (secMatch) {
    const parsedMs = Math.ceil(Number(secMatch[1]) * 1000) + 500;
    return Math.min(Math.max(parsedMs, 3000), 65_000);
  }
  return Math.min(12_000 * (attempt + 1), 60_000);
}

async function callOpenAIEmbedWithRetry(
  provider: 'openai' | 'custom_openai',
  model: string,
  inputs: string[]
): Promise<number[][]> {
  const maxAttempts = 4;
  const client = createOpenAICompatibleClient(provider, 30_000);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await client.embeddings.create({
        model,
        input: inputs,
        dimensions: EMBEDDING_DIM,
      });
      const data = Array.isArray(res?.data) ? res.data : [];
      if (data.length !== inputs.length) {
        throw new Error(`OpenAI embedding API returned ${data.length} vectors for ${inputs.length} inputs`);
      }
      return data
        .sort((a: { index: number }, b: { index: number }) => a.index - b.index)
        .map((item: { embedding: number[] }) => {
          if (!Array.isArray(item.embedding) || item.embedding.length !== EMBEDDING_DIM) {
            throw new Error(`Embedding vector dimensionality mismatch (expected ${EMBEDDING_DIM})`);
          }
          return item.embedding;
        });
    } catch (err) {
      const delayMs = extractRetryDelayMs(err, attempt);
      if (delayMs !== null && attempt < maxAttempts - 1) {
        await sleep(delayMs);
        continue;
      }
      throw err;
    }
  }
  throw new Error('OpenAI embedding exhausted retries');
}

export async function embedText(text: string): Promise<{ vector: number[]; provider: EmbeddingProvider }> {
  const meta = getConfiguredEmbeddingMetadata();
  if (meta.provider === 'openai' || meta.provider === 'custom_openai') {
    const [vector] = await callOpenAIEmbedWithRetry(meta.provider, meta.model, [text]);
    return { vector, provider: meta.provider };
  }

  return { vector: localDeterministicEmbed(text), provider: 'local' };
}

export const MAX_LIVE_EMBED_CHUNKS_PER_DOC =
  Number(process.env.MAX_LIVE_EMBED_CHUNKS_PER_DOC) || 400;

export async function embedBatch(
  texts: string[]
): Promise<{ vectors: number[][]; provider: EmbeddingProvider }> {
  if (texts.length === 0) {
    return { vectors: [], provider: getConfiguredEmbeddingProvider() };
  }

  const meta = getConfiguredEmbeddingMetadata();
  if (meta.provider === 'openai' || meta.provider === 'custom_openai') {
    if (texts.length > MAX_LIVE_EMBED_CHUNKS_PER_DOC) {
      throw new Error(
        `Document produces ${texts.length} chunks, which exceeds the single-upload embedding budget (${MAX_LIVE_EMBED_CHUNKS_PER_DOC} chunks). Split large textbooks by chapter before indexing.`
      );
    }
    const BATCH_SIZE = 50;
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const slice = texts.slice(i, i + BATCH_SIZE);
      const batchVecs = await callOpenAIEmbedWithRetry(meta.provider, meta.model, slice);
      vectors.push(...batchVecs);
    }
    return { vectors, provider: meta.provider };
  }

  return {
    vectors: texts.map((t) => localDeterministicEmbed(t)),
    provider: 'local',
  };
}
