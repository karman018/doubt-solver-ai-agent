import { GoogleGenAI, ThinkingLevel, type Content, type Part } from '@google/genai';
import { Response } from 'express';
import {
  ExplanationMode,
  type GroundingStatus,
  type MessageVisual,
  type PlatformAiSettings,
  type SourceCitation,
} from '@doubtsolver/shared';
import { buildSystemPrompt, buildContextMessages } from './prompt.builder';
import {
  buildRoutingPlan,
  getAvailableProviders,
  type DifficultyAssessment,
  type ModelCandidate,
  type QuestionDifficulty,
} from './model.router';
import {
  estimateTokenCostUsd,
  isGeminiDisabledForPilot,
  isLocalOcrOnlyPilot,
  isProviderPermittedByPolicy,
} from './provider.adapter';
import {
  recordProviderFailure,
  recordProviderSuccess,
} from './model.registry';
import { getPlatformAiSettings } from '../platform-config.service';

// ── Timeout Configuration (ms) ────────────────────────────────────────────────
export const GEMINI_CONNECT_TIMEOUT_MS = Number(process.env.GEMINI_CONNECT_TIMEOUT_MS) || 25_000;
export const GEMINI_FIRST_TOKEN_TIMEOUT_MS = Number(process.env.GEMINI_FIRST_TOKEN_TIMEOUT_MS) || 35_000;
export const GEMINI_STREAM_IDLE_TIMEOUT_MS = Number(process.env.GEMINI_STREAM_IDLE_TIMEOUT_MS) || 25_000;
export const GEMINI_HTTP_TIMEOUT_MS = Number(process.env.GEMINI_HTTP_TIMEOUT_MS) || 90_000;

export type AiErrorCategory =
  | 'connect_timeout'
  | 'first_token_timeout'
  | 'stream_idle_timeout'
  | 'client_disconnect'
  | 'persistence_error'
  | 'quota_exceeded'
  | 'invalid_model'
  | 'auth_error'
  | 'provider_error'
  | 'empty_response';

export interface StreamTimingDiagnostics {
  requestStart: string;
  provider?: string;
  model: string;
  difficulty?: QuestionDifficulty;
  reasoningEffort?: string;
  escalationReason?: string;
  promptTokens?: number;
  completionTokens?: number;
  estimatedCostUsd?: number;
  imageMs?: number;
  ragMs?: number;
  connectMs?: number;
  ttftMs?: number;
  maxChunkGapMs: number;
  totalGenerationMs: number;
  persistenceMs?: number;
  finishReason?: string;
  finalState: 'completed' | 'incomplete' | 'failed' | 'cancelled';
  errorCategory?: AiErrorCategory;
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
  imageBase64?: string;
}

export interface AIRequestOptions {
  conversationHistory: HistoryTurn[];
  newMessage: string;
  classLevel: number;
  subjectName: string;
  chapterName?: string;
  language: string;
  explanationMode: ExplanationMode;
  schoolId?: string;
  imageBase64?: string;
  ragContext?: string;
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
  referenceVisualImages?: Array<{
    visualId: string;
    label: string;
    mimeType: 'image/png';
    dataBase64: string;
  }>;
  visualUnavailableReason?: string;
  syllabusNote?: string;
  clientRequestId?: string;
  imageMs?: number;
  ragMs?: number;
  abortSignal?: AbortSignal;
  onBeforeEnd?: (result: AIResponse) => Promise<void>;
  onBeforeError?: () => Promise<void>;
}

export interface AIResponse {
  content: string;
  promptTokens: number;
  completionTokens: number;
  model: string;
  provider?: string;
  difficulty?: QuestionDifficulty;
  reasoningEffort?: string;
  estimatedCostUsd?: number;
  isEstimatedCost?: boolean;
  retryCount?: number;
  escalationReason?: string;
  isDemo: boolean;
  finishReason: string;
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
}

// ── Short-TTL Optional Response Cache (Cost Optimization) ──────────────────────

const RESPONSE_CACHE_TTL_MS = Number(process.env.AI_RESPONSE_CACHE_TTL_MS ?? 300_000);
const RESPONSE_CACHE_MAX_ENTRIES = 100;

interface CachedAnswerEntry {
  content: string;
  model: string;
  difficulty?: QuestionDifficulty;
  expiresAtMs: number;
}

const shortAnswerCache = new Map<string, CachedAnswerEntry>();

export function clearAiResponseCacheForTests(): void {
  shortAnswerCache.clear();
}

function buildResponseCacheKey(opts: AIRequestOptions): string | null {
  if (RESPONSE_CACHE_TTL_MS <= 0 || process.env.NODE_ENV === 'test') return null;
  if (opts.conversationHistory.length > 0 || opts.imageBase64 || opts.ragContext) return null;
  const prompt = (opts.newMessage || '').trim().toLowerCase();
  if (prompt.length < 6 || prompt.length > 400) return null;
  return `${opts.schoolId || 'default'}::${opts.classLevel}::${opts.subjectName}::${opts.language}::${opts.explanationMode}::${prompt}`;
}

function getCachedAnswer(key: string): CachedAnswerEntry | null {
  const hit = shortAnswerCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAtMs) {
    shortAnswerCache.delete(key);
    return null;
  }
  return hit;
}

function setCachedAnswer(key: string, entry: Omit<CachedAnswerEntry, 'expiresAtMs'>): void {
  if (shortAnswerCache.size >= RESPONSE_CACHE_MAX_ENTRIES) {
    const oldestKey = shortAnswerCache.keys().next().value;
    if (oldestKey) shortAnswerCache.delete(oldestKey);
  }
  shortAnswerCache.set(key, {
    ...entry,
    expiresAtMs: Date.now() + RESPONSE_CACHE_TTL_MS,
  });
}

// ── Image Validation ──────────────────────────────────────────────────────────

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export interface ParsedImage {
  mimeType: (typeof SUPPORTED_IMAGE_TYPES)[number];
  data: string; // raw base64 without prefix
  byteLength: number;
}

export function validateAndParseImage(imageBase64: string): ParsedImage {
  const trimmed = imageBase64.trim();
  const dataUrlMatch = trimmed.match(/^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\r\n]+)$/);

  let mimeType: string;
  let base64Data: string;

  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].toLowerCase();
    base64Data = dataUrlMatch[2].replace(/\s+/g, '');
  } else {
    throw new Error('Invalid image format. Expected a base64 data URL (JPEG, PNG, or WebP).');
  }

  if (!SUPPORTED_IMAGE_TYPES.includes(mimeType as (typeof SUPPORTED_IMAGE_TYPES)[number])) {
    throw new Error('Unsupported image type. Please upload JPEG, PNG, or WebP.');
  }

  const buffer = Buffer.from(base64Data, 'base64');
  if (buffer.length === 0) {
    throw new Error('Uploaded image is empty or corrupted.');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Image is too large. Maximum allowed size is 5MB.');
  }

  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (
    (mimeType === 'image/jpeg' && !isJpeg) ||
    (mimeType === 'image/png' && !isPng) ||
    (mimeType === 'image/webp' && !isWebp)
  ) {
    throw new Error('Image file content does not match its declared image type.');
  }

  return {
    mimeType: mimeType as (typeof SUPPORTED_IMAGE_TYPES)[number],
    data: base64Data,
    byteLength: buffer.length,
  };
}

// ── Demo content ──────────────────────────────────────────────────────────────

const DEMO_DEFAULT = `**[DEMO MODE — No Gemini API key configured]**

Add your \`GEMINI_API_KEY\` to \`apps/backend/.env\` and restart the backend for real Google Gemini AI explanations.

---

**Sample response (simulated):**

**Newton's Laws of Motion — Original Explanation**

Imagine you are sitting in a school bus. When the bus suddenly brakes, you lurch forward. That is Newton's First Law in action — your body was in motion and wanted to stay in motion.

**First Law (Law of Inertia):** An object continues in its current state (rest or uniform motion) unless an external unbalanced force acts on it.

**Formula:** $\\sum F = 0 \\Rightarrow a = 0$

---
*⚠️ Demo Mode — configure GEMINI_API_KEY for real responses*`;

const DEMO_PRACTICE = `**[DEMO MODE]** Sample practice question:

**Question (Medium):** A ball of mass 2 kg is thrown vertically upward with initial velocity 20 m/s. Find the maximum height. (Take $g = 10$ m/s²)

**--- Solution ---**

**Given:** $m = 2$ kg, $u = 20$ m/s, $g = 10$ m/s², $v = 0$ at max height

Using $v^2 = u^2 - 2gh$:
$$0 = (20)^2 - 2 \\times 10 \\times h$$
$$h = \\frac{400}{20} = 20 \\text{ m}$$

**Answer: h = 20 m**`;

const DEMO_GUJARATI = `**[DEMO MODE — કોઈ Gemini API કી સેટ કરેલી નથી]**

વાસ્તવિક AI સમજૂતી માટે \`apps/backend/.env\` માં \`GEMINI_API_KEY\` ઉમેરો.

---

**નમૂનાનો જવાબ (Simulated):**

**ન્યુટનનો ગતિનો બીજો નિયમ (Newton's Second Law):**

કોઈ પદાર્થના વેગમાન (Momentum) ના ફેરફારનો દર તેના પર લાગતા બાહ્ય અસંતુલિત બળ (Force) ના સમપ્રમાણમાં હોય છે.

**સૂત્ર:** $$F = ma$$

જ્યાં $F$ = બળ (Newton), $m$ = દળ (kg), અને $a$ = પ્રવેગ ($\\text{m/s}^2$) છે.

---
*⚠️ Demo Mode — configure GEMINI_API_KEY for real responses*`;

function getDemoContent(mode: ExplanationMode, language: string): string {
  if (language === 'gujarati' && mode !== 'practice') return DEMO_GUJARATI;
  return mode === 'practice' ? DEMO_PRACTICE : DEMO_DEFAULT;
}

// ── User-friendly error messages ──────────────────────────────────────────────

function classifyProviderError(raw: string): AiErrorCategory {
  const r = raw.toLowerCase();
  if (
    r.includes('api key not valid') ||
    r.includes('api_key_invalid') ||
    r.includes('unauthenticated') ||
    r.includes('401') ||
    r.includes('403') ||
    r.includes('permission_denied')
  ) {
    return 'auth_error';
  }
  if (r.includes('quota') || r.includes('resource_exhausted') || r.includes('429') || r.includes('rate limit')) {
    return 'quota_exceeded';
  }
  if (r.includes('503') || r.includes('unavailable') || r.includes('high demand') || r.includes('overloaded')) {
    return 'provider_error';
  }
  if (r.includes('not found') || r.includes('404') || r.includes('is not supported for generatecontent')) {
    return 'invalid_model';
  }
  if (r.includes('timeout') || r.includes('deadline_exceeded') || r.includes('etimedout')) {
    return 'connect_timeout';
  }
  return 'provider_error';
}

function friendlyError(raw: string): string {
  const r = raw.toLowerCase();
  if (r.includes('api key not valid') || r.includes('api_key_invalid') || r.includes('unauthenticated') || r.includes('401') || r.includes('403')) {
    return 'The configured GEMINI_API_KEY is invalid or lacks permission. Please verify GEMINI_API_KEY in apps/backend/.env.';
  }
  if (r.includes('quota') || r.includes('resource_exhausted') || r.includes('429') || r.includes('rate limit')) {
    return 'Gemini API rate limit or quota reached. Please wait a minute and try again.';
  }
  if (r.includes('not found') || r.includes('404') || r.includes('is not supported')) {
    return 'The configured Gemini model is unavailable or unsupported. Check GEMINI_MODEL in apps/backend/.env.';
  }
  if (r.includes('timeout') || r.includes('deadline_exceeded') || r.includes('etimedout')) {
    return 'Gemini took too long to respond. Please try again.';
  }
  if (r.includes('fetch failed') || r.includes('enotfound') || r.includes('econnreset') || r.includes('network')) {
    return 'Network error while reaching Google Gemini API. Please check internet connectivity and try again.';
  }
  if (r.includes('503') || r.includes('unavailable') || r.includes('overloaded')) {
    return 'Google Gemini is temporarily busy. Please try again in a moment.';
  }
  return 'Gemini AI service error. Please try again.';
}

function toGeminiThinkingLevel(level?: 'minimal' | 'low' | 'medium' | 'high'): ThinkingLevel | undefined {
  if (!level) return undefined;
  if (level === 'minimal') return ThinkingLevel.MINIMAL;
  if (level === 'low') return ThinkingLevel.LOW;
  if (level === 'medium') return ThinkingLevel.MEDIUM;
  if (level === 'high') return ThinkingLevel.HIGH;
  return undefined;
}

// ── SSE helpers ───────────────────────────────────────────────────────────────

export function initSseStream(res: Response): void {
  if (!res.headersSent) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
  }
}

export function writeSseEvent(res: Response, payload: Record<string, unknown>): void {
  if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export function writeSseComment(res: Response, comment = 'keepalive'): void {
  if (!res.writableEnded) res.write(`: ${comment}\n\n`);
}

export function endSseStream(
  res: Response,
  finishReason = 'STOP',
  extra?: {
    groundingStatus?: GroundingStatus;
    citations?: SourceCitation[];
    visuals?: MessageVisual[];
    clientRequestId?: string;
    replayed?: boolean;
  }
): void {
  writeSseEvent(res, { done: true, finishReason, ...extra });
  if (!res.writableEnded) res.end();
}

export function errorSseStream(
  res: Response,
  userMessage: string,
  partial = false,
  errorCategory?: AiErrorCategory
): void {
  if (!res.headersSent) {
    res.status(503).json({ success: false, error: userMessage, errorCategory });
  } else {
    writeSseEvent(res, {
      error: userMessage,
      ...(partial ? { partial: true } : {}),
      ...(errorCategory ? { errorCategory } : {}),
    });
    if (!res.writableEnded) res.end();
  }
}

function setSseHeaders(res: Response): void {
  initSseStream(res);
}

function sseWrite(res: Response, payload: Record<string, unknown>): void {
  writeSseEvent(res, payload);
}

function sseEnd(
  res: Response,
  finishReason = 'STOP',
  extra?: {
    groundingStatus?: GroundingStatus;
    citations?: SourceCitation[];
    visuals?: MessageVisual[];
    clientRequestId?: string;
  }
): void {
  endSseStream(res, finishReason, extra);
}

function buildVisualGuidesFromOpts(opts: AIRequestOptions) {
  if (!opts.visuals || opts.visuals.length === 0) return undefined;
  const attachedIds = new Set((opts.referenceVisualImages || []).map((r) => r.visualId));
  return opts.visuals.map((v) => ({
    id: v.id,
    title: v.title,
    kind: v.kind,
    sourceTitle: v.sourceTitle,
    pageNumber: v.pageNumber,
    caption: v.caption,
    hasAttachedImage: attachedIds.has(v.id),
  }));
}

function sseError(
  res: Response,
  userMessage: string,
  partial = false,
  errorCategory?: AiErrorCategory
): void {
  errorSseStream(res, userMessage, partial, errorCategory);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function nextWithTimeout<T>(
  iterator: AsyncIterator<T>,
  timeoutMs: number,
  timeoutCode: 'first_token_timeout' | 'stream_idle_timeout',
  abortController: AbortController
): Promise<IteratorResult<T>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abortController.abort();
          reject(new Error(timeoutCode));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function logDiagnostics(diag: StreamTimingDiagnostics): void {
  console.info('[AI Diagnostics]', JSON.stringify(diag));
}

export class StreamAttemptError extends Error {
  constructor(
    message: string,
    public readonly startedStreaming: boolean,
    public readonly retryable: boolean,
    public readonly userFacingMessage: string,
    public readonly category?: AiErrorCategory
  ) {
    super(message);
  }
}

function buildGeminiContents(params: {
  history: HistoryTurn[];
  userText: string;
  parsedImage: ParsedImage | null;
  referenceVisualImages?: AIRequestOptions['referenceVisualImages'];
}): Content[] {
  const contents: Content[] = [];
  for (const turn of params.history) {
    const parts: Part[] = [];
    if (turn.role === 'user' && turn.imageBase64) {
      try {
        const img = validateAndParseImage(turn.imageBase64);
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      } catch {
        // Ignore corrupt historical image attachment
      }
    }
    if (turn.content?.trim()) {
      parts.push({ text: turn.content });
    }
    if (parts.length > 0) {
      contents.push({
        role: turn.role === 'assistant' ? 'model' : 'user',
        parts,
      });
    }
  }

  const currentParts: Part[] = [];
  if (params.referenceVisualImages && params.referenceVisualImages.length > 0) {
    for (const refImg of params.referenceVisualImages) {
      currentParts.push({
        text: `[SYSTEM-ATTACHED SCHOOL DOCUMENT REFERENCE FIGURE ${refImg.visualId} | Source: ${refImg.label}. Cite inline using [[visual:${refImg.visualId}]] if relevant. NEVER say the student uploaded this figure.]`,
      });
      currentParts.push({
        inlineData: { mimeType: refImg.mimeType, data: refImg.dataBase64 },
      });
    }
  }

  if (params.parsedImage) {
    currentParts.push({
      inlineData: { mimeType: params.parsedImage.mimeType, data: params.parsedImage.data },
    });
  }
  currentParts.push({ text: params.userText });
  contents.push({ role: 'user', parts: currentParts });
  return contents;
}

export class AIService {
  constructor() {
    const providers = getAvailableProviders();
    const geminiDisabled = isGeminiDisabledForPilot();

    if (providers.gemini && !geminiDisabled) {
      console.log('[AI] Provider configured: Google Gemini (@google/genai)');
      console.log('[AI] Gemini Model:', process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite');
    } else if (providers.gemini && geminiDisabled) {
      console.warn('[AI] GEMINI_API_KEY is present in env but disabled by PILOT_GEMINI_DISABLED=true.');
    } else {
      console.warn(
        '[AI] No GEMINI_API_KEY configured — running in Demo Mode. Add GEMINI_API_KEY to apps/backend/.env for real Gemini answers.'
      );
    }
  }

  protected createGeminiClient(): GoogleGenAI {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is missing.');
    }
    return new GoogleGenAI({ apiKey });
  }

  get isDemo(): boolean {
    if ((process.env.AI_PROVIDER || '').toLowerCase() === 'demo') return true;
    const p = getAvailableProviders();
    const geminiAllowed = !isGeminiDisabledForPilot() && isProviderPermittedByPolicy('gemini');
    return !(geminiAllowed && p.gemini);
  }

  async streamResponse(opts: AIRequestOptions, res: Response): Promise<AIResponse> {
    const platformSettings = await getPlatformAiSettings();
    if (platformSettings.aiKillSwitchEnabled) {
      errorSseStream(
        res,
        'AI tutoring is temporarily paused by the administrator. Please try again shortly.',
        false,
        'provider_error'
      );
      throw new Error('AI kill switch active');
    }

    const providers = getAvailableProviders();
    const geminiDisabled = isGeminiDisabledForPilot(platformSettings);
    const hasGeminiLive = Boolean(
      !geminiDisabled && providers.gemini && isProviderPermittedByPolicy('gemini', platformSettings)
    );

    if (!hasGeminiLive) {
      if ((process.env.REQUIRE_LIVE_AI || '').toLowerCase() === 'true') {
        const msg =
          'GEMINI_API_KEY is not configured on the backend. Add GEMINI_API_KEY to apps/backend/.env to enable live AI answers.';
        errorSseStream(res, msg, false, 'auth_error');
        throw new Error(msg);
      }
      return this.streamDemo(opts, res);
    }

    if ((process.env.AI_PROVIDER || '').toLowerCase() === 'demo') {
      return this.streamDemo(opts, res);
    }

    let parsedImage: ParsedImage | null = null;
    if (opts.imageBase64) {
      parsedImage = validateAndParseImage(opts.imageBase64);
    }

    // Check short-TTL response cache for text-only stateless doubts (avoids duplicate API calls)
    const cacheKey = buildResponseCacheKey(opts);
    if (cacheKey) {
      const cached = getCachedAnswer(cacheKey);
      if (cached) {
        const cachedResp: AIResponse = {
          content: cached.content,
          promptTokens: 0,
          completionTokens: 0,
          model: cached.model,
          provider: 'gemini',
          difficulty: cached.difficulty,
          estimatedCostUsd: 0,
          isEstimatedCost: true,
          retryCount: 0,
          isDemo: false,
          finishReason: 'STOP',
          groundingStatus: opts.groundingStatus,
          citations: opts.citations,
          visuals: opts.visuals,
        };
        setSseHeaders(res);
        sseWrite(res, { status: 'streaming' });
        sseWrite(res, { delta: cached.content });
        if (opts.onBeforeEnd) {
          sseWrite(res, { status: 'saving' });
          await opts.onBeforeEnd(cachedResp);
        }
        sseEnd(res, 'STOP', {
          groundingStatus: opts.groundingStatus,
          citations: opts.citations,
          visuals: opts.visuals,
          clientRequestId: opts.clientRequestId,
        });
        return cachedResp;
      }
    }

    const hasAnyImage =
      Boolean(parsedImage) || opts.conversationHistory.some((m) => Boolean(m.imageBase64));

    const plan = buildRoutingPlan(
      {
        newMessage: opts.newMessage,
        explanationMode: opts.explanationMode,
        subjectName: opts.subjectName,
        classLevel: opts.classLevel,
        hasImage: hasAnyImage,
        language: opts.language,
        historyCount: opts.conversationHistory.length,
      },
      {
        activeModel: platformSettings.activeModel,
        fallbackEnabled: platformSettings.fallbackEnabled,
        fallbackModel: platformSettings.fallbackModel,
        pilotGeminiDisabled: geminiDisabled,
      }
    );

    if (plan.candidates.length === 0) {
      if (process.env.NODE_ENV !== 'test' || process.env.REQUIRE_LIVE_AI === 'true') {
        const msg = 'No live Gemini model candidate is available (check GEMINI_API_KEY and circuit status).';
        errorSseStream(res, msg, false, 'provider_error');
        throw new Error(msg);
      }
      return this.streamDemo(opts, res);
    }

    setSseHeaders(res);
    sseWrite(res, { status: 'waiting' });

    let retryCount = 0;
    let escalationReason = plan.escalationReason;

    for (let idx = 0; idx < plan.candidates.length; idx++) {
      const candidate = plan.candidates[idx];

      try {
        const resObj = await this.streamGeminiAttempt(
          opts,
          res,
          parsedImage,
          candidate,
          plan.assessment,
          platformSettings,
          escalationReason,
          retryCount
        );
        recordProviderSuccess('gemini');
        if (cacheKey && resObj.finishReason === 'STOP' && resObj.content.trim().length > 0) {
          setCachedAnswer(cacheKey, {
            content: resObj.content,
            model: resObj.model,
            difficulty: resObj.difficulty,
          });
        }
        return resObj;
      } catch (err) {
        if (err instanceof StreamAttemptError) {
          if (
            err.category === 'provider_error' ||
            err.category === 'connect_timeout' ||
            err.category === 'first_token_timeout' ||
            err.category === 'stream_idle_timeout'
          ) {
            recordProviderFailure('gemini');
          }

          // Bounded single retry only for non-auth, non-quota pre-stream transient errors
          const canRetryNext =
            err.retryable &&
            retryCount < 1 &&
            idx + 1 < plan.candidates.length &&
            err.category !== 'auth_error' &&
            err.category !== 'quota_exceeded' &&
            !res.writableEnded;

          if (canRetryNext) {
            retryCount += 1;
            escalationReason = `fallback_due_to_${err.category || 'error'}`;
            console.warn(
              `[Gemini Router] Falling back from ${candidate.model} (${err.category || 'error'}) to ${plan.candidates[idx + 1].model}`
            );
            continue;
          }

          if (err.category !== 'client_disconnect' && !res.writableEnded) {
            if (opts.onBeforeError) {
              try {
                await opts.onBeforeError();
              } catch { /* non-fatal */ }
            }
            sseError(res, err.userFacingMessage, err.startedStreaming, err.category);
          }
          throw new Error(err.userFacingMessage);
        }

        const msg = err instanceof Error ? err.message : 'Gemini AI service error. Please try again.';
        if (!res.writableEnded) {
          if (opts.onBeforeError) {
            try {
              await opts.onBeforeError();
            } catch { /* non-fatal */ }
          }
          sseError(res, msg, false);
        }
        throw new Error(msg);
      }
    }

    const fallbackExhaustedMsg = 'Google Gemini failed to respond. Please try again.';
    if (!res.writableEnded) {
      if (opts.onBeforeError) {
        try {
          await opts.onBeforeError();
        } catch { /* non-fatal */ }
      }
      sseError(res, fallbackExhaustedMsg, false, 'provider_error');
    }
    throw new Error(fallbackExhaustedMsg);
  }

  // ── Demo ──────────────────────────────────────────────────────────────────

  private async streamDemo(opts: AIRequestOptions, res: Response): Promise<AIResponse> {
    const content = getDemoContent(opts.explanationMode, opts.language);
    const result: AIResponse = {
      content,
      promptTokens: 0,
      completionTokens: 0,
      model: 'demo',
      isDemo: true,
      finishReason: 'STOP',
      groundingStatus: opts.groundingStatus,
      citations: opts.citations,
      visuals: opts.visuals,
    };
    setSseHeaders(res);
    sseWrite(res, { status: 'streaming' });
    const words = content.split(' ');
    for (let i = 0; i < words.length; i += 3) {
      if (res.writableEnded) break;
      sseWrite(res, { delta: words.slice(i, i + 3).join(' ') + ' ' });
      await sleep(25);
    }
    if (opts.onBeforeEnd) {
      sseWrite(res, { status: 'saving' });
      await opts.onBeforeEnd(result);
    }
    sseEnd(res, 'STOP', {
      groundingStatus: opts.groundingStatus,
      citations: opts.citations,
      visuals: opts.visuals,
      clientRequestId: opts.clientRequestId,
    });
    return result;
  }

  // ── Google Gemini Streaming Attempt ───────────────────────────────────────

  protected async streamGeminiAttempt(
    opts: AIRequestOptions,
    res: Response,
    parsedImage: ParsedImage | null,
    candidate: ModelCandidate,
    assessment: DifficultyAssessment,
    platformSettings: PlatformAiSettings,
    escalationReason?: string,
    retryCount = 0
  ): Promise<AIResponse> {
    const ai = this.createGeminiClient();
    const systemPrompt = buildSystemPrompt({
      classLevel: opts.classLevel,
      subjectName: opts.subjectName,
      chapterName: opts.chapterName,
      language: opts.language,
      explanationMode: opts.explanationMode,
      globalSystemInstructions: platformSettings.globalSystemInstructions,
      ragContext: opts.ragContext,
      groundingStatus: opts.groundingStatus,
      syllabusNote: opts.syllabusNote,
      hasImage: !!parsedImage || opts.conversationHistory.some((m) => !!m.imageBase64),
      visualGuides: buildVisualGuidesFromOpts(opts),
      visualUnavailableReason: opts.visualUnavailableReason,
    });

    const contextHistory = buildContextMessages(opts.conversationHistory) as HistoryTurn[];
    const model = candidate.model;
    const userText =
      opts.newMessage?.trim() ||
      (parsedImage
        ? 'Please read this uploaded question image carefully and solve it step-by-step. If any part of the photo is blurry or unreadable, explicitly mention which part is unclear instead of guessing.'
        : 'Please help me.');

    const contents = buildGeminiContents({
      history: contextHistory,
      userText,
      parsedImage,
      referenceVisualImages: opts.referenceVisualImages,
    });

    const reqStartMs = Date.now();
    const diag: StreamTimingDiagnostics = {
      requestStart: new Date(reqStartMs).toISOString(),
      provider: 'gemini',
      model,
      difficulty: assessment.difficulty,
      reasoningEffort: candidate.thinkingLevel,
      escalationReason,
      imageMs: opts.imageMs,
      ragMs: opts.ragMs,
      maxChunkGapMs: 0,
      totalGenerationMs: 0,
      finalState: 'failed',
    };

    let fullContent = '';
    let promptTokens = 0;
    let cachedPromptTokens = 0;
    let completionTokens = 0;
    let finishReason = 'STOP';
    let receivedFirstDelta = false;
    let clientDisconnected = Boolean(opts.abortSignal?.aborted);
    const abortController = new AbortController();

    const onExternalAbort = () => {
      clientDisconnected = true;
      abortController.abort();
    };
    opts.abortSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const onClose = () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        abortController.abort();
      }
    };
    res.on('close', onClose);

    try {
      const thinkingLevel = /^gemini-3/i.test(model)
        ? toGeminiThinkingLevel(candidate.thinkingLevel)
        : undefined;
      const maxOutputTokens = Math.min(
        candidate.maxOutputTokensOverride ?? platformSettings.maxOutputTokens ?? 2048,
        2048
      );

      let connectTimer: ReturnType<typeof setTimeout> | null = null;
      const stream = await Promise.race([
        ai.models.generateContentStream({
          model,
          contents,
          config: {
            systemInstruction: systemPrompt,
            temperature: platformSettings.temperature ?? 0.35,
            maxOutputTokens,
            abortSignal: abortController.signal,
            httpOptions: {
              timeout: platformSettings.httpTimeoutMs || GEMINI_HTTP_TIMEOUT_MS,
            },
            ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
          },
        }),
        new Promise<never>((_, reject) => {
          connectTimer = setTimeout(() => {
            abortController.abort();
            reject(new Error('connect_timeout'));
          }, platformSettings.connectTimeoutMs || GEMINI_CONNECT_TIMEOUT_MS);
        }),
      ]).finally(() => {
        if (connectTimer !== null) clearTimeout(connectTimer);
      });

      diag.connectMs = Date.now() - reqStartMs;
      const iterator = stream[Symbol.asyncIterator]();
      let lastChunkMs = Date.now();

      while (true) {
        if (clientDisconnected || res.writableEnded) {
          throw new Error('client_disconnect');
        }

        const timeoutMs = receivedFirstDelta
          ? platformSettings.streamIdleTimeoutMs || GEMINI_STREAM_IDLE_TIMEOUT_MS
          : platformSettings.firstTokenTimeoutMs || GEMINI_FIRST_TOKEN_TIMEOUT_MS;
        const timeoutCode = receivedFirstDelta ? 'stream_idle_timeout' : 'first_token_timeout';

        const step = await nextWithTimeout(iterator, timeoutMs, timeoutCode, abortController);
        if (step.done) break;

        if (clientDisconnected || res.writableEnded) {
          throw new Error('client_disconnect');
        }

        const chunk = step.value;
        const delta = chunk.text ?? '';
        const now = Date.now();
        if (delta) {
          fullContent += delta;
          if (!receivedFirstDelta) {
            receivedFirstDelta = true;
            diag.ttftMs = now - reqStartMs;
            sseWrite(res, { status: 'streaming' });
          } else {
            diag.maxChunkGapMs = Math.max(diag.maxChunkGapMs, now - lastChunkMs);
          }
          sseWrite(res, { delta });
          lastChunkMs = now;
        }

        const rawFinish = chunk.candidates?.[0]?.finishReason;
        if (rawFinish) {
          finishReason = String(rawFinish).toUpperCase();
        }
        if (chunk.usageMetadata) {
          promptTokens = chunk.usageMetadata.promptTokenCount ?? promptTokens;
          cachedPromptTokens = chunk.usageMetadata.cachedContentTokenCount ?? cachedPromptTokens;
          completionTokens = chunk.usageMetadata.candidatesTokenCount ?? completionTokens;
        }
      }

      diag.totalGenerationMs = Date.now() - reqStartMs;
      diag.finishReason = finishReason;

      if (fullContent.trim().length === 0) {
        diag.errorCategory = 'empty_response';
        diag.finalState = 'failed';
        logDiagnostics(diag);
        const emptyMsg =
          finishReason === 'SAFETY'
            ? 'The AI could not answer this request due to content safety rules. Please rephrase your science question.'
            : 'The AI returned an empty response. Please try again.';
        throw new StreamAttemptError(
          emptyMsg,
          false,
          finishReason !== 'SAFETY',
          emptyMsg,
          'empty_response'
        );
      }

      if (finishReason === 'MAX_TOKENS') {
        const notice =
          '\n\n---\n*The response reached the length limit. Click "Continue Answer" or ask a follow-up question.*';
        fullContent += notice;
        sseWrite(res, { delta: notice });
      }

      const estimatedCostUsd = estimateTokenCostUsd({
        model,
        provider: 'gemini',
        promptTokens,
        cachedPromptTokens,
        completionTokens,
      });
      diag.promptTokens = promptTokens;
      diag.completionTokens = completionTokens;
      diag.estimatedCostUsd = estimatedCostUsd;

      const aiResponse: AIResponse = {
        content: fullContent,
        promptTokens,
        completionTokens,
        model,
        provider: 'gemini',
        difficulty: assessment.difficulty,
        reasoningEffort: candidate.thinkingLevel,
        estimatedCostUsd,
        isEstimatedCost: true,
        retryCount,
        escalationReason,
        isDemo: false,
        finishReason,
        groundingStatus: opts.groundingStatus,
        citations: opts.citations,
        visuals: opts.visuals,
      };

      if (opts.onBeforeEnd) {
        sseWrite(res, { status: 'saving' });
        const persistStart = Date.now();
        try {
          await opts.onBeforeEnd(aiResponse);
          diag.persistenceMs = Date.now() - persistStart;
        } catch (persistErr) {
          diag.persistenceMs = Date.now() - persistStart;
          diag.errorCategory = 'persistence_error';
          diag.finalState = 'failed';
          logDiagnostics(diag);
          console.error(
            '[Persistence error]',
            persistErr instanceof Error ? persistErr.message.substring(0, 200) : 'DB error'
          );
          const saveFailMsg = 'Response was generated but could not be saved. Please retry.';
          throw new StreamAttemptError(saveFailMsg, true, false, saveFailMsg, 'persistence_error');
        }
      }

      diag.finalState = finishReason === 'STOP' ? 'completed' : 'incomplete';
      logDiagnostics(diag);
      sseEnd(res, finishReason, {
        groundingStatus: opts.groundingStatus,
        citations: opts.citations,
        visuals: opts.visuals,
        clientRequestId: opts.clientRequestId,
      });
      return aiResponse;
    } catch (err) {
      if (err instanceof StreamAttemptError) throw err;

      const rawMessage = err instanceof Error ? err.message : String(err);
      diag.totalGenerationMs = Date.now() - reqStartMs;
      diag.finishReason = finishReason;

      if (rawMessage === 'client_disconnect' || clientDisconnected) {
        diag.errorCategory = 'client_disconnect';
        diag.finalState = 'cancelled';
        logDiagnostics(diag);
        throw new StreamAttemptError(
          'Request cancelled.',
          receivedFirstDelta,
          false,
          'Request cancelled.',
          'client_disconnect'
        );
      }

      diag.errorCategory =
        rawMessage === 'connect_timeout' ||
        rawMessage === 'first_token_timeout' ||
        rawMessage === 'stream_idle_timeout'
          ? rawMessage
          : classifyProviderError(rawMessage);
      diag.finalState = 'failed';
      logDiagnostics(diag);
      console.error('[gemini error]', diag.errorCategory, rawMessage.substring(0, 200));

      const userMsg =
        rawMessage === 'connect_timeout' ||
        rawMessage === 'first_token_timeout' ||
        rawMessage === 'stream_idle_timeout'
          ? 'The AI took too long to respond. Please try again.'
          : friendlyError(rawMessage);

      throw new StreamAttemptError(
        rawMessage,
        receivedFirstDelta,
        !receivedFirstDelta &&
          !clientDisconnected &&
          !res.writableEnded &&
          diag.errorCategory !== 'auth_error' &&
          diag.errorCategory !== 'quota_exceeded',
        userMsg,
        diag.errorCategory
      );
    } finally {
      opts.abortSignal?.removeEventListener('abort', onExternalAbort);
      res.off('close', onClose);
    }
  }

  // ── Gemini Multimodal Image Extraction (for RAG + Unreadable Guard) ───────

  async interpretImageQuestion(
    parsedImage: ParsedImage,
    userPrompt: string,
    subjectName: string,
    classLevel: number,
    externalSignal?: AbortSignal
  ): Promise<string | null> {
    const providers = getAvailableProviders();
    const platformSettings = await getPlatformAiSettings();
    if (
      !providers.gemini ||
      isGeminiDisabledForPilot(platformSettings) ||
      isLocalOcrOnlyPilot(platformSettings) ||
      !isProviderPermittedByPolicy('gemini', platformSettings)
    ) {
      return null;
    }

    const promptText =
      `Transcribe ONLY the clearly visible question text, equations, units, and scientific topic keywords ` +
      `from this Class ${classLevel} ${subjectName} image` +
      `${userPrompt ? ` (student note: "${userPrompt.slice(0, 200)}")` : ''}. ` +
      `Do NOT solve it and do NOT guess unreadable characters. If the photo is too blurry, blank, or non-academic, reply UNREADABLE.`;

    const controller = new AbortController();
    const onExtAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExtAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 15_000);

    try {
      const ai = this.createGeminiClient();
      const model =
        process.env.GEMINI_MODEL?.trim() || platformSettings.activeModel || 'gemini-3.5-flash-lite';
      const response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: parsedImage.mimeType, data: parsedImage.data } },
              { text: promptText },
            ],
          },
        ],
        config: {
          temperature: 0.1,
          maxOutputTokens: 250,
          abortSignal: controller.signal,
          httpOptions: { timeout: 15_000 },
        },
      });
      const text = (response.text || '').trim();
      if (text && !/^unreadable\b/i.test(text)) {
        return text;
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExtAbort);
    }
  }

  async generateNonStreaming(
    opts: Omit<AIRequestOptions, 'imageBase64' | 'onBeforeEnd'> & { maxTokens?: number }
  ): Promise<string> {
    if (this.isDemo) {
      return '[DEMO] Add GEMINI_API_KEY to apps/backend/.env for real Google Gemini AI responses.';
    }

    const systemPrompt = buildSystemPrompt({
      classLevel: opts.classLevel,
      subjectName: opts.subjectName,
      chapterName: opts.chapterName,
      language: opts.language,
      explanationMode: opts.explanationMode,
      ragContext: opts.ragContext,
      groundingStatus: opts.groundingStatus,
      syllabusNote: opts.syllabusNote,
    });

    const plan = buildRoutingPlan({
      newMessage: opts.newMessage,
      explanationMode: opts.explanationMode,
      subjectName: opts.subjectName,
      classLevel: opts.classLevel,
      hasImage: false,
      language: opts.language,
      historyCount: opts.conversationHistory.length,
    });

    const ai = this.createGeminiClient();
    const contents = buildGeminiContents({
      history: opts.conversationHistory,
      userText: opts.newMessage,
      parsedImage: null,
    });

    for (const candidate of plan.candidates) {
      try {
        const response = await ai.models.generateContent({
          model: candidate.model,
          contents,
          config: {
            systemInstruction: systemPrompt,
            temperature: 0.4,
            maxOutputTokens: Math.min(opts.maxTokens ?? 1500, 2048),
            httpOptions: { timeout: GEMINI_HTTP_TIMEOUT_MS },
          },
        });
        const text = (response.text || '').trim();
        if (text) return text;
      } catch {
        continue;
      }
    }

    return '';
  }
}

export const aiService = new AIService();
