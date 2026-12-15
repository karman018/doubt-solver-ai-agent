import { Request, Response } from 'express';
import { supabase, isDemoMode } from '../db/client';
import { demoStore, findDemoSubject, findDemoChapter } from '../demo/data';
import {
  aiService,
  validateAndParseImage,
  initSseStream,
  writeSseEvent,
  writeSseComment,
  endSseStream,
  errorSseStream,
  type ParsedImage,
  type HistoryTurn,
  type AIResponse,
} from '../services/ai/ai.service';
import { resolveResponseLanguage } from '../services/ai/language.util';
import { extractFlaggedReviewMessages } from '../services/privacy.util';
import { mapAttachmentRow, mapMessageRow } from '../db/mappers';
import { getSentCorrectionsForConversation } from '../services/report-review.service';
import { isUuid } from '../middleware/validate.middleware';
import { ragService } from '../services/rag/rag.service';
import { paddleOcrService } from '../services/ocr/paddle-ocr.service';
import { isLocalOcrOnlyPilot } from '../services/ai/provider.adapter';
import {
  recordAiCallTelemetry,
  recordOcrAttemptTelemetry,
} from '../services/pilot-telemetry.service';
import {
  identifyAndReserveBudget,
  reconcileBudgetReservation,
} from '../services/budget-ledger.service';
import { getPlatformAiSettings } from '../services/platform-config.service';
import { getSchoolOperationalState } from '../services/role-permissions.util';
import {
  ExplanationMode,
  REPORT_CATEGORY_LABELS,
  isSchoolAdminRole,
  type GroundingStatus,
  type MessageVisual,
  type ReportCategory,
  type ReportEvidenceSnapshot,
  type SourceCitation,
} from '@doubtsolver/shared';

function logAnswerRoutingTelemetry(params: {
  schoolId: string;
  aiResult: AIResponse;
}): void {
  // Structured non-PII per-answer telemetry covering Objective 10
  console.info(
    '[AI Answer Telemetry]',
    JSON.stringify({
      schoolId: params.schoolId,
      difficulty: params.aiResult.difficulty || 'unknown',
      provider: params.aiResult.provider || (params.aiResult.isDemo ? 'demo' : 'unknown'),
      model: params.aiResult.model,
      reasoningEffort: params.aiResult.reasoningEffort ?? null,
      promptTokens: params.aiResult.promptTokens,
      completionTokens: params.aiResult.completionTokens,
      estimatedCostUsd: params.aiResult.estimatedCostUsd ?? 0,
      escalationReason: params.aiResult.escalationReason ?? null,
    })
  );
}

function normalizeReportCategory(
  feedbackType: 'incorrect' | 'unclear' | 'helpful',
  explicitCategory?: ReportCategory
): ReportCategory {
  if (explicitCategory) return explicitCategory;
  return feedbackType === 'unclear' ? 'incomplete_explanation' : 'incorrect_explanation';
}

function formatCategoryComment(category: ReportCategory, comment?: string): string | null {
  const label = REPORT_CATEGORY_LABELS[category];
  const trimmed = (comment || '').trim();
  if (!trimmed) return `[Category: ${label}]`;
  return `[Category: ${label}] ${trimmed}`;
}

function buildFrozenReportSnapshot(params: {
  id: string;
  schoolId: string;
  conversationId: string;
  messageId: string;
  questionMessageId?: string;
  questionContent?: string;
  questionImageUrl?: string;
  answerContent: string;
  answerCreatedAt: string;
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
  reportCategory: ReportCategory;
  reportReason?: string;
  reportedAt: string;
}): ReportEvidenceSnapshot {
  // Deep-clone immutable arrays so future doc archival/updates never mutate preserved evidence
  return {
    id: params.id,
    schoolId: params.schoolId,
    conversationId: params.conversationId,
    messageId: params.messageId,
    questionMessageId: params.questionMessageId,
    questionContent: params.questionContent,
    questionImageUrl: params.questionImageUrl,
    answerContent: params.answerContent,
    answerCreatedAt: params.answerCreatedAt,
    groundingStatus: params.groundingStatus,
    citations: params.citations ? (JSON.parse(JSON.stringify(params.citations)) as SourceCitation[]) : undefined,
    visuals: params.visuals ? (JSON.parse(JSON.stringify(params.visuals)) as MessageVisual[]) : undefined,
    reportCategory: params.reportCategory,
    reportReason: params.reportReason,
    reportedAt: params.reportedAt,
  };
}
import { v4 as uuidv4 } from 'uuid';

// Tracks active concurrent message requests keyed by `${conversationId}:${clientRequestId}`
// to prevent duplicate submissions on double-clicks.
const inFlightRequests = new Set<string>();

// Durable atomic reservation coordinator (delegates to PostgreSQL `reserve_ai_budget` RPC
// in live mode and transactionally tracks `demoStore.budgetReservations` in test/demo mode).
async function checkAndReserveDailyQuota(
  schoolId: string,
  studentId: string,
  hasImageUpload: boolean,
  requestId?: string
) {
  return identifyAndReserveBudget({
    schoolId,
    studentId,
    hasImageUpload,
    requestId,
  });
}

function replaySavedSseResponse(
  res: Response,
  savedContent: string,
  opts: {
    groundingStatus?: GroundingStatus;
    citations?: SourceCitation[];
    visuals?: MessageVisual[];
    clientRequestId?: string;
  }
) {
  initSseStream(res);
  writeSseEvent(res, { status: 'completed', replayed: true, clientRequestId: opts.clientRequestId });
  writeSseEvent(res, { delta: savedContent });
  endSseStream(res, 'STOP', {
    groundingStatus: opts.groundingStatus,
    citations: opts.citations,
    visuals: opts.visuals,
    clientRequestId: opts.clientRequestId,
    replayed: true,
  });
}

async function executeSseDoubtTurn(
  res: Response,
  params: {
    schoolId: string;
    classLevel: 11 | 12;
    subjectName: string;
    chapterName?: string;
    language: string;
    explanationMode: ExplanationMode;
    content: string;
    history: HistoryTurn[];
    effectiveParsedImage: ParsedImage | null;
    effectiveImageBase64?: string;
    clientRequestId?: string;
    onPersistStrictBlock: (notice: string) => Promise<void>;
    onPersistAiResult: (
      aiResult: AIResponse,
      rag: { groundingStatus: GroundingStatus; citations: SourceCitation[] },
      visuals: MessageVisual[],
      turnMeta?: { latencyMs: number; usedOcr: boolean; usedRag: boolean }
    ) => Promise<void>;
    onBeforeError?: () => Promise<void>;
  }
) {
  const turnStartMs = Date.now();
  let usedOcrFlag = false;
  initSseStream(res);
  writeSseEvent(res, { status: 'accepted', clientRequestId: params.clientRequestId });

  const preprocessAbort = new AbortController();
  let clientDisconnected = false;
  const onClose = () => {
    if (!res.writableEnded) {
      clientDisconnected = true;
      preprocessAbort.abort();
    }
  };
  res.on('close', onClose);

  const heartbeat = setInterval(() => {
    writeSseComment(res, 'keepalive');
  }, 5000);

  try {
    let imageQueryText: string | null = null;
    let imageMs: number | undefined;
    if (params.effectiveParsedImage) {
      const pilotPlatformSettings = await getPlatformAiSettings();
      const localOcrOnly = isLocalOcrOnlyPilot(pilotPlatformSettings);

      if (localOcrOnly) {
        // Pilot mode: never send the uploaded photo to Gemini, GPT vision, or any external OCR API.
        // If the student already confirmed/edited extracted OCR text in params.content, use it directly.
        if (!params.content.trim()) {
          writeSseEvent(res, { status: 'reading_image' });
          const imgStart = Date.now();
          let ocrResult;
          try {
            ocrResult = await paddleOcrService.extractQuestionText({
              imageBase64: params.effectiveParsedImage.data,
              mimeType: params.effectiveParsedImage.mimeType,
              languageHint: (['auto', 'english', 'gujarati', 'hindi'].includes(params.language)
                ? params.language
                : 'auto') as 'auto' | 'english' | 'gujarati' | 'hindi',
            });
            usedOcrFlag = true;
            recordOcrAttemptTelemetry({
              schoolId: params.schoolId,
              succeeded: ocrResult.status !== 'unreadable',
            });
          } catch (ocrErr) {
            recordOcrAttemptTelemetry({ schoolId: params.schoolId, succeeded: false });
            if (params.onBeforeError) {
              await params.onBeforeError();
            }
            errorSseStream(
              res,
              ocrErr instanceof Error
                ? ocrErr.message
                : 'Local OCR could not read this photo. Please upload a clearer photo or type your question.'
            );
            return;
          }
          imageMs = Date.now() - imgStart;
          if (clientDisconnected || res.writableEnded) {
            throw new Error('Request cancelled.');
          }

          if (ocrResult.status === 'unreadable' || !ocrResult.extractedText.trim()) {
            if (params.onBeforeError) {
              await params.onBeforeError();
            }
            errorSseStream(
              res,
              ocrResult.warningMessage ||
                'Could not read the uploaded question photo clearly with local OCR. Please upload a sharper photo or type the question.'
            );
            return;
          }

          if (ocrResult.status === 'needs_diagram_description') {
            if (params.onBeforeError) {
              await params.onBeforeError();
            }
            errorSseStream(
              res,
              ocrResult.warningMessage ||
                'This question appears to depend on a diagram. Please describe the diagram details along with the extracted text before submitting.'
            );
            return;
          }

          imageQueryText = ocrResult.extractedText.trim();
        }
      } else {
        writeSseEvent(res, { status: 'reading_image' });
        const imgStart = Date.now();
        imageQueryText = await aiService.interpretImageQuestion(
          params.effectiveParsedImage,
          params.content.trim(),
          params.subjectName,
          params.classLevel,
          preprocessAbort.signal
        );
        imageMs = Date.now() - imgStart;
        if (clientDisconnected || res.writableEnded) {
          throw new Error('Request cancelled.');
        }
      }
    }

    writeSseEvent(res, { status: 'searching_curriculum' });
    const ragStart = Date.now();
    const effectiveRagQuery = [params.content.trim(), imageQueryText].filter(Boolean).join('\n').trim();
    let rag: Awaited<ReturnType<typeof ragService.retrieveRelevantContext>>;
    try {
      rag = await ragService.retrieveRelevantContext({
        schoolId: params.schoolId,
        classLevel: params.classLevel,
        subjectName: params.subjectName,
        chapterName: params.chapterName,
        query: effectiveRagQuery || (params.effectiveParsedImage ? '' : params.chapterName || params.subjectName),
      });
    } catch (ragErr) {
      console.warn(
        '[RAG fallback to general_ai]',
        ragErr instanceof Error ? ragErr.message : 'RAG retrieval unavailable'
      );
      rag = {
        groundingStatus: 'general_ai',
        citations: [],
        ragContext: '',
        strictGroundedMode: false,
        syllabusNote: 'Curriculum index unavailable — answering using general Gemini AI knowledge (not textbook-checked).',
      };
    }
    const ragMs = Date.now() - ragStart;

    if (clientDisconnected || res.writableEnded) {
      throw new Error('Request cancelled.');
    }

    if (rag.strictGroundedMode && rag.groundingStatus !== 'approved_school_sources') {
      const unverifiedNotice =
        `Unable to verify this ${params.effectiveParsedImage ? 'image ' : ''}question from your school's approved ${params.subjectName} (Class ${params.classLevel}) materials. ` +
        `Strict grounded mode is enabled, and no matching approved source excerpt was found` +
        `${imageQueryText ? ` for the interpreted question ("${imageQueryText.slice(0, 120)}")` : ''}.`;
      writeSseEvent(res, { status: 'saving' });
      await params.onPersistStrictBlock(unverifiedNotice);
      writeSseEvent(res, { delta: unverifiedNotice });
      endSseStream(res, 'STOP', {
        groundingStatus: 'unverified',
        citations: [],
        clientRequestId: params.clientRequestId,
      });
      recordAiCallTelemetry({
        schoolId: params.schoolId,
        succeeded: true,
        hasImage: Boolean(params.effectiveParsedImage),
        strictBlocked: true,
      });
      return;
    }

    const visualQuery =
      effectiveRagQuery ||
      params.content.trim() ||
      (params.effectiveParsedImage ? '' : params.chapterName || params.subjectName);
    let visualBundle: Awaited<ReturnType<typeof ragService.retrieveRelevantVisuals>>;
    try {
      visualBundle = await ragService.retrieveRelevantVisuals({
        schoolId: params.schoolId,
        classLevel: params.classLevel,
        subjectName: params.subjectName,
        chapterName: params.chapterName,
        query: visualQuery,
        citations: rag.citations,
        groundingStatus: rag.groundingStatus,
        strictGroundedMode: rag.strictGroundedMode,
      });
    } catch {
      visualBundle = { visuals: [], aiReferenceImages: [] };
    }
    const validVisualIds = new Set(visualBundle.visuals.map((v) => v.id));

    await aiService.streamResponse(
      {
        conversationHistory: params.history,
        newMessage:
          params.content.trim() ||
          imageQueryText ||
          'Please read this image carefully and solve the question shown.',
        classLevel: params.classLevel,
        subjectName: params.subjectName,
        chapterName: params.chapterName,
        language: params.language,
        explanationMode: params.explanationMode,
        imageBase64: params.effectiveImageBase64,
        ragContext: rag.ragContext,
        groundingStatus: rag.groundingStatus,
        citations: rag.citations,
        visuals: visualBundle.visuals,
        referenceVisualImages: visualBundle.aiReferenceImages,
        visualUnavailableReason: visualBundle.visualUnavailableReason,
        syllabusNote: rag.syllabusNote,
        clientRequestId: params.clientRequestId,
        imageMs,
        ragMs,
        abortSignal: preprocessAbort.signal,
        onBeforeEnd: (aiResult) => {
          // Validate every [[visual:id]] reference before persistence so invented IDs never save to DB
          const sanitizedContent = aiResult.content.replace(
            /\[\[visual:([a-zA-Z0-9_-]+)\]\]/g,
            (full, id: string) => (validVisualIds.has(id) ? full : '')
          ).trim();
          return params.onPersistAiResult(
            { ...aiResult, content: sanitizedContent },
            rag,
            visualBundle.visuals,
            {
              latencyMs: Date.now() - turnStartMs,
              usedOcr: usedOcrFlag || Boolean(params.effectiveParsedImage),
              usedRag: rag.groundingStatus === 'approved_school_sources',
            }
          );
        },
        onBeforeError: params.onBeforeError,
      },
      res
    );
  } catch (err) {
    if (params.onBeforeError) {
      try {
        await params.onBeforeError();
      } catch { /* non-fatal */ }
    }
    if (!res.writableEnded && !clientDisconnected) {
      const msg = err instanceof Error ? err.message : 'Failed to process request';
      if (msg !== 'Request cancelled.') {
        recordAiCallTelemetry({
          schoolId: params.schoolId,
          succeeded: false,
          hasImage: Boolean(params.effectiveParsedImage),
          providerFailed: true,
        });
        errorSseStream(res, msg, false);
      }
    }
    throw err;
  } finally {
    clearInterval(heartbeat);
    res.off('close', onClose);
  }
}

// ── Authorized conversation shape ────────────────────────────────────────────
interface AuthorizedConvo {
  id: string;
  student_id: string;
  school_id: string;
  language: string;
  subjects: { name: string; class_level: number } | null;
  chapters: { name: string } | null;
}

// ── Shared ownership helper ───────────────────────────────────────────────────
// Returns the conversation row if the requesting user is allowed to access it,
// otherwise null. Enforces: student owns it OR teacher/admin is in same school.
async function authorizeConversationAccess(
  conversationId: string,
  userId: string,
  userRole: string,
  userSchoolId: string
): Promise<AuthorizedConvo | null> {
  const { data, error } = await supabase!
    .from('conversations')
    .select('id, student_id, school_id, language, subjects(name, class_level), chapters(name)')
    .eq('id', conversationId)
    .single();

  if (error || !data) return null;

  // Cast Supabase's loosely-typed response to our known shape
  const convo = data as unknown as AuthorizedConvo;

  // Students can only access their own conversations
  if (userRole === 'student' && convo.student_id !== userId) return null;

  // Teachers and school admins can only access conversations in their own school
  if ((userRole === 'teacher' || isSchoolAdminRole(userRole)) && convo.school_id !== userSchoolId) {
    return null;
  }

  return convo;
}

export async function ocrPreviewMessage(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const { imageBase64, language } = req.body as {
    imageBase64: string;
    language?: 'auto' | 'english' | 'gujarati' | 'hindi';
  };
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const userSchoolId = req.user!.schoolId;

  if (!isDemoMode && !isUuid(conversationId)) {
    return res.status(400).json({ success: false, error: 'Invalid conversation ID' });
  }

  const [platformSettings, schoolState] = await Promise.all([
    getPlatformAiSettings(),
    getSchoolOperationalState(userSchoolId),
  ]);

  if (
    platformSettings.featureFlags.imageQuestionsEnabled === false ||
    schoolState?.featureFlags?.imageQuestionsEnabled === false
  ) {
    return res.status(403).json({
      success: false,
      error: 'Image doubt uploads are currently disabled by platform or school policy.',
    });
  }

  if (isDemoMode) {
    const convo = demoStore.conversations.find((c) => c.id === conversationId);
    if (!convo || convo.schoolId !== userSchoolId || convo.studentId !== userId) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
  } else {
    const convo = await authorizeConversationAccess(conversationId, userId, userRole, userSchoolId);
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
  }

  let parsedImage: ParsedImage;
  try {
    parsedImage = validateAndParseImage(imageBase64);
  } catch (imgErr) {
    return res.status(400).json({
      success: false,
      error: imgErr instanceof Error ? imgErr.message : 'Invalid image upload',
    });
  }

  try {
    const ocrResult = await paddleOcrService.extractQuestionText({
      imageBase64: parsedImage.data,
      mimeType: parsedImage.mimeType,
      languageHint: language || 'auto',
    });
    recordOcrAttemptTelemetry({
      schoolId: userSchoolId,
      succeeded: ocrResult.status !== 'unreadable',
    });
    return res.json({ success: true, data: ocrResult });
  } catch (err) {
    recordOcrAttemptTelemetry({ schoolId: userSchoolId, succeeded: false });
    return res.status(422).json({
      success: false,
      code: 'OCR_LOCAL_FAILED',
      error:
        err instanceof Error
          ? err.message
          : 'Local OCR failed to read this photo. Please try a clearer photo or type your question.',
    });
  }
}

export async function sendMessage(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const {
    content,
    explanationMode = 'detailed',
    imageBase64,
    language,
    referenceMessageId,
    referenceAttachmentId,
    clientRequestId,
  } = req.body as {
    content: string;
    explanationMode?: string;
    imageBase64?: string;
    language?: string;
    referenceMessageId?: string;
    referenceAttachmentId?: string;
    clientRequestId?: string;
  };
  const userId = req.user!.id;

  if (!content?.trim() && !imageBase64 && !referenceAttachmentId) {
    return res.status(400).json({ success: false, error: 'Message content or image is required' });
  }

  const [platformSettings, schoolState] = await Promise.all([
    getPlatformAiSettings(),
    getSchoolOperationalState(req.user!.schoolId),
  ]);

  if (platformSettings.aiKillSwitchEnabled) {
    return res.status(503).json({
      success: false,
      code: 'AI_PAUSED_BY_PLATFORM',
      error: 'AI tutoring is temporarily paused platform-wide by the administrator. Please try again shortly.',
    });
  }

  if (schoolState?.aiPaused) {
    return res.status(503).json({
      success: false,
      code: 'AI_PAUSED_FOR_SCHOOL',
      error: 'AI tutoring is currently paused for your school. Please contact your school administrator.',
    });
  }

  if (content && content.length > platformSettings.maxInputLengthChars) {
    return res.status(400).json({
      success: false,
      error: `Question exceeds maximum permitted length (${platformSettings.maxInputLengthChars} characters).`,
    });
  }

  if (
    imageBase64 &&
    (platformSettings.featureFlags.imageQuestionsEnabled === false ||
      schoolState?.featureFlags?.imageQuestionsEnabled === false)
  ) {
    return res.status(403).json({
      success: false,
      error: 'Image doubt uploads are currently disabled by platform or school policy.',
    });
  }

  // Validate image BEFORE saving any user message or starting SSE
  let parsedImage: ParsedImage | null = null;
  if (imageBase64) {
    try {
      parsedImage = validateAndParseImage(imageBase64);
    } catch (imgErr) {
      return res.status(400).json({
        success: false,
        error: imgErr instanceof Error ? imgErr.message : 'Invalid image upload',
      });
    }
  }

  // Validate explanation mode
  const validModes = ['simple', 'detailed', 'steps', 'exam', 'practice'];
  const safeMode = validModes.includes(explanationMode) ? explanationMode : 'detailed';

  const inFlightKey = clientRequestId ? `${conversationId}:${clientRequestId}` : null;
  if (inFlightKey && inFlightRequests.has(inFlightKey)) {
    return res.status(409).json({
      success: false,
      error: 'This question is already being processed. Please wait.',
    });
  }

  const quota = await checkAndReserveDailyQuota(
    req.user!.schoolId,
    userId,
    Boolean(parsedImage),
    clientRequestId || uuidv4()
  );
  if (!quota.allowed) {
    const httpStatus = quota.scope === 'budget_unavailable' ? 503 : 429;
    return res.status(httpStatus).json({
      success: false,
      quotaScope: quota.scope,
      error: quota.error || 'Daily AI quota reached. Please ask your school administrator.',
    });
  }

  if (isDemoMode) {
    try {
      return await handleDemoMessage(
        req,
        res,
        conversationId,
        content || '',
        safeMode,
        parsedImage,
        imageBase64,
        language,
        referenceMessageId,
        referenceAttachmentId,
        clientRequestId,
        quota.requestId
      );
    } finally {
      await reconcileBudgetReservation({ requestId: quota.requestId, status: 'released' });
    }
  }

  if (!isUuid(conversationId)) {
    await reconcileBudgetReservation({ requestId: quota.requestId, status: 'released' });
    return res.status(404).json({ success: false, error: 'Conversation not found' });
  }

  if (inFlightKey) inFlightRequests.add(inFlightKey);
  try {
    // Ownership + school check
    const convo = await authorizeConversationAccess(
      conversationId,
      userId,
      req.user!.role,
      req.user!.schoolId
    );

    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }

    if (!convo.subjects?.name || !convo.subjects?.class_level) {
      return res.status(400).json({ success: false, error: 'Conversation subject metadata is missing' });
    }

    // Idempotency replay: if this clientRequestId already produced an assistant reply, replay it cleanly
    if (clientRequestId) {
      const { data: existingAi } = await supabase!
        .from('messages')
        .select('id, content, grounding_status, citations, visuals')
        .eq('conversation_id', conversationId)
        .eq('role', 'assistant')
        .eq('client_request_id', clientRequestId)
        .maybeSingle();
      if (existingAi) {
        replaySavedSseResponse(res, existingAi.content as string, {
          groundingStatus: existingAi.grounding_status as GroundingStatus | undefined,
          citations: (existingAi.citations as SourceCitation[] | undefined) ?? [],
          visuals: (existingAi.visuals as MessageVisual[] | undefined) ?? [],
          clientRequestId,
        });
        return;
      }
    }

    // Fetch the most recent 10 messages (descending so we get latest, then reverse for chronological order)
    const { data: historyDesc, error: histErr } = await supabase!
      .from('messages')
      .select('id, role, content, image_url')
      .eq('conversation_id', conversationId)
      .in('role', ['user', 'assistant']) // exclude any system messages from history
      .order('created_at', { ascending: false })
      .limit(10);

    if (histErr) throw histErr;

    const rawHistory = (historyDesc || []).reverse() as Array<{
      id: string;
      role: string;
      content: string;
      image_url?: string | null;
    }>;

    // Resolve exact referenced attachment (when e.g. "Explain Simply" targets an earlier question)
    let resolvedRefAttachmentId: string | undefined;
    let referencedImageDataUrl: string | undefined;
    let referencedParsedImage: ParsedImage | null = null;

    if (!parsedImage && (referenceAttachmentId || referenceMessageId)) {
      let targetAttId = referenceAttachmentId;
      if (!targetAttId && referenceMessageId) {
        const { data: refMsg } = await supabase!
          .from('messages')
          .select('id, conversation_id, image_url, reference_attachment_id')
          .eq('id', referenceMessageId)
          .eq('conversation_id', conversationId)
          .maybeSingle();
        targetAttId =
          (refMsg?.reference_attachment_id as string | null) ||
          (refMsg?.image_url as string | null)?.split('/').pop();
      }

      if (targetAttId) {
        const { data: att } = await supabase!
          .from('message_attachments')
          .select('id, school_id, student_id, conversation_id, mime_type, storage_path')
          .eq('id', targetAttId)
          .single();

        if (
          !att ||
          att.conversation_id !== conversationId ||
          att.student_id !== userId ||
          att.school_id !== req.user!.schoolId
        ) {
          return res.status(403).json({
            success: false,
            error: 'Access denied to referenced attachment.',
          });
        }

        const { data: blob } = await supabase!.storage
          .from('doubt-attachments')
          .download(att.storage_path);
        if (blob) {
          const buf = Buffer.from(await blob.arrayBuffer());
          const b64 = buf.toString('base64');
          resolvedRefAttachmentId = att.id;
          referencedImageDataUrl = `data:${att.mime_type};base64,${b64}`;
          referencedParsedImage = {
            mimeType: att.mime_type as ParsedImage['mimeType'],
            data: b64,
            byteLength: buf.length,
          };
        }
      }
    }

    // Rehydrate only the single most recent image attachment when no new/referenced image is selected
    const history: HistoryTurn[] = rawHistory.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));
    const imageTurns =
      !parsedImage && !referencedImageDataUrl
        ? rawHistory
            .map((m, idx) => ({ m, idx }))
            .filter(({ m }) => m.role === 'user' && !!m.image_url)
            .slice(-1)
        : [];

    for (const { m, idx } of imageTurns) {
      const attId = m.image_url?.split('/').pop();
      if (!attId) continue;
      try {
        const { data: att } = await supabase!
          .from('message_attachments')
          .select('mime_type, storage_path')
          .eq('id', attId)
          .eq('conversation_id', conversationId)
          .eq('school_id', req.user!.schoolId)
          .single();
        if (att?.storage_path) {
          const { data: blob } = await supabase!.storage
            .from('doubt-attachments')
            .download(att.storage_path);
          if (blob) {
            const buf = Buffer.from(await blob.arrayBuffer());
            history[idx].imageBase64 = `data:${att.mime_type};base64,${buf.toString('base64')}`;
          }
        }
      } catch {
        // Non-fatal if historical attachment cannot be rehydrated
      }
    }

    const { targetLanguage } = resolveResponseLanguage(content || '', language, convo.language);

    let userMsgId = uuidv4();
    let createdUserMsg = false;
    let attachmentUrl: string | null = null;
    let attachmentId: string | null = null;
    let storagePath: string | null = null;

    const existingUserMsg = clientRequestId
      ? (
          await supabase!
            .from('messages')
            .select('id, reference_attachment_id')
            .eq('conversation_id', conversationId)
            .eq('role', 'user')
            .eq('client_request_id', clientRequestId)
            .maybeSingle()
        ).data
      : null;

    if (existingUserMsg) {
      userMsgId = existingUserMsg.id as string;
      if (!resolvedRefAttachmentId && existingUserMsg.reference_attachment_id) {
        resolvedRefAttachmentId = existingUserMsg.reference_attachment_id as string;
      }
    } else {
      if (parsedImage) {
        attachmentId = uuidv4();
        const ext = parsedImage.mimeType.split('/')[1] || 'jpg';
        storagePath = `${req.user!.schoolId}/${conversationId}/${attachmentId}.${ext}`;
        const { error: uploadErr } = await supabase!.storage
          .from('doubt-attachments')
          .upload(storagePath, Buffer.from(parsedImage.data, 'base64'), {
            contentType: parsedImage.mimeType,
            upsert: false,
          });
        if (uploadErr) {
          console.error('[Attachment upload error]', uploadErr.message);
          return res.status(503).json({
            success: false,
            error: 'Could not store uploaded image. Please try again.',
          });
        }
        attachmentUrl = `/api/v1/attachments/${attachmentId}`;
      }

      // Save user message first (only set reference_attachment_id if referencing an ALREADY existing attachment;
      // newly uploaded attachmentId is linked after inserting into message_attachments so FK never fails)
      const { error: userInsertErr } = await supabase!.from('messages').insert({
        id: userMsgId,
        conversation_id: conversationId,
        role: 'user',
        content: content?.trim() || '[Image question]',
        explanation_mode: safeMode,
        image_url: attachmentUrl,
        reply_to_message_id: referenceMessageId || null,
        reference_attachment_id: resolvedRefAttachmentId || null,
        client_request_id: clientRequestId || null,
      });
      if (userInsertErr) {
        if (storagePath) {
          try { await supabase!.storage.from('doubt-attachments').remove([storagePath]); } catch { /* ignore */ }
        }
        throw userInsertErr;
      }
      createdUserMsg = true;

      if (attachmentId && storagePath && parsedImage) {
        const { error: attInsertErr } = await supabase!.from('message_attachments').insert({
          id: attachmentId,
          school_id: req.user!.schoolId,
          student_id: userId,
          conversation_id: conversationId,
          message_id: userMsgId,
          mime_type: parsedImage.mimeType,
          size_bytes: parsedImage.byteLength,
          storage_path: storagePath,
        });
        if (attInsertErr) {
          try {
            await supabase!.from('messages').delete().eq('id', userMsgId);
            await supabase!.storage.from('doubt-attachments').remove([storagePath]);
          } catch { /* ignore */ }
          throw attInsertErr;
        }
        await supabase!
          .from('messages')
          .update({ reference_attachment_id: attachmentId })
          .eq('id', userMsgId);
      }
    }

    let cleanedUpOrphan = false;
    const cleanupOrphanTurn = async () => {
      if (cleanedUpOrphan || !createdUserMsg) return;
      cleanedUpOrphan = true;
      try {
        // Clear circular reference first, remove attachment row, message row, then storage blob
        await supabase!.from('messages').update({ reference_attachment_id: null }).eq('id', userMsgId);
        if (attachmentId) await supabase!.from('message_attachments').delete().eq('id', attachmentId);
        await supabase!.from('messages').delete().eq('id', userMsgId);
        if (storagePath) await supabase!.storage.from('doubt-attachments').remove([storagePath]);
      } catch { /* non-fatal cleanup */ }
    };

    try {
      const effectiveParsedImage = parsedImage || referencedParsedImage;
      const effectiveImageBase64 = imageBase64 || referencedImageDataUrl;
      await executeSseDoubtTurn(res, {
        schoolId: req.user!.schoolId,
        classLevel: convo.subjects.class_level as 11 | 12,
        subjectName: convo.subjects.name,
        chapterName: convo.chapters?.name,
        language: targetLanguage,
        explanationMode: safeMode as ExplanationMode,
        content: content || '',
        history,
        effectiveParsedImage,
        effectiveImageBase64,
        clientRequestId,
        onBeforeError: cleanupOrphanTurn,
        onPersistStrictBlock: async (unverifiedNotice) => {
          await supabase!.from('messages').insert({
            id: uuidv4(),
            conversation_id: conversationId,
            role: 'assistant',
            content: unverifiedNotice,
            explanation_mode: safeMode,
            reply_to_message_id: userMsgId,
            client_request_id: clientRequestId || null,
            grounding_status: 'unverified',
            citations: [],
          });
        },
        onPersistAiResult: async (aiResult, rag, visuals, turnMeta) => {
          const aiMsgId = uuidv4();
          const { error: aiInsertErr } = await supabase!.from('messages').insert({
            id: aiMsgId,
            conversation_id: conversationId,
            role: 'assistant',
            content: aiResult.content,
            explanation_mode: safeMode,
            reply_to_message_id: userMsgId,
            client_request_id: clientRequestId || null,
            grounding_status: rag.groundingStatus,
            citations: rag.citations,
            visuals: visuals.length > 0 ? visuals : [],
            token_count: aiResult.promptTokens + aiResult.completionTokens,
          });
          if (aiInsertErr) throw aiInsertErr;

          await supabase!
            .from('conversations')
            .update({
              updated_at: new Date().toISOString(),
              ...(language ? { language } : {}),
            })
            .eq('id', conversationId);

          const totalTokens = aiResult.promptTokens + aiResult.completionTokens;
          const actualUsd = aiResult.estimatedCostUsd ?? 0;
          try {
            const fullUsageRow = {
              school_id: req.user!.schoolId,
              student_id: userId,
              conversation_id: conversationId,
              prompt_tokens: aiResult.promptTokens,
              completion_tokens: aiResult.completionTokens,
              model: aiResult.model,
              provider: aiResult.provider || 'unknown',
              difficulty: aiResult.difficulty || null,
              estimated_cost_usd: actualUsd,
              escalation_reason: aiResult.escalationReason || null,
              request_id: quota.requestId,
              latency_ms: turnMeta?.latencyMs ?? null,
              status: 'succeeded',
              used_ocr: turnMeta?.usedOcr ?? Boolean(effectiveParsedImage),
              used_rag: turnMeta?.usedRag ?? (rag.groundingStatus === 'approved_school_sources'),
              retry_count: aiResult.retryCount ?? 0,
              is_estimated_cost: aiResult.isEstimatedCost ?? true,
            };
            let { error: usageErr } = await supabase!.from('token_usage').insert(fullUsageRow);
            if (usageErr && /column .* does not exist/i.test(usageErr.message || '')) {
              ({ error: usageErr } = await supabase!.from('token_usage').insert({
                school_id: req.user!.schoolId,
                student_id: userId,
                conversation_id: conversationId,
                prompt_tokens: aiResult.promptTokens,
                completion_tokens: aiResult.completionTokens,
                model: aiResult.model,
              }));
            }
            if (usageErr) {
              console.warn('[Token usage insert warning]', usageErr.message);
            }
          } catch (usageEx) {
            console.warn('[Token usage insert warning]', usageEx instanceof Error ? usageEx.message : 'failed');
          }
          await reconcileBudgetReservation({
            requestId: quota.requestId,
            status: 'reconciled',
            actualTokens: totalTokens,
            actualUsd,
          });
          recordAiCallTelemetry({
            schoolId: req.user!.schoolId,
            succeeded: true,
            hasImage: Boolean(effectiveParsedImage),
            promptTokens: aiResult.promptTokens,
            completionTokens: aiResult.completionTokens,
            difficulty: aiResult.difficulty,
            latencyMs: turnMeta?.latencyMs,
            estimatedCostUsd: actualUsd,
          });
          logAnswerRoutingTelemetry({ schoolId: req.user!.schoolId, aiResult });
        },
      });
    } catch (streamErr) {
      console.error('[Message stream error]', streamErr instanceof Error ? streamErr.message : 'Stream failed');
      await cleanupOrphanTurn();
      return;
    }

  } catch (err) {
    const errMsg =
      err instanceof Error
        ? err.message
        : (err as { message?: string })?.message || 'Error';
    console.error('[Message send]', errMsg);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed to process message' });
    }
  } finally {
    await reconcileBudgetReservation({ requestId: quota.requestId, status: 'released' });
    if (inFlightKey) inFlightRequests.delete(inFlightKey);
  }
}

async function handleDemoMessage(
  req: Request,
  res: Response,
  conversationId: string,
  content: string,
  explanationMode: string,
  parsedImage: ParsedImage | null,
  imageBase64?: string,
  language?: string,
  referenceMessageId?: string,
  referenceAttachmentId?: string,
  clientRequestId?: string,
  budgetRequestId?: string
) {
  const userId = req.user!.id;
  const convo = demoStore.conversations.find(
    (c) => c.id === conversationId && c.studentId === userId
  );

  if (!convo) {
    return res.status(404).json({ success: false, error: 'Conversation not found' });
  }

  const canonicalSubject = findDemoSubject(convo.subjectId);
  const subjectName = canonicalSubject?.name ?? convo.subjectName;
  const classLevel = canonicalSubject?.classLevel ?? convo.classLevel;

  if (!subjectName || (classLevel !== 11 && classLevel !== 12)) {
    return res.status(400).json({ success: false, error: 'Invalid subject metadata for conversation' });
  }

  const inFlightKey = clientRequestId ? `${conversationId}:${clientRequestId}` : null;

  // Idempotency replay if this clientRequestId already completed
  if (clientRequestId) {
    const existingAi = convo.messages.find(
      (m) => m.role === 'assistant' && m.clientRequestId === clientRequestId
    );
    if (existingAi) {
      replaySavedSseResponse(res, existingAi.content, {
        groundingStatus: existingAi.groundingStatus,
        citations: existingAi.citations ?? [],
        visuals: existingAi.visuals ?? [],
        clientRequestId,
      });
      return;
    }
  }

  // Resolve exact referenced attachment (for mode changes / follow-ups on earlier images)
  let resolvedRefAttachmentId: string | undefined;
  let referencedImageDataUrl: string | undefined;
  let referencedParsedImage: ParsedImage | null = null;

  if (!parsedImage && (referenceAttachmentId || referenceMessageId)) {
    let targetAttId = referenceAttachmentId;
    if (!targetAttId && referenceMessageId) {
      const refMsg = convo.messages.find((m) => m.id === referenceMessageId);
      targetAttId =
        refMsg?.attachment?.id ||
        refMsg?.referenceAttachmentId ||
        refMsg?.imageUrl?.split('/').pop();
    }

    if (targetAttId) {
      const att = demoStore.attachments.get(targetAttId);
      if (
        !att ||
        att.conversationId !== conversationId ||
        att.studentId !== userId ||
        att.schoolId !== req.user!.schoolId
      ) {
        return res.status(403).json({
          success: false,
          error: 'Access denied to referenced attachment.',
        });
      }
      const b64 = att.buffer.toString('base64');
      resolvedRefAttachmentId = att.id;
      referencedImageDataUrl = `data:${att.mimeType};base64,${b64}`;
      referencedParsedImage = {
        mimeType: att.mimeType,
        data: b64,
        byteLength: att.sizeBytes,
      };
    }
  }

  const chapterName =
    convo.chapterName ??
    (convo.chapterId ? findDemoChapter(convo.subjectId, convo.chapterId)?.name : undefined);

  const { targetLanguage } = resolveResponseLanguage(content, language, convo.language);
  if (language && ['auto', 'english', 'gujarati', 'hindi'].includes(language)) {
    convo.language = language;
  }

  if (inFlightKey) inFlightRequests.add(inFlightKey);

  let userMsgId = uuidv4();
  let createdUserMsg = false;
  let attachmentId: string | undefined;
  let attachmentMeta: { id: string; mimeType: string; sizeBytes: number; url: string } | null = null;

  const existingUserMsg = clientRequestId
    ? convo.messages.find((m) => m.role === 'user' && m.clientRequestId === clientRequestId)
    : undefined;

  if (existingUserMsg) {
    userMsgId = existingUserMsg.id;
    if (!resolvedRefAttachmentId && existingUserMsg.referenceAttachmentId) {
      resolvedRefAttachmentId = existingUserMsg.referenceAttachmentId;
    }
  } else {
    if (parsedImage) {
      attachmentId = uuidv4();
      const url = `/api/v1/attachments/${attachmentId}`;
      demoStore.attachments.set(attachmentId, {
        id: attachmentId,
        schoolId: req.user!.schoolId,
        studentId: userId,
        conversationId,
        messageId: userMsgId,
        mimeType: parsedImage.mimeType,
        sizeBytes: parsedImage.byteLength,
        buffer: Buffer.from(parsedImage.data, 'base64'),
        createdAt: new Date().toISOString(),
      });
      attachmentMeta = {
        id: attachmentId,
        mimeType: parsedImage.mimeType,
        sizeBytes: parsedImage.byteLength,
        url,
      };
    }

    // Save user message BEFORE AI call (without raw base64 in content)
    convo.messages.push({
      id: userMsgId,
      conversationId,
      role: 'user',
      content: content.trim() || '[Image question]',
      explanationMode,
      imageUrl: attachmentMeta?.url,
      attachment: attachmentMeta,
      replyToMessageId: referenceMessageId,
      referenceAttachmentId: attachmentId || resolvedRefAttachmentId,
      clientRequestId,
      isFlagged: false,
      createdAt: new Date().toISOString(),
    });
    convo.updatedAt = new Date().toISOString();
    createdUserMsg = true;
  }

  // Build history excluding the active user message (it becomes newMessage)
  const recentMsgs = convo.messages.filter((m) => m.id !== userMsgId).slice(-10);
  const recentImgIds = new Set(
    !parsedImage && !referencedImageDataUrl
      ? recentMsgs
          .filter((m) => m.role === 'user' && m.attachment?.id)
          .slice(-1)
          .map((m) => m.attachment!.id)
      : []
  );

  const history: HistoryTurn[] = recentMsgs.map((m) => {
    const turn: HistoryTurn = {
      role: m.role as 'user' | 'assistant',
      content: m.content,
    };
    if (m.attachment?.id && recentImgIds.has(m.attachment.id)) {
      const att = demoStore.attachments.get(m.attachment.id);
      if (att) {
        turn.imageBase64 = `data:${att.mimeType};base64,${att.buffer.toString('base64')}`;
      }
    }
    return turn;
  });

  let cleanedUpDemo = false;
  const cleanupDemoOrphanTurn = async () => {
    if (cleanedUpDemo || !createdUserMsg) return;
    cleanedUpDemo = true;
    const idx = convo.messages.findIndex((m) => m.id === userMsgId);
    if (idx !== -1) convo.messages.splice(idx, 1);
    if (attachmentId) demoStore.attachments.delete(attachmentId);
  };

  try {
    const effectiveParsedImage = parsedImage || referencedParsedImage;
    const effectiveImageBase64 = imageBase64 || referencedImageDataUrl;

    await executeSseDoubtTurn(res, {
      schoolId: req.user!.schoolId,
      classLevel: classLevel as 11 | 12,
      subjectName,
      chapterName,
      language: targetLanguage,
      explanationMode: explanationMode as ExplanationMode,
      content,
      history,
      effectiveParsedImage,
      effectiveImageBase64,
      clientRequestId,
      onBeforeError: cleanupDemoOrphanTurn,
      onPersistStrictBlock: async (unverifiedNotice) => {
        convo.messages.push({
          id: uuidv4(),
          conversationId,
          role: 'assistant',
          content: unverifiedNotice,
          explanationMode,
          replyToMessageId: userMsgId,
          clientRequestId,
          groundingStatus: 'unverified',
          citations: [],
          isFlagged: false,
          createdAt: new Date().toISOString(),
        });
        convo.updatedAt = new Date().toISOString();
      },
      onPersistAiResult: async (aiResult, rag, visuals, turnMeta) => {
        convo.messages.push({
          id: uuidv4(),
          conversationId,
          role: 'assistant',
          content: aiResult.content,
          explanationMode,
          replyToMessageId: userMsgId,
          clientRequestId,
          groundingStatus: rag.groundingStatus,
          citations: rag.citations,
          visuals: visuals.length > 0 ? visuals : undefined,
          isFlagged: false,
          createdAt: new Date().toISOString(),
        });
        convo.updatedAt = new Date().toISOString();
        const totalTokens = aiResult.promptTokens + aiResult.completionTokens;
        const actualUsd = aiResult.estimatedCostUsd ?? 0;
        demoStore.tokenUsage.push({
          id: uuidv4(),
          schoolId: req.user!.schoolId,
          studentId: userId,
          conversationId,
          requestId: budgetRequestId || clientRequestId,
          provider: aiResult.provider || (aiResult.isDemo ? 'demo' : 'unknown'),
          difficulty: aiResult.difficulty,
          promptTokens: aiResult.promptTokens,
          completionTokens: aiResult.completionTokens,
          estimatedCostUsd: actualUsd,
          isEstimatedCost: aiResult.isEstimatedCost ?? !aiResult.isDemo,
          latencyMs: turnMeta?.latencyMs,
          status: 'succeeded',
          usedOcr: turnMeta?.usedOcr ?? Boolean(effectiveParsedImage),
          usedRag: turnMeta?.usedRag ?? (rag.groundingStatus === 'approved_school_sources'),
          retryCount: aiResult.retryCount ?? 0,
          escalationReason: aiResult.escalationReason,
          model: aiResult.model,
          createdAt: new Date().toISOString(),
        });
        if (budgetRequestId) {
          await reconcileBudgetReservation({
            requestId: budgetRequestId,
            status: 'reconciled',
            actualTokens: totalTokens,
            actualUsd,
          });
        }
        recordAiCallTelemetry({
          schoolId: req.user!.schoolId,
          succeeded: true,
          hasImage: Boolean(effectiveParsedImage),
          promptTokens: aiResult.promptTokens,
          completionTokens: aiResult.completionTokens,
          difficulty: aiResult.difficulty,
          latencyMs: turnMeta?.latencyMs,
          estimatedCostUsd: actualUsd,
        });
        logAnswerRoutingTelemetry({ schoolId: req.user!.schoolId, aiResult });
      },
    });
  } catch (err) {
    console.error('[Demo stream error]', err instanceof Error ? err.message : 'Stream failed');
    await cleanupDemoOrphanTurn();
    return;
  } finally {
    if (inFlightKey) inFlightRequests.delete(inFlightKey);
  }
}

export async function getMessages(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const userSchoolId = req.user!.schoolId;

  if (isDemoMode) {
    const convo = demoStore.conversations.find((c) => c.id === conversationId);
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    if (convo.schoolId !== userSchoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    if (userRole === 'student' && convo.studentId !== userId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const sentCorrections = await getSentCorrectionsForConversation(conversationId, userSchoolId);
    const enriched = convo.messages.map((m) => ({
      ...m,
      teacherCorrection: m.role === 'assistant' ? (sentCorrections.get(m.id) ?? null) : undefined,
    }));
    if (userRole === 'teacher' || isSchoolAdminRole(userRole)) {
      const scopedMessages = extractFlaggedReviewMessages(enriched);
      if (scopedMessages.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Private student conversations cannot be accessed unless flagged for review',
        });
      }
      return res.json({ success: true, data: scopedMessages });
    }
    return res.json({ success: true, data: enriched });
  }

  try {
    // Verify school boundary first
    const { data: convoRow } = await supabase!
      .from('conversations')
      .select('id, student_id, school_id')
      .eq('id', conversationId)
      .eq('school_id', userSchoolId)
      .single();

    if (!convoRow) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    if (userRole === 'student' && convoRow.student_id !== userId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const { data, error } = await supabase!
      .from('messages')
      .select('*')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true });

    if (error) throw error;

    const { data: attachments } = await supabase!
      .from('message_attachments')
      .select('id, message_id, mime_type, size_bytes')
      .eq('conversation_id', conversationId);

    const attByMsg = new Map<string, ReturnType<typeof mapAttachmentRow>>();
    for (const att of attachments || []) {
      const rec = att as Record<string, unknown>;
      attByMsg.set(rec.message_id as string, mapAttachmentRow(rec));
    }

    const sentCorrections = await getSentCorrectionsForConversation(conversationId, userSchoolId);
    const mapped = (data || []).map((m) => {
      const rec = m as Record<string, unknown>;
      const base = mapMessageRow(rec, attByMsg.get(rec.id as string) ?? null);
      return {
        ...base,
        teacherCorrection: base.role === 'assistant' ? (sentCorrections.get(base.id) ?? null) : undefined,
      };
    });

    if (userRole === 'teacher' || isSchoolAdminRole(userRole)) {
      const scopedMessages = extractFlaggedReviewMessages(mapped);
      if (scopedMessages.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Private student conversations cannot be accessed unless flagged for review',
        });
      }
      return res.json({ success: true, data: scopedMessages });
    }

    return res.json({ success: true, data: mapped });
  } catch (err) {
    console.error('[Messages GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch messages' });
  }
}

export async function flagMessage(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const messageId = req.params['messageId'] as string;
  const userId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const convo = demoStore.conversations.find((c) => c.id === conversationId);
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    if (convo.studentId !== userId || convo.schoolId !== schoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const msg = convo.messages.find((m) => m.id === messageId);
    if (!msg) {
      return res.status(404).json({ success: false, error: 'Message not found' });
    }
    if (msg.role !== 'assistant') {
      return res.status(400).json({ success: false, error: 'Only AI assistant answers can be flagged for review' });
    }
    const category = normalizeReportCategory('incorrect');
    const nowIso = new Date().toISOString();
    msg.isFlagged = true;
    if (!demoStore.reportEvidences.some((ev) => ev.messageId === messageId)) {
      const msgIdx = convo.messages.findIndex((m) => m.id === messageId);
      let qMsg = msg.replyToMessageId ? convo.messages.find((m) => m.id === msg.replyToMessageId) : undefined;
      if (!qMsg || qMsg.role !== 'user') {
        qMsg = convo.messages.slice(0, Math.max(0, msgIdx)).reverse().find((m) => m.role === 'user');
      }
      demoStore.reportEvidences.push(
        buildFrozenReportSnapshot({
          id: uuidv4(),
          schoolId,
          conversationId,
          messageId,
          questionMessageId: qMsg?.id,
          questionContent: qMsg?.content,
          questionImageUrl: qMsg?.imageUrl ?? qMsg?.attachment?.url,
          answerContent: msg.content,
          answerCreatedAt: msg.createdAt,
          groundingStatus: msg.groundingStatus,
          citations: msg.citations,
          visuals: msg.visuals,
          reportCategory: category,
          reportedAt: nowIso,
        })
      );
    }
    demoStore.feedbacks.push({
      id: uuidv4(),
      messageId,
      conversationId,
      studentId: userId,
      schoolId,
      feedbackType: 'incorrect',
      comment: formatCategoryComment(category) || undefined,
      createdAt: nowIso,
    });
    return res.json({ success: true, message: 'Message flagged for review' });
  }

  if (!isUuid(conversationId) || !isUuid(messageId)) {
    return res.status(404).json({ success: false, error: 'Message not found' });
  }

  try {
    // Verify the student owns the conversation that contains this message
    const convo = await authorizeConversationAccess(
      conversationId,
      userId,
      req.user!.role,
      schoolId
    );

    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }

    // Verify the message belongs to the conversation AND is an assistant message
    const { data: msg } = await supabase!
      .from('messages')
      .select('id, role, content, grounding_status, citations, visuals, reply_to_message_id, created_at')
      .eq('id', messageId)
      .eq('conversation_id', conversationId)
      .single();

    if (!msg) {
      return res.status(404).json({ success: false, error: 'Message not found in this conversation' });
    }
    if (msg.role !== 'assistant') {
      return res.status(400).json({ success: false, error: 'Only AI assistant answers can be flagged for review' });
    }

    const { error: flagErr } = await supabase!
      .from('messages')
      .update({ is_flagged: true })
      .eq('id', messageId)
      .eq('conversation_id', conversationId);
    if (flagErr) throw flagErr;

    const category = normalizeReportCategory('incorrect');
    const { error: fbErr } = await supabase!.from('answer_feedback').insert({
      id: uuidv4(),
      message_id: messageId,
      student_id: userId,
      feedback_type: 'incorrect',
      comment: formatCategoryComment(category),
    });
    if (fbErr) throw fbErr;

    // Persist immutable evidence snapshot when Migration 007 table exists (safe skip if pending review)
    try {
      let questionRow: Record<string, unknown> | null = null;
      if (msg.reply_to_message_id) {
        const { data: qData } = await supabase!
          .from('messages')
          .select('id, content, image_url')
          .eq('id', msg.reply_to_message_id)
          .maybeSingle();
        questionRow = (qData as Record<string, unknown> | null) ?? null;
      }
      await supabase!.from('reported_answer_evidence').insert({
        id: uuidv4(),
        school_id: schoolId,
        conversation_id: conversationId,
        message_id: messageId,
        student_id: userId,
        question_message_id: (questionRow?.id as string | undefined) ?? null,
        question_content: (questionRow?.content as string | undefined) ?? null,
        question_image_url: (questionRow?.image_url as string | undefined) ?? null,
        answer_content: msg.content,
        answer_created_at: msg.created_at,
        grounding_status: msg.grounding_status ?? null,
        citations: Array.isArray(msg.citations) ? msg.citations : [],
        visuals: Array.isArray(msg.visuals) ? msg.visuals : [],
        report_category: category,
        report_reason: null,
      });
    } catch { /* Non-fatal if Migration 007 is awaiting cloud approval */ }

    return res.json({ success: true, message: 'Message flagged for review' });
  } catch (err) {
    console.error('[Flag message PATCH]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to flag message' });
  }
}

export async function submitMessageFeedback(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const messageId = req.params['messageId'] as string;
  const { feedbackType, reportCategory, comment } = req.body as {
    feedbackType: 'incorrect' | 'unclear' | 'helpful';
    reportCategory?: ReportCategory;
    comment?: string;
  };
  const userId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const convo = demoStore.conversations.find((c) => c.id === conversationId);
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    if (convo.studentId !== userId || convo.schoolId !== schoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const msg = convo.messages.find((m) => m.id === messageId);
    if (!msg) {
      return res.status(404).json({ success: false, error: 'Message not found' });
    }
    if (msg.role !== 'assistant') {
      return res.status(400).json({ success: false, error: 'Feedback is only supported on AI assistant answers' });
    }

    const nowIso = new Date().toISOString();
    const resolvedCategory = normalizeReportCategory(feedbackType, reportCategory);
    if (feedbackType === 'incorrect' || feedbackType === 'unclear') {
      msg.isFlagged = true;
      if (!demoStore.reportEvidences.some((ev) => ev.messageId === messageId)) {
        const msgIdx = convo.messages.findIndex((m) => m.id === messageId);
        let qMsg = msg.replyToMessageId ? convo.messages.find((m) => m.id === msg.replyToMessageId) : undefined;
        if (!qMsg || qMsg.role !== 'user') {
          qMsg = convo.messages.slice(0, Math.max(0, msgIdx)).reverse().find((m) => m.role === 'user');
        }
        demoStore.reportEvidences.push(
          buildFrozenReportSnapshot({
            id: uuidv4(),
            schoolId,
            conversationId,
            messageId,
            questionMessageId: qMsg?.id,
            questionContent: qMsg?.content,
            questionImageUrl: qMsg?.imageUrl ?? qMsg?.attachment?.url,
            answerContent: msg.content,
            answerCreatedAt: msg.createdAt,
            groundingStatus: msg.groundingStatus,
            citations: msg.citations,
            visuals: msg.visuals,
            reportCategory: resolvedCategory,
            reportReason: comment?.trim() || undefined,
            reportedAt: nowIso,
          })
        );
      }
    }

    const entry = {
      id: uuidv4(),
      messageId,
      conversationId,
      studentId: userId,
      schoolId,
      feedbackType,
      comment: feedbackType === 'helpful' ? comment : formatCategoryComment(resolvedCategory, comment) || undefined,
      createdAt: nowIso,
    };
    demoStore.feedbacks.push(entry);
    return res.status(201).json({ success: true, data: entry });
  }

  try {
    const convo = await authorizeConversationAccess(
      conversationId,
      userId,
      req.user!.role,
      schoolId
    );
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }

    const { data: msg } = await supabase!
      .from('messages')
      .select('id, role, content, grounding_status, citations, visuals, reply_to_message_id, created_at')
      .eq('id', messageId)
      .eq('conversation_id', conversationId)
      .single();

    if (!msg) {
      return res.status(404).json({ success: false, error: 'Message not found in this conversation' });
    }
    if (msg.role !== 'assistant') {
      return res.status(400).json({ success: false, error: 'Feedback is only supported on AI assistant answers' });
    }

    const resolvedCategory = normalizeReportCategory(feedbackType, reportCategory);
    if (feedbackType === 'incorrect' || feedbackType === 'unclear') {
      const { error: flagErr } = await supabase!
        .from('messages')
        .update({ is_flagged: true })
        .eq('id', messageId)
        .eq('conversation_id', conversationId);
      if (flagErr) throw flagErr;
    }

    const storedComment =
      feedbackType === 'helpful'
        ? comment || null
        : formatCategoryComment(resolvedCategory, comment);

    const { data, error } = await supabase!
      .from('answer_feedback')
      .insert({
        id: uuidv4(),
        message_id: messageId,
        student_id: userId,
        feedback_type: feedbackType,
        comment: storedComment,
      })
      .select()
      .single();

    if (error) throw error;

    if (feedbackType === 'incorrect' || feedbackType === 'unclear') {
      try {
        let questionRow: Record<string, unknown> | null = null;
        if (msg.reply_to_message_id) {
          const { data: qData } = await supabase!
            .from('messages')
            .select('id, content, image_url')
            .eq('id', msg.reply_to_message_id)
            .maybeSingle();
          questionRow = (qData as Record<string, unknown> | null) ?? null;
        }
        await supabase!.from('reported_answer_evidence').insert({
          id: uuidv4(),
          school_id: schoolId,
          conversation_id: conversationId,
          message_id: messageId,
          student_id: userId,
          question_message_id: (questionRow?.id as string | undefined) ?? null,
          question_content: (questionRow?.content as string | undefined) ?? null,
          question_image_url: (questionRow?.image_url as string | undefined) ?? null,
          answer_content: msg.content,
          answer_created_at: msg.created_at,
          grounding_status: msg.grounding_status ?? null,
          citations: Array.isArray(msg.citations) ? msg.citations : [],
          visuals: Array.isArray(msg.visuals) ? msg.visuals : [],
          report_category: resolvedCategory,
          report_reason: comment?.trim() || null,
        });
      } catch { /* Non-fatal if Migration 007 is awaiting cloud approval */ }
    }
    const row = data as Record<string, unknown>;
    return res.status(201).json({
      success: true,
      data: {
        id: row.id,
        messageId: row.message_id,
        studentId: row.student_id,
        feedbackType: row.feedback_type,
        comment: (row.comment as string | null) ?? undefined,
        createdAt: row.created_at,
      },
    });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to submit feedback' });
  }
}
