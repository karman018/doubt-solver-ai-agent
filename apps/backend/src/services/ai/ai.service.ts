import { Response } from 'express';
import {
  ExplanationMode,
  type GroundingStatus,
  type MessageVisual,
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
  buildOpenAIChatParams,
  buildOpenAIMultimodalUserContent,
  createOpenAICompatibleClient,
  estimateTokenCostUsd,
  isGeminiDisabledForPilot,
  isLocalOcrOnlyPilot,
  isProviderPermittedByPolicy,
  screenPromptForMinorSafety,
} from './provider.adapter';
import {
  recordProviderFailure,
  recordProviderSuccess,
} from './model.registry';
import {
  getPlatformAiSettings,
  recordProviderErrorEvent,
} from '../platform-config.service';
import type { PlatformAiSettings } from '@doubtsolver/shared';

// ── Timeout Configuration (ms) ────────────────────────────────────────────────
// Separated by phase so slow first-token thinking and long legitimate streams
// are handled differently from stalled or hung connections:
// - Connect timeout (25s): opening the Gemini HTTP stream.
// - First-token timeout (35s): waiting for the first text chunk (covers image
//   upload parsing + initial model reasoning on Free Tier).
// - Stream idle timeout (25s): max silent gap between consecutive chunks; allows
//   long explanations (60s+) to finish while catching stalled streams quickly.
// - SDK HTTP timeout (90s): upper transport bound per request.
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
  /** 'STOP' = complete, 'MAX_TOKENS' = truncated by token limit, 'RECITATION' = safety filter, etc. */
  finishReason: string;
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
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

  // Verify magic bytes match declared MIME type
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

const DEMO_DEFAULT = `**[DEMO MODE — No AI API key configured]**

Add your \`OPENAI_API_KEY\` (or \`CUSTOM_LLM_API_KEY\`) to \`apps/backend/.env\` and restart the backend for real AI explanations.

---

**Sample response (simulated):**

**Newton's Laws of Motion — Original Explanation**

Imagine you are sitting in a school bus. When the bus suddenly brakes, you lurch forward. That is Newton's First Law in action — your body was in motion and wanted to stay in motion.

**First Law (Law of Inertia):** An object continues in its current state (rest or uniform motion) unless an external unbalanced force acts on it.

**Formula:** $\\sum F = 0 \\Rightarrow a = 0$

---
*⚠️ Demo Mode — configure OPENAI_API_KEY for real responses*`;

const DEMO_PRACTICE = `**[DEMO MODE]** Sample practice question:

**Question (Medium):** A ball of mass 2 kg is thrown vertically upward with initial velocity 20 m/s. Find the maximum height. (Take $g = 10$ m/s²)

**--- Solution ---**

**Given:** $m = 2$ kg, $u = 20$ m/s, $g = 10$ m/s², $v = 0$ at max height

Using $v^2 = u^2 - 2gh$:
$$0 = (20)^2 - 2 \\times 10 \\times h$$
$$h = \\frac{400}{20} = 20 \\text{ m}$$

**Answer: h = 20 m**`;

const DEMO_GUJARATI = `**[DEMO MODE — કોઈ AI API કી સેટ કરેલી નથી]**

વાસ્તવિક AI સમજૂતી માટે \`apps/backend/.env\` માં \`OPENAI_API_KEY\` ઉમેરો.

---

**નમૂનાનો જવાબ (Simulated):**

**ન્યુટનનો ગતિનો બીજો નિયમ (Newton's Second Law):**

કોઈ પદાર્થના વેગમાન (Momentum) ના ફેરફારનો દર તેના પર લાગતા બાહ્ય અસંતુલિત બળ (Force) ના સમપ્રમાણમાં હોય છે.

**સૂત્ર:** $$F = ma$$

જ્યાં $F$ = બળ (Newton), $m$ = દળ (kg), અને $a$ = પ્રવેગ ($\\text{m/s}^2$) છે.

---
*⚠️ Demo Mode — configure OPENAI_API_KEY for real responses*`;

function getDemoContent(mode: ExplanationMode, language: string): string {
  if (language === 'gujarati' && mode !== 'practice') return DEMO_GUJARATI;
  return mode === 'practice' ? DEMO_PRACTICE : DEMO_DEFAULT;
}

// ── User-friendly error messages ──────────────────────────────────────────────

function classifyProviderError(raw: string): AiErrorCategory {
  const r = raw.toLowerCase();
  if (r.includes('api key not valid') || r.includes('unauthenticated') || r.includes('401') || r.includes('access_token_type_unsupported')) {
    return 'auth_error';
  }
  if (r.includes('quota') || r.includes('resource_exhausted') || r.includes('429')) {
    return 'quota_exceeded';
  }
  if (r.includes('503') || r.includes('unavailable') || r.includes('high demand') || r.includes('overloaded')) {
    return 'provider_error';
  }
  if (r.includes('not found') || r.includes('404') || r.includes('is not supported for generatecontent')) {
    return 'invalid_model';
  }
  return 'provider_error';
}

function friendlyError(raw: string): string {
  const r = raw.toLowerCase();
  if (r.includes('api key not valid') || r.includes('unauthenticated') || r.includes('401')) {
    return 'The AI service is not configured correctly. Please contact your teacher.';
  }
  if (r.includes('access_token_type_unsupported')) {
    return 'The AI service key is not supported. Please contact your teacher.';
  }
  if (r.includes('quota') || r.includes('resource_exhausted') || r.includes('429')) {
    return 'AI usage limit reached. Please wait a few minutes and try again.';
  }
  if (r.includes('not found') || r.includes('404')) {
    return 'The AI model is currently unavailable. Please contact your teacher.';
  }
  if (r.includes('timeout') || r.includes('deadline_exceeded')) {
    return 'The AI took too long to respond. Please try again.';
  }
  if (r.includes('503') || r.includes('unavailable')) {
    return 'The AI service is temporarily unavailable. Please try again in a moment.';
  }
  return 'AI service error. Please try again.';
}

// ── SSE helpers (exported for early preprocessing lifecycle in controller) ───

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
  // Never logs API keys, student messages, uploaded images, or access tokens
  console.info('[AI Diagnostics]', JSON.stringify(diag));
}

// ── AI Service ────────────────────────────────────────────────────────────────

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

export class AIService {
  constructor() {
    const providers = getAvailableProviders();
    const geminiDisabled = isGeminiDisabledForPilot();
    const geminiPermitted = !geminiDisabled && isProviderPermittedByPolicy('gemini');
    const active: string[] = [];
    if (providers.openai) active.push('OpenAI');
    if (providers.customOpenAI) active.push('Custom OpenAI-Compatible');
    if (providers.gemini && geminiPermitted) active.push('Google Gemini');

    if (active.length > 0) {
      console.log(`[AI] Permitted providers configured: ${active.join(', ')}`);
      if (providers.openai) {
        console.log('[AI] Easy Model:', process.env.OPENAI_MODEL_EASY || 'gpt-6-luna');
      }
      if (providers.gemini && geminiPermitted) {
        console.log('[AI] Gemini Model:', process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite');
      }
    } else if (providers.gemini && geminiDisabled) {
      console.warn(
        '[AI] GEMINI_API_KEY is present in env but DISABLED by pilot policy (PILOT_GEMINI_DISABLED=true). Configure OPENAI_API_KEY or CUSTOM_LLM_API_KEY for live answers.'
      );
    } else {
      console.warn(
        '[AI] No live AI provider configured — add OPENAI_API_KEY (recommended) or CUSTOM_LLM_API_KEY to apps/backend/.env'
      );
    }
  }

  get isDemo(): boolean {
    if ((process.env.AI_PROVIDER || '').toLowerCase() === 'demo') return true;
    const p = getAvailableProviders();
    const geminiAllowed = !isGeminiDisabledForPilot() && isProviderPermittedByPolicy('gemini');
    return !(geminiAllowed && p.gemini) && !p.openai && !p.customOpenAI;
  }

  async streamResponse(opts: AIRequestOptions, res: Response): Promise<AIResponse> {
    const platformSettings = await getPlatformAiSettings();
    if (platformSettings.aiKillSwitchEnabled) {
      errorSseStream(
        res,
        'AI tutoring is temporarily paused by the platform administrator. Please try again shortly.',
        false,
        'provider_error'
      );
      throw new Error('AI kill switch active');
    }

    const providers = getAvailableProviders();
    const geminiDisabled = isGeminiDisabledForPilot(platformSettings);
    const localOcrOnly = isLocalOcrOnlyPilot(platformSettings);
    const hasPermittedLiveProvider =
      Boolean(providers.openai && isProviderPermittedByPolicy('openai', platformSettings)) ||
      Boolean(providers.customOpenAI && isProviderPermittedByPolicy('custom_openai', platformSettings)) ||
      Boolean(!geminiDisabled && providers.gemini && isProviderPermittedByPolicy('gemini', platformSettings));

    if (!hasPermittedLiveProvider) {
      const explicitRequireLive =
        (process.env.REQUIRE_LIVE_AI || '').toLowerCase() === 'true' ||
        (geminiDisabled &&
          process.env.NODE_ENV !== 'test' &&
          (process.env.AI_PROVIDER || '').toLowerCase() !== 'demo');
      if (explicitRequireLive) {
        const msg =
          'No live non-Gemini AI provider is configured (Gemini is disabled for this pilot). Add OPENAI_API_KEY or CUSTOM_LLM_API_KEY to enable live AI answers.';
        errorSseStream(res, msg, false, 'auth_error');
        throw new Error(msg);
      }
      return this.streamDemo(opts, res);
    }

    if ((process.env.AI_PROVIDER || '').toLowerCase() === 'demo') {
      return this.streamDemo(opts, res);
    }

    // Optional minor-safety screening hook (when AI_MODERATION_ENABLED=true)
    const safety = await screenPromptForMinorSafety(opts.newMessage);
    if (!safety.allowed) {
      errorSseStream(
        res,
        safety.reason || 'This prompt could not be processed under student safety guidelines.',
        false,
        'provider_error'
      );
      throw new Error(safety.reason || 'Safety check blocked prompt');
    }

    // Validate image BEFORE touching SSE headers so invalid uploads get a clean 400 JSON error
    let parsedImage: ParsedImage | null = null;
    if (opts.imageBase64) {
      parsedImage = validateAndParseImage(opts.imageBase64);
    }

    // When local OCR mode is active, never send student photos to cloud vision APIs;
    // confirmed OCR text routes cleanly as text alongside any school textbook diagrams.
    const cloudStudentImage = localOcrOnly ? null : parsedImage;
    const hasAnyImage = localOcrOnly
      ? false
      : Boolean(parsedImage) || opts.conversationHistory.some((m) => Boolean(m.imageBase64));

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
        easyModel: platformSettings.easyModel,
        easyReasoningEffort: platformSettings.easyReasoningEffort,
        easyMaxOutputTokens: platformSettings.easyMaxOutputTokens,
        blockGeminiChatFallback: platformSettings.blockGeminiChatFallback,
        pilotGeminiDisabled: geminiDisabled,
        disableHardEscalation: platformSettings.disableHardEscalation,
      }
    );

    if (plan.candidates.length === 0) {
      if (process.env.NODE_ENV !== 'test' || process.env.REQUIRE_LIVE_AI === 'true') {
        const msg =
          'No live permitted AI model is available under current pilot configuration (Gemini disabled).';
        errorSseStream(res, msg, false, 'auth_error');
        throw new Error(msg);
      }
      return this.streamDemo(opts, res);
    }

    setSseHeaders(res);
    sseWrite(res, { status: 'waiting' });

    const failedAuthProviders = new Set<string>();
    let escalationReason = plan.escalationReason;
    let retryCount = 0;

    for (let idx = 0; idx < plan.candidates.length; idx++) {
      const candidate = plan.candidates[idx];
      if (candidate.provider === 'gemini') continue;
      if (failedAuthProviders.has(candidate.provider)) continue;

      try {
        const resObj = await this.streamOpenAIAttempt(
          opts,
          res,
          cloudStudentImage,
          candidate,
          plan.assessment,
          platformSettings,
          escalationReason,
          retryCount
        );
        recordProviderSuccess(candidate.provider);
        return resObj;
      } catch (err) {
        if (err instanceof StreamAttemptError) {
          if (err.category === 'auth_error') {
            failedAuthProviders.add(candidate.provider);
          } else if (
            err.category === 'provider_error' ||
            err.category === 'connect_timeout' ||
            err.category === 'first_token_timeout' ||
            err.category === 'stream_idle_timeout'
          ) {
            recordProviderFailure(candidate.provider);
          }

          const hasRemaining = plan.candidates
            .slice(idx + 1)
            .some((next) => next.provider !== 'gemini' && !failedAuthProviders.has(next.provider));

          if (err.retryable && hasRemaining && !res.writableEnded) {
            retryCount += 1;
            escalationReason = `${candidate.tier}_to_next_due_to_${err.category || 'error'}`;
            console.warn(
              `[AI Router] Fallback/escalation from ${candidate.provider}:${candidate.model} (${err.category || 'error'}) to next model`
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

        const msg = err instanceof Error ? err.message : 'AI service error. Please try again.';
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

    const fallbackExhaustedMsg = 'All configured AI models failed to respond. Please try again.';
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

  // ── OpenAI & OpenAI-Compatible Attempt ────────────────────────────────────

  private async streamOpenAIAttempt(
    opts: AIRequestOptions,
    res: Response,
    parsedImage: ParsedImage | null,
    candidate: ModelCandidate,
    assessment: DifficultyAssessment,
    platformSettings: PlatformAiSettings,
    escalationReason?: string,
    retryCount = 0
  ): Promise<AIResponse> {
    const providerKind = candidate.provider === 'custom_openai' ? 'custom_openai' : 'openai';
    const client = createOpenAICompatibleClient(
      providerKind,
      platformSettings.httpTimeoutMs || GEMINI_HTTP_TIMEOUT_MS
    );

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
      (parsedImage ? 'Please read this image carefully and solve the question shown.' : 'Please help me.');

    const localOcrOnly = isLocalOcrOnlyPilot(platformSettings);
    const mapTurnContent = (text: string, imgBase64?: string) => {
      if (localOcrOnly || !candidate.supportsVision || !imgBase64) return text;
      try {
        const parsed = validateAndParseImage(imgBase64);
        return buildOpenAIMultimodalUserContent(text, true, parsed, undefined);
      } catch {
        return text;
      }
    };

    const messages = [
      { role: 'system' as const, content: systemPrompt },
      ...contextHistory.map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.role === 'user' ? mapTurnContent(m.content, m.imageBase64) : m.content,
      })),
      {
        role: 'user' as const,
        content: buildOpenAIMultimodalUserContent(
          userText,
          candidate.supportsVision,
          parsedImage,
          opts.referenceVisualImages
        ),
      },
    ];

    const reqStartMs = Date.now();
    const diag: StreamTimingDiagnostics = {
      requestStart: new Date(reqStartMs).toISOString(),
      provider: candidate.provider,
      model,
      difficulty: assessment.difficulty,
      reasoningEffort: candidate.reasoningEffort,
      escalationReason,
      imageMs: opts.imageMs,
      ragMs: opts.ragMs,
      maxChunkGapMs: 0,
      totalGenerationMs: 0,
      finalState: 'failed',
    };

    let fullContent = '';
    let pendingEasyBuffer = '';
    const useEasyConfidenceGuard = candidate.tier === 'easy';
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
      const openOpenAIStream = async (includeUsage: boolean) =>
        client.chat.completions.create(
          buildOpenAIChatParams({
            provider: providerKind,
            model,
            messages,
            stream: true,
            includeUsage,
            platformSettings,
            maxTokensOverride: candidate.maxOutputTokensOverride,
            reasoningEffort: candidate.reasoningEffort,
          }),
          { signal: abortController.signal }
        );

      let stream;
      try {
        stream = await openOpenAIStream(true);
      } catch (openErr) {
        const openMsg = openErr instanceof Error ? openErr.message : String(openErr);
        if (openMsg.includes('stream_options') || openMsg.includes('400')) {
          stream = await openOpenAIStream(false);
        } else {
          throw openErr;
        }
      }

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

        const chunk = step.value as {
          choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const delta = chunk.choices?.[0]?.delta?.content ?? '';
        const now = Date.now();
        if (delta) {
          fullContent += delta;
          if (useEasyConfidenceGuard && !receivedFirstDelta) {
            pendingEasyBuffer += delta;
            if (pendingEasyBuffer.trim().length >= 35) {
              receivedFirstDelta = true;
              diag.ttftMs = now - reqStartMs;
              sseWrite(res, { status: 'streaming' });
              sseWrite(res, { delta: pendingEasyBuffer });
              pendingEasyBuffer = '';
            }
          } else {
            if (!receivedFirstDelta) {
              receivedFirstDelta = true;
              diag.ttftMs = now - reqStartMs;
              sseWrite(res, { status: 'streaming' });
            } else {
              diag.maxChunkGapMs = Math.max(diag.maxChunkGapMs, now - lastChunkMs);
            }
            sseWrite(res, { delta });
          }
          lastChunkMs = now;
        }
        const rawFinish = chunk.choices?.[0]?.finish_reason;
        if (rawFinish) {
          finishReason = rawFinish === 'length' ? 'MAX_TOKENS' : rawFinish.toUpperCase();
        }
        if (chunk.usage) {
          promptTokens = chunk.usage.prompt_tokens ?? promptTokens;
          const usageDetails = (
            chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } }
          ).prompt_tokens_details;
          cachedPromptTokens = usageDetails?.cached_tokens ?? cachedPromptTokens;
          completionTokens = chunk.usage.completion_tokens ?? completionTokens;
        }
      }

      if (useEasyConfidenceGuard && !receivedFirstDelta && pendingEasyBuffer.trim().length > 0) {
        const trimmedBuf = pendingEasyBuffer.trim();
        const isLowConfidenceRefusal =
          trimmedBuf.length < 25 ||
          /^(i'?m sorry|i cannot|i'?m not sure|unable to verify|cannot answer)/i.test(trimmedBuf);
        if (isLowConfidenceRefusal) {
          diag.errorCategory = 'empty_response';
          diag.finalState = 'failed';
          logDiagnostics(diag);
          throw new StreamAttemptError(
            'Low-confidence easy response; escalating.',
            false,
            true,
            'Escalating to stronger reasoning model.',
            'empty_response'
          );
        }
        receivedFirstDelta = true;
        diag.ttftMs = Date.now() - reqStartMs;
        sseWrite(res, { status: 'streaming' });
        sseWrite(res, { delta: pendingEasyBuffer });
        pendingEasyBuffer = '';
      }

      diag.totalGenerationMs = Date.now() - reqStartMs;
      diag.finishReason = finishReason;

      if (fullContent.trim().length === 0) {
        diag.errorCategory = 'empty_response';
        diag.finalState = 'failed';
        logDiagnostics(diag);
        const emptyMsg = 'The AI returned an empty response. Please try again.';
        throw new StreamAttemptError(emptyMsg, false, true, emptyMsg, 'empty_response');
      }

      if (finishReason === 'MAX_TOKENS') {
        const notice = '\n\n---\n*The response reached the length limit. Click "Continue Answer" or ask a follow-up question.*';
        fullContent += notice;
        sseWrite(res, { delta: notice });
      }

      const estimatedCostUsd = estimateTokenCostUsd({
        model,
        provider: candidate.provider,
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
        provider: candidate.provider,
        difficulty: assessment.difficulty,
        reasoningEffort: candidate.reasoningEffort,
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
        throw new StreamAttemptError('Request cancelled.', receivedFirstDelta, false, 'Request cancelled.', 'client_disconnect');
      }

      diag.errorCategory =
        rawMessage === 'first_token_timeout' || rawMessage === 'stream_idle_timeout'
          ? rawMessage
          : classifyProviderError(rawMessage);
      diag.finalState = 'failed';
      logDiagnostics(diag);
      console.error(`[${candidate.provider} error]`, diag.errorCategory, rawMessage.substring(0, 200));

      const userMsg =
        rawMessage === 'first_token_timeout' || rawMessage === 'stream_idle_timeout'
          ? 'The AI took too long to respond. Please try again.'
          : friendlyError(rawMessage);

      throw new StreamAttemptError(
        rawMessage,
        receivedFirstDelta,
        !receivedFirstDelta && !clientDisconnected && !res.writableEnded,
        userMsg,
        diag.errorCategory
      );
    } finally {
      opts.abortSignal?.removeEventListener('abort', onExternalAbort);
      res.off('close', onClose);
    }
  }

  // ── Non-streaming ─────────────────────────────────────────────────────────

  async interpretImageQuestion(
    parsedImage: ParsedImage,
    userPrompt: string,
    subjectName: string,
    classLevel: number,
    externalSignal?: AbortSignal
  ): Promise<string | null> {
    const promptText =
      `Transcribe ONLY the visible question text, equations, values, and scientific topic keywords ` +
      `from this Class ${classLevel} ${subjectName} image` +
      `${userPrompt ? ` (student note: "${userPrompt.slice(0, 200)}")` : ''}. ` +
      `Do NOT solve it and do NOT guess unreadable characters. If unreadable or non-academic, reply UNREADABLE.`;

    const controller = new AbortController();
    const onExtAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExtAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 15_000);

    try {
      const platformSettings = await getPlatformAiSettings();
      if (isLocalOcrOnlyPilot(platformSettings) || isGeminiDisabledForPilot(platformSettings)) {
        // Local PaddleOCR pilot strictly prohibits external cloud vision / OCR fallback
        return null;
      }
      const providers = getAvailableProviders();
      const preferred = (process.env.AI_PROVIDER || 'auto').toLowerCase();
      const customSupportsVision = (process.env.CUSTOM_LLM_SUPPORTS_VISION || 'false').toLowerCase() === 'true';
      const blockGeminiChatFallback = platformSettings.blockGeminiChatFallback ?? true;

      const order: Array<'openai' | 'custom_openai'> = ['openai', 'custom_openai'];

      for (const provider of order) {
        if (!isProviderPermittedByPolicy(provider)) continue;

        if (
          (provider === 'openai' && providers.openai) ||
          (provider === 'custom_openai' && providers.customOpenAI && customSupportsVision)
        ) {
          const client = createOpenAICompatibleClient(provider, 15_000);
          const model =
            provider === 'custom_openai'
              ? process.env.CUSTOM_LLM_MODEL_MEDIUM || process.env.CUSTOM_LLM_MODEL || 'gpt-4o-mini'
              : process.env.OPENAI_MODEL_MEDIUM || process.env.OPENAI_MODEL || 'gpt-4o-mini';
          const response = await client.chat.completions.create(
            buildOpenAIChatParams({
              provider,
              model,
              messages: [
                {
                  role: 'user',
                  content: buildOpenAIMultimodalUserContent(promptText, true, parsedImage),
                },
              ],
              stream: false,
              maxTokensOverride: 250,
              platformSettings: { temperature: 0.1 },
            }),
            { signal: controller.signal }
          );
          const text = (response.choices[0]?.message?.content || '').trim();
          if (text && !/^unreadable\b/i.test(text)) return text;
        }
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
      return '[DEMO] Add OPENAI_API_KEY (or CUSTOM_LLM_API_KEY) to apps/backend/.env for real AI.';
    }

    const plan = buildRoutingPlan({
      newMessage: opts.newMessage,
      explanationMode: opts.explanationMode,
      subjectName: opts.subjectName,
      classLevel: opts.classLevel,
      hasImage: false,
      language: opts.language,
      historyCount: opts.conversationHistory.length,
    });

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

    for (const candidate of plan.candidates) {
      try {
        if (candidate.provider === 'gemini') continue;

        const providerKind = candidate.provider === 'custom_openai' ? 'custom_openai' : 'openai';
        const client = createOpenAICompatibleClient(providerKind);
        const response = await client.chat.completions.create(
          buildOpenAIChatParams({
            provider: providerKind,
            model: candidate.model,
            messages: [
              { role: 'system', content: systemPrompt },
              ...opts.conversationHistory.map((h) => ({ role: h.role, content: h.content })),
              { role: 'user', content: opts.newMessage },
            ],
            stream: false,
            maxTokensOverride: opts.maxTokens ?? 2000,
            platformSettings: { temperature: 0.5 },
          })
        );
        const text = response.choices[0]?.message?.content;
        if (text) return text;
      } catch {
        continue;
      }
    }

    return '';
  }
}

export const aiService = new AIService();
