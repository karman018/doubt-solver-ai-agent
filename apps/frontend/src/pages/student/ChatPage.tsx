import { useEffect, useRef, useState, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, ChevronDown, AlertCircle, CheckCircle, RefreshCw, Globe, RotateCcw, Edit3 } from 'lucide-react';
import { conversationApi, messageApi, savedApi, subjectApi } from '../../services/api';
import { useChatStore, type ChatLanguage } from '../../store/chatStore';
import MessageBubble from '../../components/chat/MessageBubble';
import TypingIndicator, { type StreamState } from '../../components/chat/TypingIndicator';
import ChatInput from '../../components/chat/ChatInput';
import { Message, type ReportCategory } from '@doubtsolver/shared';
import { SUBJECT_ICONS } from '../../lib/utils';

// Normalize conversation data — backend can return either camelCase (demo) or
// snake_case (Supabase). This function produces a consistent shape.
// Demo conversations now carry explicit subjectName + classLevel fields,
// so we never fall back to a hardcoded default.
function normalizeConvoData(raw: Record<string, unknown>) {
  // Supabase join: raw.subjects = { name, class_level }
  const subjectsJoin =
    (raw.subjects as { name?: string; class_level?: number } | null) ||
    null;
  const subjectObj =
    (raw.subject as { name?: string; classLevel?: number } | null) ||
    null;

  // Prefer explicit fields (demo mode) over join (Supabase mode)
  const subjectName =
    (raw.subjectName as string | undefined) ||
    subjectsJoin?.name ||
    subjectObj?.name ||
    'Unknown Subject';

  const classLevel =
    (raw.classLevel as number | undefined) ||
    subjectsJoin?.class_level ||
    subjectObj?.classLevel ||
    null; // null = unknown, never default to 12 silently

  return {
    id: raw.id as string,
    title: raw.title as string,
    language: (raw.language as string) || 'auto',
    subjectId: (raw.subjectId || raw.subject_id) as string,
    chapterId: (raw.chapterId || raw.chapter_id) as string | undefined,
    subjectName,
    classLevel: classLevel as number | null,
    chapterName:
      (raw.chapterName as string | undefined) ||
      (raw.chapters as { name?: string } | null)?.name ||
      (raw.chapter as { name?: string } | null)?.name,
    messages: (raw.messages as Message[]) || [],
  };
}

const LANGUAGE_LABELS: Record<ChatLanguage, string> = {
  auto: 'Auto',
  english: 'English',
  gujarati: 'ગુજરાતી',
  hindi: 'हिंदी',
};

export default function ChatPage() {
  const { conversationId } = useParams<{ conversationId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navState =
    (location.state as { initialMode?: string; initialPrompt?: string; highlightMessageId?: string } | null) ||
    null;
  const queryClient = useQueryClient();
  const { selection, setSelection, isStreaming, streamingContent, setStreaming, appendStreamChunk, clearStreamContent } =
    useChatStore();

  const [messages, setMessages] = useState<Message[]>([]);
  const [streamState, setStreamState] = useState<StreamState>('idle');
  const [streamError, setStreamError] = useState('');
  const [cancelledNotice, setCancelledNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');
  const [lastFinishReason, setLastFinishReason] = useState('STOP');
  const [lastMode, setLastMode] = useState(navState?.initialMode || 'detailed');
  const [failedDraft, setFailedDraft] = useState<{
    content: string;
    mode: string;
    imageBase64?: string;
    partialText?: string;
    clientRequestId?: string;
    reference?: { referenceMessageId?: string; referenceAttachmentId?: string };
  } | null>(null);
  const [restoredDraft, setRestoredDraft] = useState<{
    content: string;
    mode: string;
    imageBase64?: string;
    reference?: { referenceMessageId?: string; referenceAttachmentId?: string };
    key: number;
  } | null>(null);
  const [pendingReference, setPendingReference] = useState<{
    referenceMessageId?: string;
    referenceAttachmentId?: string;
  } | undefined>(undefined);
  const [savedMessageIds, setSavedMessageIds] = useState<Record<string, boolean>>({});
  const [helpfulMessageIds, setHelpfulMessageIds] = useState<Record<string, boolean>>({});
  const autoTriggeredRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showChapterSelect, setShowChapterSelect] = useState(false);
  const [showLanguageSelect, setShowLanguageSelect] = useState(false);
  const [selectedLanguage, setSelectedLanguage] = useState<ChatLanguage>(selection.language);
  const [selectedChapter, setSelectedChapter] = useState<{ id: string; name: string } | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chapterDropdownRef = useRef<HTMLDivElement>(null);
  const languageDropdownRef = useRef<HTMLDivElement>(null);

  // Load conversation
  const { data: rawConvoData, isLoading, isError } = useQuery({
    queryKey: ['conversation', conversationId],
    queryFn: () => conversationApi.get(conversationId!),
    select: (res) => res.data.data,
    enabled: !!conversationId,
    retry: 1,
  });

  const convoData = rawConvoData ? normalizeConvoData(rawConvoData as Record<string, unknown>) : null;

  // Load chapters for the conversation's subject
  const { data: chaptersData } = useQuery({
    queryKey: ['chapters', convoData?.subjectId],
    queryFn: () => subjectApi.chapters(convoData!.subjectId),
    select: (res) => res.data.data as Array<{ id: string; name: string; chapterNumber: number }>,
    enabled: !!convoData?.subjectId,
  });

  // Hydrate saved message badges for this conversation
  const { data: savedList } = useQuery({
    queryKey: ['saved'],
    queryFn: () => savedApi.list(),
    select: (res) => res.data.data as Array<{ messageId?: string }>,
  });

  useEffect(() => {
    if (!savedList) return;
    const map: Record<string, boolean> = {};
    for (const item of savedList) {
      if (item.messageId) map[item.messageId] = true;
    }
    setSavedMessageIds((prev) => ({ ...map, ...prev }));
  }, [savedList]);

  // Reset local state and abort any active stream when switching conversations or unmounting
  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setMessages([]);
    setSelectedChapter(null);
    setStreamState('idle');
    setStreamError('');
    setCancelledNotice('');
    setActionError('');
    setFailedDraft(null);
    setRestoredDraft(null);
    setPendingReference(undefined);
    setLastFinishReason('STOP');
    setShowChapterSelect(false);
    setShowLanguageSelect(false);
    setStreaming(false);
    clearStreamContent();
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      abortControllerRef.current?.abort();
    };
  }, [conversationId, clearStreamContent, setStreaming]);

  // Sync messages from server cleanly without clobbering freshly completed optimistic turns
  useEffect(() => {
    if (!convoData || isStreaming) return;
    setMessages((prev) => {
      if (prev.length === 0) return convoData.messages;
      const serverIds = new Set(convoData.messages.map((m) => m.id));
      const allPrevKnown = prev.every((m) => serverIds.has(m.id) || m.id.startsWith('temp-'));
      if (convoData.messages.length >= prev.length || !allPrevKnown) {
        return convoData.messages;
      }
      return prev;
    });
  }, [convoData, isStreaming]);

  // Sync conversation language from server
  useEffect(() => {
    if (convoData?.language && ['auto', 'english', 'gujarati', 'hindi'].includes(convoData.language)) {
      setSelectedLanguage(convoData.language as ChatLanguage);
    }
  }, [convoData?.language]);

  // Set initial chapter from conversation data
  useEffect(() => {
    if (convoData?.chapterId && convoData.chapterName) {
      setSelectedChapter((prev) =>
        prev?.id === convoData.chapterId ? prev : { id: convoData.chapterId!, name: convoData.chapterName! }
      );
    }
  }, [convoData?.chapterId, convoData?.chapterName]);

  // Close dropdowns when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (chapterDropdownRef.current && !chapterDropdownRef.current.contains(e.target as Node)) {
        setShowChapterSelect(false);
      }
      if (languageDropdownRef.current && !languageDropdownRef.current.contains(e.target as Node)) {
        setShowLanguageSelect(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (navState?.highlightMessageId && messages.length > 0) {
      const targetEl = document.getElementById(`msg-${navState.highlightMessageId}`);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, navState?.highlightMessageId]);

  // Update chapter on the conversation when student selects one
  const updateChapterMutation = useMutation({
    mutationFn: ({ chapterId, chapterName }: { chapterId: string; chapterName: string }) =>
      conversationApi.updateChapter(conversationId!, chapterId, chapterName),
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
    },
    onError: () => {
      setActionError('Failed to update chapter selection. Please try again.');
    },
  });

  const showToast = useCallback((msg: string, ms = 2500) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setSaveSuccess(msg);
    toastTimerRef.current = setTimeout(() => setSaveSuccess(''), ms);
  }, []);

  const saveAnswerMutation = useMutation({
    mutationFn: ({ messageId, note }: { messageId: string; note?: string }) =>
      savedApi.save(messageId, note),
    onSuccess: (_res, { messageId }) => {
      setActionError('');
      setSavedMessageIds((prev) => ({ ...prev, [messageId]: true }));
      showToast('Answer saved!');
      queryClient.invalidateQueries({ queryKey: ['saved'] });
    },
    onError: (err: unknown, { messageId }) => {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 409) {
        setSavedMessageIds((prev) => ({ ...prev, [messageId]: true }));
        showToast('Already in your Saved Answers');
      } else {
        setSaveSuccess('');
        setActionError('Could not save answer. Please try again.');
      }
    },
  });

  const flagMessageMutation = useMutation({
    mutationFn: ({
      messageId,
      feedbackType = 'incorrect',
      comment,
      reportCategory,
    }: {
      messageId: string;
      feedbackType?: 'incorrect' | 'unclear';
      comment?: string;
      reportCategory?: ReportCategory;
    }) => messageApi.feedback(conversationId!, messageId, feedbackType, comment, reportCategory),
    onSuccess: (_res, { messageId }) => {
      setActionError('');
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, isFlagged: true } : m)));
      showToast('Response reported for teacher review.');
      queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
    },
    onError: () => {
      setActionError('Failed to report response. Please try again.');
    },
  });

  const helpfulFeedbackMutation = useMutation({
    mutationFn: (messageId: string) => messageApi.feedback(conversationId!, messageId, 'helpful'),
    onSuccess: (_res, messageId) => {
      setActionError('');
      setHelpfulMessageIds((prev) => ({ ...prev, [messageId]: true }));
      showToast('Thanks for your feedback!', 2000);
    },
    onError: () => {
      setActionError('Could not submit feedback. Please try again.');
    },
  });

  // Update language on the conversation when student switches it
  const updateLanguageMutation = useMutation({
    mutationFn: (language: ChatLanguage) =>
      conversationApi.updateLanguage(conversationId!, language),
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
    },
    onError: () => {
      setActionError('Failed to save language preference.');
    },
  });

  function handleLanguageSelect(lang: ChatLanguage) {
    setSelectedLanguage(lang);
    setSelection({ language: lang });
    setShowLanguageSelect(false);
    updateLanguageMutation.mutate(lang);
  }

  function handleChapterSelect(ch: { id: string; name: string }) {
    setSelectedChapter(ch);
    setShowChapterSelect(false);
    updateChapterMutation.mutate({ chapterId: ch.id, chapterName: ch.name });
  }

  const handleCancelStream = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const handleSend = useCallback(
    async (
      content: string,
      mode: string,
      imageBase64?: string,
      reference?: { referenceMessageId?: string; referenceAttachmentId?: string; clientRequestId?: string }
    ) => {
      if (!conversationId) return;
      if (useChatStore.getState().isStreaming) return;

      const requestId =
        reference?.clientRequestId ||
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

      const effectiveRef = reference || pendingReference;
      setPendingReference(undefined);
      setStreamError('');
      setCancelledNotice('');
      setActionError('');
      setFailedDraft(null);
      setLastMode(mode);
      setStreamState('sending');

      const controller = new AbortController();
      abortControllerRef.current = controller;

      // Optimistic: add user message immediately so UI feels instant
      const tempId = `temp-user-${Date.now()}`;
      const userMsg: Message = {
        id: tempId,
        conversationId,
        role: 'user',
        content: content || '[Image question]',
        imageUrl: imageBase64,
        referenceAttachmentId: effectiveRef?.referenceAttachmentId,
        clientRequestId: requestId,
        isFlagged: false,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMsg]);

      setStreaming(true);
      clearStreamContent();

      try {
        await messageApi.send(
          conversationId,
          {
            content,
            explanationMode: mode,
            imageBase64,
            language: selectedLanguage,
            referenceMessageId: effectiveRef?.referenceMessageId,
            referenceAttachmentId: effectiveRef?.referenceAttachmentId,
            clientRequestId: requestId,
          },
        (delta) => {
          setStreamState((prev) => (prev === 'saving' ? 'saving' : 'streaming'));
          appendStreamChunk(delta);
        },
        (finishReason, doneMeta) => {
          abortControllerRef.current = null;
          const finalText = useChatStore.getState().streamingContent;
          if (finalText.trim()) {
            const tempAiMsg: Message = {
              id: `temp-ai-${Date.now()}`,
              conversationId,
              role: 'assistant',
              content: finalText,
              explanationMode: mode as Message['explanationMode'],
              replyToMessageId: tempId,
              clientRequestId: requestId,
              groundingStatus: doneMeta?.groundingStatus,
              citations: doneMeta?.citations,
              visuals: doneMeta?.visuals,
              isFlagged: false,
              createdAt: new Date().toISOString(),
            };
            setMessages((prev) => [...prev, tempAiMsg]);
          }
          setLastFinishReason(finishReason);
          setStreamState(finishReason === 'STOP' ? 'completed' : 'incomplete');
          setStreaming(false);
          clearStreamContent();
          queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
        },
        (err, info) => {
          abortControllerRef.current = null;
          const partialText = info?.partial ? useChatStore.getState().streamingContent : undefined;
          setStreamState(info?.cancelled ? 'cancelled' : info?.partial ? 'incomplete' : 'failed');
          setStreaming(false);
          clearStreamContent();
          setMessages((prev) => prev.filter((m) => m.id !== tempId));
          setFailedDraft({
            content,
            mode,
            imageBase64,
            partialText,
            clientRequestId: requestId,
            reference: effectiveRef
              ? {
                  referenceMessageId: effectiveRef.referenceMessageId,
                  referenceAttachmentId: effectiveRef.referenceAttachmentId,
                }
              : undefined,
          });
          if (info?.cancelled) {
            setCancelledNotice('Generation stopped. Your question draft is kept below if you want to resend or edit.');
          } else {
            setStreamError(err);
          }
        },
        controller.signal,
        (status) => {
          if (status === 'reading_image') setStreamState('reading_image');
          else if (status === 'searching_curriculum') setStreamState('searching_curriculum');
          else if (status === 'waiting' || status === 'accepted') setStreamState('waiting_for_ai');
          else if (status === 'streaming') setStreamState('streaming');
          else if (status === 'saving') setStreamState('saving');
        }
      );
    } catch {
      abortControllerRef.current = null;
      setStreaming(false);
      clearStreamContent();
      setStreamState('failed');
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setFailedDraft({
        content,
        mode,
        imageBase64,
        clientRequestId: requestId,
        reference: effectiveRef
          ? {
              referenceMessageId: effectiveRef.referenceMessageId,
              referenceAttachmentId: effectiveRef.referenceAttachmentId,
            }
          : undefined,
      });
      setStreamError('Failed to send message. Please try again.');
    }
  }, [conversationId, pendingReference, selectedLanguage, setStreaming, clearStreamContent, appendStreamChunk, queryClient]);

  function handleRetryFailed() {
    if (!failedDraft || isStreaming) return;
    const draft = failedDraft;
    setFailedDraft(null);
    setCancelledNotice('');
    handleSend(draft.content, draft.mode, draft.imageBase64, {
      ...draft.reference,
      clientRequestId: draft.clientRequestId,
    });
  }

  function handleEditFailedDraft() {
    if (!failedDraft) return;
    setPendingReference(failedDraft.reference);
    setRestoredDraft({
      content: failedDraft.content,
      mode: failedDraft.mode,
      imageBase64: failedDraft.imageBase64,
      reference: failedDraft.reference,
      key: Date.now(),
    });
    setFailedDraft(null);
    setStreamError('');
    setCancelledNotice('');
    setStreamState('idle');
  }

  // Mode change: re-ask in new pedagogical style OR generate fresh practice Q
  function handleModeChange(mode: string, aiMessageId: string) {
    if (!conversationId) return;
    if (isStreaming) return;

    const aiMsgIndex = messages.findIndex((m) => m.id === aiMessageId);
    if (aiMsgIndex === -1) return;

    const aiMsg = messages[aiMsgIndex];
    let linkedUserMsg: (Message & { image_url?: string }) | undefined;

    if (aiMsg.replyToMessageId) {
      linkedUserMsg = messages.find((m) => m.id === aiMsg.replyToMessageId && m.role === 'user') as
        | (Message & { image_url?: string })
        | undefined;
    }

    if (!linkedUserMsg) {
      for (let i = aiMsgIndex - 1; i >= 0; i--) {
        if (messages[i].role === 'user') {
          linkedUserMsg = messages[i] as Message & { image_url?: string };
          break;
        }
      }
    }

    if (!linkedUserMsg?.content) return;
    const exactAttachmentId =
      linkedUserMsg.attachment?.id ||
      linkedUserMsg.referenceAttachmentId ||
      (linkedUserMsg.imageUrl?.startsWith('/api/v1/attachments/')
        ? linkedUserMsg.imageUrl.split('/').pop()
        : undefined) ||
      (linkedUserMsg.image_url?.startsWith('/api/v1/attachments/')
        ? linkedUserMsg.image_url.split('/').pop()
        : undefined);

    if (mode === 'practice') {
      const topicSnippet =
        linkedUserMsg.content === '[Image question]' || linkedUserMsg.content === '[Image uploaded]'
          ? 'the concept in this question'
          : `"${linkedUserMsg.content.slice(0, 140)}"`;
      handleSend(
        `Give me one new practice problem similar to ${topicSnippet} in Class ${convoData?.classLevel || 11} ${convoData?.subjectName || 'Science'}. Do not reveal the full solution yet.`,
        'practice',
        undefined,
        {
          referenceMessageId: linkedUserMsg.id,
          referenceAttachmentId: exactAttachmentId,
        }
      );
      return;
    }

    const promptText =
      exactAttachmentId &&
      (linkedUserMsg.content === '[Image question]' || linkedUserMsg.content === '[Image uploaded]')
        ? 'Please re-explain the question shown in the referenced uploaded image.'
        : linkedUserMsg.content;

    handleSend(promptText, mode, undefined, {
      referenceMessageId: linkedUserMsg.id,
      referenceAttachmentId: exactAttachmentId,
    });
  }

  // Auto-trigger initial practice prompt if launched from PracticePage and clear navState
  useEffect(() => {
    if (
      conversationId &&
      convoData &&
      convoData.messages.length === 0 &&
      navState?.initialPrompt &&
      autoTriggeredRef.current !== conversationId &&
      !isStreaming
    ) {
      autoTriggeredRef.current = conversationId;
      const initPrompt = navState.initialPrompt;
      const initMode = navState.initialMode || 'practice';
      navigate(location.pathname, { replace: true, state: null });
      handleSend(initPrompt, initMode);
    }
  }, [conversationId, convoData, navState?.initialPrompt, navState?.initialMode, isStreaming, handleSend, navigate, location.pathname]);

  // ── Derived state ──────────────────────────────────────────────────────────
  const subjectName = convoData?.subjectName || 'Subject';
  const classLevel = convoData?.classLevel;   // null = unknown — do not default to 12
  const activeChapterName = selectedChapter?.name || convoData?.chapterName;

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm text-gray-500">Loading conversation...</p>
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center">
          <AlertCircle size={32} className="mx-auto mb-3 text-red-400" />
          <p className="text-sm text-gray-600 font-medium">Conversation not found</p>
          <p className="text-xs text-gray-400 mt-1">It may have been deleted or you don't have access.</p>
          <button
            onClick={() => navigate('/')}
            className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium hover:bg-blue-700 transition-colors"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {/* Chat header */}
      <div className="flex items-center gap-3 px-4 py-3 bg-white border-b border-gray-100 flex-shrink-0">
        <button
          onClick={() => navigate('/')}
          className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
        >
          <ArrowLeft size={18} />
        </button>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-lg">{SUBJECT_ICONS[subjectName] || '📚'}</span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-gray-900">
                {classLevel ? `${subjectName} — Class ${classLevel}` : subjectName}
              </p>
              {activeChapterName && (
                <p className="text-xs text-blue-500 truncate">{activeChapterName}</p>
              )}
            </div>
          </div>
        </div>

        {/* Language selector */}
        <div className="relative" ref={languageDropdownRef}>
          <button
            onClick={() => setShowLanguageSelect(!showLanguageSelect)}
            className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 bg-teal-50 text-teal-700 rounded-lg border border-teal-100 hover:bg-teal-100 transition-colors"
            title="Response language"
          >
            <Globe size={12} />
            <span>{LANGUAGE_LABELS[selectedLanguage]}</span>
            <ChevronDown size={12} />
          </button>

          {showLanguageSelect && (
            <div className="absolute top-full right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg py-1 z-20 w-44">
              <p className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Language
              </p>
              {(['auto', 'english', 'gujarati', 'hindi'] as const).map((lang) => (
                <button
                  key={lang}
                  onClick={() => handleLanguageSelect(lang)}
                  className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center justify-between ${
                    selectedLanguage === lang
                      ? 'text-teal-700 bg-teal-50 font-medium'
                      : 'text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  <span>
                    {lang === 'auto'
                      ? 'Auto Detect'
                      : lang === 'gujarati'
                      ? 'ગુજરાતી (Gujarati)'
                      : lang === 'hindi'
                      ? 'हिंदी (Hindi)'
                      : 'English'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Chapter selector — now functional */}
        {chaptersData && chaptersData.length > 0 && (
          <div className="relative" ref={chapterDropdownRef}>
            <button
              onClick={() => setShowChapterSelect(!showChapterSelect)}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg border border-blue-100 hover:bg-blue-100 transition-colors"
            >
              <BookOpen size={12} />
              <span className="hidden sm:inline max-w-[100px] truncate">
                {selectedChapter?.name || 'Chapter'}
              </span>
              <ChevronDown size={12} />
            </button>

            {showChapterSelect && (
              <div className="absolute top-full right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg py-1 z-20 w-72 max-h-64 overflow-y-auto">
                <p className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wide">
                  Select Chapter
                </p>
                {chaptersData.map((ch) => (
                  <button
                    key={ch.id}
                    onClick={() => handleChapterSelect(ch)}
                    className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center gap-2 ${
                      selectedChapter?.id === ch.id
                        ? 'text-blue-700 bg-blue-50 font-medium'
                        : 'text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <span className="text-gray-400 text-xs w-5 flex-shrink-0">{ch.chapterNumber}.</span>
                    <span className="truncate">{ch.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Save success toast */}
      {saveSuccess && (
        <div className="mx-4 mt-2 flex items-center gap-2 bg-green-50 text-green-700 text-xs px-3 py-2 rounded-lg border border-green-100 flex-shrink-0">
          <CheckCircle size={13} />
          {saveSuccess}
        </div>
      )}

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 && !isStreaming && (
          <div className="text-center py-12">
            <span className="text-5xl mb-4 block">{SUBJECT_ICONS[subjectName] || '📚'}</span>
            <p className="text-gray-900 font-semibold mb-1">
              Start your {subjectName} session
            </p>
            <p className="text-sm text-gray-400">
              Ask anything from {classLevel ? `Class ${classLevel} ` : ''}{subjectName}
              {activeChapterName && ` · ${activeChapterName}`}
            </p>
            <div className="mt-6 flex flex-wrap gap-2 justify-center">
              {getSuggestedPrompts(subjectName).map((prompt) => (
                <button
                  key={prompt}
                  onClick={() => handleSend(prompt, 'detailed')}
                  className="text-xs px-3 py-2 bg-white border border-gray-200 rounded-xl text-gray-600 hover:border-blue-300 hover:text-blue-700 hover:bg-blue-50 transition-all"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <MessageBubble
            key={msg.id}
            message={msg}
            isSaved={!!savedMessageIds[msg.id]}
            isHelpful={!!helpfulMessageIds[msg.id]}
            onSave={(id, note) => saveAnswerMutation.mutate({ messageId: id, note })}
            onFlag={(id, feedbackType, comment, reportCategory) =>
              flagMessageMutation.mutate({ messageId: id, feedbackType, comment, reportCategory })
            }
            onHelpful={(id) => helpfulFeedbackMutation.mutate(id)}
            onModeChange={(mode) => handleModeChange(mode, msg.id)}
          />
        ))}

        {isStreaming && (
          <TypingIndicator
            streamingContent={streamingContent}
            streamState={streamState}
            onCancel={handleCancelStream}
          />
        )}

        {(streamError || cancelledNotice) && (
          <div
            className={`p-3.5 rounded-xl border space-y-2 ${
              cancelledNotice
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-red-50 border-red-100 text-red-700'
            }`}
          >
            <div className="flex items-start gap-2 text-sm">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="font-medium">{cancelledNotice || streamError}</p>
                {failedDraft && (
                  <p className="text-xs opacity-80 mt-0.5 truncate">
                    Your question{failedDraft.imageBase64 ? ' and uploaded image' : ''} was preserved: &ldquo;{failedDraft.content || 'Uploaded image'}&rdquo;
                  </p>
                )}
              </div>
            </div>
            {failedDraft?.partialText && (
              <div className="bg-white/80 border border-amber-200 rounded-lg p-2.5 text-xs text-gray-700">
                <p className="font-semibold text-amber-700 mb-1">Partial response received before interruption (not saved):</p>
                <p className="whitespace-pre-wrap line-clamp-4">{failedDraft.partialText}</p>
              </div>
            )}
            {failedDraft && (
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleRetryFailed}
                  className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 text-white rounded-lg transition-colors font-medium ${
                    cancelledNotice ? 'bg-amber-600 hover:bg-amber-700' : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  <RotateCcw size={12} />
                  Retry
                </button>
                <button
                  type="button"
                  onClick={handleEditFailedDraft}
                  className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 bg-white text-gray-700 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors font-medium"
                >
                  <Edit3 size={12} />
                  Edit in box
                </button>
              </div>
            )}
          </div>
        )}

        {actionError && (
          <div className="flex items-center gap-2 text-red-600 text-xs bg-red-50 p-2.5 rounded-xl border border-red-100">
            <AlertCircle size={14} className="flex-shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Continue button when response was truncated */}
        {!isStreaming && !streamError && lastFinishReason !== 'STOP' && messages.length > 0 && (
          <div className="flex items-center gap-2 bg-amber-50 border border-amber-100 rounded-xl p-3">
            <RefreshCw size={14} className="text-amber-600 flex-shrink-0" />
            <span className="text-xs text-amber-700 flex-1">
              {lastFinishReason === 'RECITATION'
                ? 'The AI paused. Ask a follow-up or click Continue to get the rest.'
                : 'The response was cut short. Click Continue to get the rest.'}
            </span>
            <button
              onClick={() => {
                setLastFinishReason('STOP');
                handleSend('Please continue from where you left off. Complete the full explanation.', lastMode);
              }}
              className="text-xs px-3 py-1.5 bg-amber-500 text-white rounded-lg hover:bg-amber-600 transition-colors font-medium"
            >
              Continue Answer
            </button>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <ChatInput
        onSend={handleSend}
        onOcrPreview={
          conversationId &&
          ((import.meta as { env?: { VITE_ENABLE_LOCAL_OCR?: string } }).env?.VITE_ENABLE_LOCAL_OCR === 'true')
            ? async (imgBase64) => {
                const res = await conversationApi.ocrPreview(conversationId, {
                  imageBase64: imgBase64,
                });
                return res.data.data;
              }
            : undefined
        }
        disabled={isStreaming}
        initialMode={navState?.initialMode}
        restoredDraft={restoredDraft}
        placeholder={
          activeChapterName
            ? `Ask about ${activeChapterName}...`
            : `Ask about ${subjectName}...`
        }
      />
    </div>
  );
}

function getSuggestedPrompts(subject: string): string[] {
  const prompts: Record<string, string[]> = {
    Physics: ["Explain Newton's laws", 'What is electric flux?', 'Solve a numerical on optics'],
    Chemistry: ['What is a covalent bond?', 'Explain Le Chatelier principle', 'Solve a mole calculation'],
    Mathematics: ['Explain differentiation', 'What is a determinant?', 'Solve a quadratic equation'],
    Biology: ['Explain photosynthesis', 'What is mitosis?', 'Describe the human heart'],
  };
  return prompts[subject] || prompts['Physics'];
}
