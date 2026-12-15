import axios, { type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import type { GroundingStatus, MessageVisual, ReportCategory, SourceCitation } from '@doubtsolver/shared';
import { useAuthStore } from '../store/authStore';

const rawApiUrl = ((import.meta as { env?: { VITE_API_URL?: string } }).env?.VITE_API_URL || '').trim();
export const API_ORIGIN = rawApiUrl.replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
const BASE_URL = `${API_ORIGIN}/api/v1`;

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_ORIGIN}${normalizedPath}`;
}

// Timeout for regular REST calls (ms)
const REST_TIMEOUT = 10_000;
// Time to receive initial SSE headers / backend 'waiting' frame (ms)
const SSE_CONNECT_TIMEOUT = 15_000;
// Max time to wait for the first AI text delta (covers Gemini thinking + image processing)
const SSE_FIRST_DELTA_TIMEOUT = 40_000;
// Max silent gap between consecutive streamed chunks (allows long answers while catching stalls)
const SSE_CHUNK_IDLE_TIMEOUT = 30_000;

export const api = axios.create({
  baseURL: BASE_URL,
  headers: { 'Content-Type': 'application/json' },
  timeout: REST_TIMEOUT,
});

// Single-flight refresh helper so expired 1-hour Supabase JWTs refresh seamlessly
let refreshPromise: Promise<string | null> | null = null;
export async function refreshAccessToken(): Promise<string | null> {
  const { refreshToken, setTokens } = useAuthStore.getState();
  if (!refreshToken) return null;
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${BASE_URL}/auth/refresh`, { refreshToken }, { timeout: REST_TIMEOUT })
      .then((res) => {
        const session = res.data?.data?.session;
        if (session?.access_token) {
          setTokens(session.access_token, session.refresh_token ?? refreshToken);
          return session.access_token as string;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

// Attach token to every request
api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Handle 401 → attempt silent session refresh once, otherwise clear session and redirect to login
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    const url = original?.url || '';
    const skipRefresh = url.includes('/auth/login') || url.includes('/auth/refresh');

    if (error.response?.status === 401 && original && !original._retry && !skipRefresh) {
      original._retry = true;
      const newToken = await refreshAccessToken();
      if (newToken) {
        original.headers = original.headers || {};
        original.headers.Authorization = `Bearer ${newToken}`;
        return api(original);
      }
    }

    if (error.response?.status === 401 || error.response?.status === 403) {
      if (
        error.response?.status === 401 ||
        String(error.response?.data?.error || '').toLowerCase().includes('deactivated')
      ) {
        useAuthStore.getState().clearAuth();
        if (!window.location.pathname.startsWith('/login')) {
          window.location.href = '/login';
        }
      }
    }
    return Promise.reject(error);
  }
);

// ── Auth ──────────────────────────────────────────────────────────────────────
export const authApi = {
  mode: () => api.get('/auth/mode'),
  login: (identifierOrEmail: string, password: string) => {
    const trimmed = identifierOrEmail.trim();
    return api.post(
      '/auth/login',
      trimmed.includes('@') ? { email: trimmed, password } : { identifier: trimmed, password }
    );
  },
  signup: (payload: { fullName: string; email: string; password: string; classLevel: 11 | 12 }) =>
    api.post('/auth/signup', payload),
  changePassword: (currentPassword: string, newPassword: string) =>
    api.post('/auth/change-password', { currentPassword, newPassword }),
  confirmRecovery: (payload: {
    accessToken?: string;
    code?: string;
    tokenHash?: string;
    type?: 'recovery' | 'invite' | 'signup';
    newPassword: string;
  }) => api.post('/auth/reset-password-confirm', payload),
  logout: () => api.post('/auth/logout'),
  me: () => api.get('/auth/me'),
  updateMe: (payload: { classLevel?: 11 | 12; languagePreference?: 'auto' | 'english' | 'gujarati' | 'hindi' }) =>
    api.patch('/auth/me', payload),
  switchSchool: (schoolId: string) => api.post('/auth/switch-school', { schoolId }),
};

export async function logoutSession(queryClient?: { clear: () => void }): Promise<void> {
  try {
    await authApi.logout();
  } catch {
    // Ignore errors (e.g., already-expired token) and still wipe local session cleanly
  }
  useAuthStore.getState().clearAuth();
  queryClient?.clear();
}

// ── Subjects ──────────────────────────────────────────────────────────────────
export const subjectApi = {
  list: (classLevel?: number) =>
    api.get('/subjects', { params: classLevel ? { classLevel } : {} }),
  chapters: (subjectId: string) =>
    api.get(`/subjects/${subjectId}/chapters`),
};

// ── Conversations ─────────────────────────────────────────────────────────────
export const conversationApi = {
  list: () => api.get('/conversations'),
  create: (data: {
    subjectId: string;
    chapterId?: string;
    language?: string;
    title?: string;
  }) => api.post('/conversations', data),
  get: (id: string) => api.get(`/conversations/${id}`),
  updateChapter: (id: string, chapterId: string, chapterName: string) =>
    api.patch(`/conversations/${id}/chapter`, { chapterId, chapterName }),
  updateLanguage: (id: string, language: string) =>
    api.patch(`/conversations/${id}/language`, { language }),
  delete: (id: string) => api.delete(`/conversations/${id}`),
  ocrPreview: (id: string, data: { imageBase64: string }) =>
    api.post(`/conversations/${id}/ocr-preview`, data),
};

export type SseStatus =
  | 'accepted'
  | 'reading_image'
  | 'searching_curriculum'
  | 'waiting'
  | 'streaming'
  | 'saving'
  | 'completed';

export interface SseDoneMeta {
  groundingStatus?: GroundingStatus;
  citations?: SourceCitation[];
  visuals?: MessageVisual[];
  clientRequestId?: string;
}

export interface SseErrorInfo {
  partial: boolean;
  cancelled: boolean;
  errorCategory?: string;
}

// ── Messages ──────────────────────────────────────────────────────────────────
export const messageApi = {
  list: (conversationId: string) =>
    api.get(`/conversations/${conversationId}/messages`),
  flag: (conversationId: string, messageId: string) =>
    api.patch(`/conversations/${conversationId}/messages/${messageId}/flag`),
  feedback: (
    conversationId: string,
    messageId: string,
    feedbackType: 'incorrect' | 'unclear' | 'helpful',
    comment?: string,
    reportCategory?: ReportCategory
  ) =>
    api.post(`/conversations/${conversationId}/messages/${messageId}/feedback`, {
      feedbackType,
      reportCategory,
      comment,
    }),

  /**
   * Sends a message and reads the AI response as an SSE stream.
   * Separates connection timeout (15s), first-delta timeout (40s), and
   * chunk inactivity timeout (30s) so slow thinking/image parsing succeeds
   * while genuine stalls fail cleanly without running success callbacks.
   */
  send: async (
    conversationId: string,
    data: {
      content: string;
      explanationMode?: string;
      imageBase64?: string;
      language?: string;
      referenceMessageId?: string;
      referenceAttachmentId?: string;
      clientRequestId?: string;
    },
    onChunk: (delta: string) => void,
    onDone: (finishReason: string, meta?: SseDoneMeta) => void,
    onError: (err: string, info?: SseErrorInfo) => void,
    signal?: AbortSignal,
    onStatus?: (status: SseStatus) => void
  ): Promise<void> => {
    const token = useAuthStore.getState().token;

    let response: Response;
    const openFetch = async (bearerToken: string | null) => {
      const attemptTimeoutCtrl = new AbortController();
      const attemptTimer = setTimeout(() => attemptTimeoutCtrl.abort(), SSE_CONNECT_TIMEOUT);
      const attemptCtrl = new AbortController();
      const onCallerAbort = () => attemptCtrl.abort();
      const onTimeoutAbort = () => attemptCtrl.abort();
      signal?.addEventListener('abort', onCallerAbort, { once: true });
      attemptTimeoutCtrl.signal.addEventListener('abort', onTimeoutAbort, { once: true });
      try {
        const res = await fetch(resolveApiUrl(`/api/v1/conversations/${conversationId}/messages`), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
          },
          body: JSON.stringify(data),
          signal: attemptCtrl.signal,
        });
        return { res, attemptTimedOut: attemptTimeoutCtrl.signal.aborted };
      } catch (err) {
        if (attemptTimeoutCtrl.signal.aborted && !signal?.aborted) {
          throw new Error('__SSE_CONNECT_TIMEOUT__');
        }
        throw err;
      } finally {
        clearTimeout(attemptTimer);
        signal?.removeEventListener('abort', onCallerAbort);
        attemptTimeoutCtrl.signal.removeEventListener('abort', onTimeoutAbort);
      }
    };

    try {
      const first = await openFetch(token);
      response = first.res;
      if (response.status === 401) {
        const refreshed = await refreshAccessToken();
        if (refreshed) {
          const retried = await openFetch(refreshed);
          response = retried.res;
        } else {
          useAuthStore.getState().clearAuth();
          if (!window.location.pathname.startsWith('/login')) {
            window.location.href = '/login';
          }
          onError('Session expired. Please sign in again.', { partial: false, cancelled: false });
          return;
        }
      }
    } catch (err) {
      if (signal?.aborted) {
        onError('Request cancelled.', { partial: false, cancelled: true });
        return;
      }
      if (err instanceof Error && err.message === '__SSE_CONNECT_TIMEOUT__') {
        onError('Server took too long to connect. Please try again.', { partial: false, cancelled: false });
        return;
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        onError('Request cancelled.', { partial: false, cancelled: true });
        return;
      }
      onError('Network error — could not reach the server.', { partial: false, cancelled: false });
      return;
    }

    // Bind dummy cleanup refs used below cleanly without legacy connectTimer leak
    const onCallerAbort = () => {};
    void onCallerAbort;

    // Non-streaming error response (e.g. 400, 403, 429, 500, 503)
    if (!response.ok) {
      signal?.removeEventListener('abort', onCallerAbort);
      let errorMsg = `Server error (${response.status})`;
      try {
        const body = await response.json();
        if (body?.error) errorMsg = body.error;
      } catch {
        // ignore parse failure
      }
      onError(errorMsg, { partial: false, cancelled: false });
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      signal?.removeEventListener('abort', onCallerAbort);
      onError('No response stream available.', { partial: false, cancelled: false });
      return;
    }

    const decoder = new TextDecoder();
    let lineBuffer = '';
    let firstDeltaReceived = false;
    let doneSignalled = false;
    let errorSignalled = false;

    const failStream = (msg: string, info: SseErrorInfo = { partial: firstDeltaReceived, cancelled: false }) => {
      if (!errorSignalled && !doneSignalled) {
        errorSignalled = true;
        onError(msg, info);
      }
    };

    const onStreamAbort = () => {
      reader.cancel().catch(() => {/* ignore */});
      failStream('Request cancelled.', { partial: firstDeltaReceived, cancelled: true });
    };
    if (signal?.aborted) {
      onStreamAbort();
      reader.releaseLock();
      return;
    }
    signal?.addEventListener('abort', onStreamAbort, { once: true });

    // First-delta timeout guard (40s) — reset whenever backend sends keepalive or preprocessing status
    let firstDeltaTimer: ReturnType<typeof setTimeout> | null = null;
    const resetFirstDeltaTimer = () => {
      if (firstDeltaTimer !== null) clearTimeout(firstDeltaTimer);
      if (firstDeltaReceived || errorSignalled || doneSignalled) return;
      firstDeltaTimer = setTimeout(() => {
        if (!firstDeltaReceived && !errorSignalled && !doneSignalled) {
          reader.cancel().catch(() => {/* ignore */});
          failStream('The AI took too long to respond. Please try again.', {
            partial: false,
            cancelled: false,
            errorCategory: 'first_token_timeout',
          });
        }
      }, SSE_FIRST_DELTA_TIMEOUT);
    };
    resetFirstDeltaTimer();

    // Mid-stream inactivity timeout guard (30s between chunks AFTER first delta arrives)
    let chunkIdleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetChunkIdleTimer = () => {
      if (!firstDeltaReceived) return;
      if (chunkIdleTimer !== null) clearTimeout(chunkIdleTimer);
      chunkIdleTimer = setTimeout(() => {
        if (!errorSignalled && !doneSignalled) {
          reader.cancel().catch(() => {/* ignore */});
          failStream('Response stream stalled. Please try again.', { partial: firstDeltaReceived, cancelled: false });
        }
      }, SSE_CHUNK_IDLE_TIMEOUT);
    };

    const clearAllTimers = () => {
      if (firstDeltaTimer !== null) {
        clearTimeout(firstDeltaTimer);
        firstDeltaTimer = null;
      }
      if (chunkIdleTimer !== null) {
        clearTimeout(chunkIdleTimer);
        chunkIdleTimer = null;
      }
    };

    try {
      while (true) {
        let readResult: ReadableStreamReadResult<Uint8Array>;
        try {
          readResult = await reader.read();
        } catch (err) {
          if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            failStream('Request cancelled.', { partial: firstDeltaReceived, cancelled: true });
            break;
          }
          failStream('Stream interrupted. Please try again.', { partial: firstDeltaReceived, cancelled: false });
          break;
        }

        const { done, value } = readResult;
        if (done) break;

        if (firstDeltaReceived) {
          resetChunkIdleTimer();
        } else {
          resetFirstDeltaTimer();
        }

        const text = decoder.decode(value, { stream: true });
        lineBuffer += text;

        const parts = lineBuffer.split(/\r?\n/);
        lineBuffer = parts.pop() ?? '';

        for (const line of parts) {
          // Server heartbeat comment confirms backend is alive during slow preprocessing
          if (line.startsWith(':')) {
            if (firstDeltaReceived) resetChunkIdleTimer();
            else resetFirstDeltaTimer();
            continue;
          }
          if (!line.startsWith('data:')) continue;

          const rawData = line.slice(5).trim();
          if (rawData === '[DONE]') {
            if (!doneSignalled && !errorSignalled) {
              doneSignalled = true;
              onDone('STOP');
            }
            continue;
          }

          try {
            const json = JSON.parse(rawData);

            if (json.status) {
              if (onStatus) onStatus(json.status as SseStatus);
              if (!firstDeltaReceived) resetFirstDeltaTimer();
            }

            if (json.error) {
              failStream(json.error, {
                partial: Boolean(json.partial) || firstDeltaReceived,
                cancelled: false,
                errorCategory: json.errorCategory,
              });
              break;
            }

            if (json.delta) {
              if (!firstDeltaReceived) {
                firstDeltaReceived = true;
                if (firstDeltaTimer !== null) {
                  clearTimeout(firstDeltaTimer);
                  firstDeltaTimer = null;
                }
              }
              resetChunkIdleTimer();
              onChunk(json.delta);
            }

            if (json.done === true && !doneSignalled && !errorSignalled) {
              doneSignalled = true;
              onDone(json.finishReason ?? 'UNKNOWN', {
                groundingStatus: json.groundingStatus,
                citations: json.citations,
                visuals: json.visuals,
                clientRequestId: json.clientRequestId,
              });
            }
          } catch {
            // Not valid JSON — ignore partial / corrupt line
          }
        }

        if (errorSignalled) break;
      }

      if (!errorSignalled) {
        const remaining = decoder.decode();
        if (remaining || lineBuffer) {
          lineBuffer += remaining;
          const finalLines = lineBuffer.split(/\r?\n/);
          for (const line of finalLines) {
            if (!line.startsWith('data:')) continue;
            const rawData = line.slice(5).trim();
            if (rawData === '[DONE]') {
              if (!doneSignalled && !errorSignalled) {
                doneSignalled = true;
                onDone('STOP');
              }
              continue;
            }
            try {
              const json = JSON.parse(rawData);
              if (json.status && onStatus) onStatus(json.status as SseStatus);
              if (json.error) {
                failStream(json.error, {
                  partial: Boolean(json.partial) || firstDeltaReceived,
                  cancelled: false,
                  errorCategory: json.errorCategory,
                });
                break;
              }
              if (json.delta) {
                firstDeltaReceived = true;
                onChunk(json.delta);
              }
              if (json.done && !doneSignalled && !errorSignalled) {
                doneSignalled = true;
                onDone(json.finishReason ?? 'UNKNOWN', {
                  groundingStatus: json.groundingStatus,
                  citations: json.citations,
                  visuals: json.visuals,
                  clientRequestId: json.clientRequestId,
                });
              }
            } catch {
              // ignore
            }
          }
        }
      }

      if (!doneSignalled && !errorSignalled) {
        failStream('Connection closed before the response finished. Please try again.', {
          partial: firstDeltaReceived,
          cancelled: false,
        });
      }
    } finally {
      clearAllTimers();
      signal?.removeEventListener('abort', onCallerAbort);
      signal?.removeEventListener('abort', onStreamAbort);
      reader.releaseLock();
    }
  },
};

// ── Saved answers ─────────────────────────────────────────────────────────────
export const savedApi = {
  list: () => api.get('/saved'),
  save: (messageId: string, note?: string) =>
    api.post('/saved', { messageId, note }),
  delete: (id: string) => api.delete(`/saved/${id}`),
};

// ── Documents & Curriculum (Teacher / Admin) ─────────────────────────────────
export const documentApi = {
  list: () => api.get('/documents'),
  upload: (payload: {
    title: string;
    classLevel: 11 | 12;
    subjectName: string;
    chapterName?: string;
    language?: string;
    academicYear?: string;
    sourceType: string;
    sourceAuthority?: string;
    sourceUrl?: string;
    sourceEdition?: string;
    mimeType: string;
    file: File;
    allowNewVersion?: boolean;
  }) => {
    const formData = new FormData();
    formData.append('file', payload.file);
    formData.append('title', payload.title);
    formData.append('classLevel', String(payload.classLevel));
    formData.append('subjectName', payload.subjectName);
    if (payload.chapterName) formData.append('chapterName', payload.chapterName);
    if (payload.language) formData.append('language', payload.language);
    if (payload.academicYear) formData.append('academicYear', payload.academicYear);
    formData.append('sourceType', payload.sourceType);
    if (payload.sourceAuthority) formData.append('sourceAuthority', payload.sourceAuthority);
    if (payload.sourceUrl) formData.append('sourceUrl', payload.sourceUrl);
    if (payload.sourceEdition) formData.append('sourceEdition', payload.sourceEdition);
    formData.append('mimeType', payload.mimeType);
    if (payload.allowNewVersion) formData.append('allowNewVersion', 'true');
    return api.post('/documents', formData, {
      timeout: 60_000,
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  preview: (id: string) => api.get(`/documents/${id}/preview`),
  reprocess: (id: string) => api.post(`/documents/${id}/reprocess`, {}, { timeout: 60_000 }),
  updateApproval: (
    id: string,
    approvalStatus: 'approved' | 'rejected' | 'pending' | 'archived',
    extra?: { reviewerNotes?: string; sourceAuthority?: string; sourceEdition?: string }
  ) => api.patch(`/documents/${id}/approval`, { approvalStatus, ...extra }),
  archive: (id: string, reviewerNotes?: string) =>
    api.post(`/documents/${id}/archive`, { reviewerNotes }),
  delete: (id: string) => api.delete(`/documents/${id}`),
  coverage: (academicYear?: string) =>
    api.get('/documents/coverage', { params: academicYear ? { academicYear } : {} }),
  listCurriculum: () => api.get('/documents/curriculum'),
  addCurriculumTopic: (payload: {
    board?: string;
    curriculumBasis?: string;
    classLevel: 11 | 12;
    subjectName: string;
    chapterName: string;
    topic: string;
    language?: string;
    syllabusStatus: 'included' | 'excluded' | 'optional_advanced';
    academicYear?: string;
    sourceDocumentId?: string;
  }) => api.post('/documents/curriculum', payload),
  updateCurriculumApproval: (
    id: string,
    payload: {
      approvalStatus: 'pending' | 'approved' | 'rejected';
      syllabusStatus?: 'included' | 'excluded' | 'optional_advanced';
    }
  ) => api.patch(`/documents/curriculum/${id}/approval`, payload),
};

export interface ReviewFlaggedPayload {
  action?: 'start_review' | 'save_draft' | 'send_feedback' | 'resolve' | 'reopen';
  status?: 'approved_as_is' | 'corrected';
  issueCategory?: string;
  mistakeExplanation?: string;
  correctedExplanation?: string;
  followupRecommendation?: string;
  remainingContentVerified?: boolean;
  expectedVersion?: number;
  removeCorrectionDiagram?: boolean;
  correctionDiagramCaption?: string;
  reportId?: string;
  diagramFile?: File | null;
}

// ── Teacher Review & Insights ────────────────────────────────────────────────
export const teacherApi = {
  flagged: (status?: 'pending' | 'in_review' | 'resolved' | 'reopened' | 'queue' | 'all') =>
    api.get('/teacher/flagged', status ? { params: { status } } : undefined),
  reviewFlagged: (
    conversationId: string,
    messageId: string,
    payloadOrStatus: ReviewFlaggedPayload | 'approved_as_is' | 'corrected',
    correctedExplanation?: string
  ): Promise<AxiosResponse<any>> => {
    if (typeof payloadOrStatus === 'string') {
      return api.post(`/teacher/flagged/${conversationId}/${messageId}/review`, {
        status: payloadOrStatus,
        correctedExplanation,
      });
    }
    const p = payloadOrStatus;
    if (p.diagramFile) {
      const formData = new FormData();
      if (p.action) formData.append('action', p.action);
      if (p.status) formData.append('status', p.status);
      if (p.issueCategory) formData.append('issueCategory', p.issueCategory);
      if (p.mistakeExplanation !== undefined) formData.append('mistakeExplanation', p.mistakeExplanation);
      if (p.correctedExplanation !== undefined) formData.append('correctedExplanation', p.correctedExplanation);
      if (p.followupRecommendation !== undefined) formData.append('followupRecommendation', p.followupRecommendation);
      if (p.remainingContentVerified !== undefined) {
        formData.append('remainingContentVerified', String(p.remainingContentVerified));
      }
      if (p.expectedVersion !== undefined) formData.append('expectedVersion', String(p.expectedVersion));
      if (p.removeCorrectionDiagram) formData.append('removeCorrectionDiagram', 'true');
      if (p.correctionDiagramCaption !== undefined) {
        formData.append('correctionDiagramCaption', p.correctionDiagramCaption);
      }
      if (p.reportId) formData.append('reportId', p.reportId);
      formData.append('diagram', p.diagramFile);
      return api.post(`/teacher/flagged/${conversationId}/${messageId}/review`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    }
    return api.post(`/teacher/flagged/${conversationId}/${messageId}/review`, {
      action: p.action,
      status: p.status,
      issueCategory: p.issueCategory,
      mistakeExplanation: p.mistakeExplanation,
      correctedExplanation: p.correctedExplanation,
      followupRecommendation: p.followupRecommendation,
      remainingContentVerified: p.remainingContentVerified,
      expectedVersion: p.expectedVersion,
      removeCorrectionDiagram: p.removeCorrectionDiagram,
      correctionDiagramCaption: p.correctionDiagramCaption,
      reportId: p.reportId,
    });
  },
  insights: () => api.get('/teacher/insights'),
};

// ── Notifications (In-App Student Alerts) ────────────────────────────────────
export const notificationApi = {
  list: () => api.get('/notifications'),
  markRead: (id: string) => api.patch(`/notifications/${id}/read`),
  markAllRead: () => api.post('/notifications/read-all'),
};

// ── Admin Pilot Management ───────────────────────────────────────────────────
export const adminApi = {
  overview: () => api.get('/admin/overview'),
  updateSettings: (payload: Record<string, unknown>) => api.patch('/admin/settings', payload),
  listUsers: (params?: {
    search?: string;
    role?: string;
    classLevel?: number;
    section?: string;
    isActive?: boolean;
    syntheticOnly?: boolean;
    page?: number;
    pageSize?: number;
  }) => api.get('/admin/users', { params }),
  createUser: (payload: {
    email: string;
    fullName: string;
    role: 'student' | 'teacher';
    classLevel?: 11 | 12;
    password?: string;
    sendInvite?: boolean;
  }) => api.post('/admin/users', payload),
  resetUserPassword: (
    id: string,
    newPasswordOrOpts?: string | { newPassword?: string; generateTemporary?: boolean }
  ): Promise<AxiosResponse<any>> => {
    if (!newPasswordOrOpts) return api.post(`/admin/users/${id}/reset-password`, {});
    if (typeof newPasswordOrOpts === 'string') {
      return api.post(`/admin/users/${id}/reset-password`, { newPassword: newPasswordOrOpts });
    }
    return api.post(`/admin/users/${id}/reset-password`, newPasswordOrOpts);
  },
  updateUserStatus: (id: string, isActive: boolean) =>
    api.patch(`/admin/users/${id}/status`, { isActive }),
  updateUserPermissions: (
    id: string,
    payload: {
      isAcademicReviewer?: boolean;
      allSubjectsAuthorized?: boolean;
      assignedSubjects?: string[];
      assignedClasses?: number[];
    }
  ) => api.patch(`/admin/users/${id}/permissions`, payload),
  previewUserDeletion: (id: string) =>
    api.get(`/admin/users/${id}/delete-preview`),
  deleteUser: (id: string) =>
    api.delete(`/admin/users/${id}`, { data: { confirmPermanentDelete: true } }),
  listUserDeletions: () => api.get('/admin/user-deletions'),
  auditLogs: () => api.get('/admin/audit-logs'),
  operationHistory: (params?: {
    search?: string;
    category?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }) => api.get('/admin/operation-history', { params }),
  downloadTemplate: (role: 'students' | 'teachers', format: 'csv' | 'xlsx') =>
    api.get(`/admin/users/templates/${role}`, {
      params: { format },
      responseType: 'blob',
    }),
  previewImport: (formData: FormData) =>
    api.post('/admin/users/import-preview', formData, {
      timeout: 60_000,
      headers: { 'Content-Type': 'multipart/form-data' },
    }),
  executeImport: (jobId: string, duplicateMode?: 'create_only' | 'skip_existing' | 'update_permitted') =>
    api.post(`/admin/users/import-jobs/${jobId}/execute`, duplicateMode ? { duplicateMode } : {}),
  retryImport: (jobId: string) => api.post(`/admin/users/import-jobs/${jobId}/retry`),
  listImportJobs: () => api.get('/admin/users/import-jobs'),
  getImportJob: (jobId: string) => api.get(`/admin/users/import-jobs/${jobId}`),
  downloadImportErrorReport: (jobId: string) =>
    api.get(`/admin/users/import-jobs/${jobId}/error-report`, { responseType: 'blob' }),
  reissueImportCredentials: (jobId: string) =>
    api.post(`/admin/users/import-jobs/${jobId}/reissue-credentials`),
  revealCredentialSlip: (slipId: string) =>
    api.post(`/admin/credential-slips/${slipId}/reveal`),
  createSelectionSnapshot: (payload: {
    mode: 'ids' | 'filter';
    userIds?: string[];
    excludeIds?: string[];
    filters?: Record<string, unknown>;
  }) => api.post('/admin/users/selection-snapshot', payload),
  bulkStatus: (payload: { action: 'disable' | 'enable'; snapshotId?: string; userIds?: string[] }) =>
    api.post('/admin/users/bulk-status', payload),
  previewBulkDelete: (payload: { snapshotId?: string; userIds?: string[] }) =>
    api.post('/admin/users/bulk-delete-preview', payload),
  executeBulkDelete: (payload: {
    snapshotId?: string;
    userIds?: string[];
    confirmPermanentDelete: true;
    confirmText: string;
  }) => api.post('/admin/users/bulk-delete', payload),
  listBulkOperations: () => api.get('/admin/users/bulk-operations'),
  getBulkOperation: (jobId: string) => api.get(`/admin/users/bulk-operations/${jobId}`),
  retryBulkOperation: (jobId: string) => api.post(`/admin/users/bulk-operations/${jobId}/retry`),
  previewSyntheticAccounts: () => api.get('/admin/users/synthetic-preview'),
  cleanupSyntheticAccounts: () =>
    api.post('/admin/users/synthetic-cleanup', { confirmSyntheticCleanup: true }),
};

// ── Platform Owner SaaS & AI Control Center ──────────────────────────────────
export const ownerApi = {
  overview: () => api.get('/owner/overview'),
  listSchools: () => api.get('/owner/schools'),
  createSchool: (payload: {
    name: string;
    schoolCode?: string;
    board?: string;
    medium?: 'English' | 'Gujarati' | 'Hindi';
    academicYear?: string;
    planTier?: 'pilot_v1' | 'standard' | 'enterprise';
    licensedStudentLimit?: number;
    maxDailyQuotaTokens?: number;
    maxStudentDailyQuestions?: number;
    maxStudentDailyImages?: number;
    initialAdminEmail?: string;
    initialAdminName?: string;
  }) => api.post('/owner/schools', payload),
  updateSchool: (
    schoolId: string,
    payload: {
      status?: 'active' | 'suspended';
      suspendedReason?: string;
      aiPaused?: boolean;
      planTier?: 'pilot_v1' | 'standard' | 'enterprise';
      licensedStudentLimit?: number;
      maxDailyQuotaTokens?: number;
      dailyQuotaTokens?: number;
      maxStudentDailyQuestions?: number;
      maxStudentDailyImages?: number;
      featureFlags?: Record<string, boolean>;
      subscriptionMeta?: Record<string, unknown>;
    }
  ) => api.patch(`/owner/schools/${schoolId}`, payload),
  listSchoolAdmins: (schoolId: string) => api.get(`/owner/schools/${schoolId}/admins`),
  assignSchoolAdmin: (
    schoolId: string,
    payload: { email: string; fullName: string }
  ) => api.post(`/owner/schools/${schoolId}/admins`, payload),
  replaceSchoolAdmin: (
    schoolId: string,
    payload: { previousUserId: string; replacementEmail: string; replacementFullName: string }
  ) => api.post(`/owner/schools/${schoolId}/admins/replace`, payload),
  revokeSchoolAdmin: (schoolId: string, userId: string) =>
    api.delete(`/owner/schools/${schoolId}/admins/${userId}`),
  revealCredentialSlip: (slipId: string) =>
    api.post(`/owner/credential-slips/${slipId}/reveal`),
  getAiConfig: () => api.get('/owner/ai-config'),
  updateAiConfig: (payload: Record<string, unknown>) => api.patch('/owner/ai-config', payload),
  getAiVersions: () => api.get('/owner/ai-config/versions'),
  rollbackAiConfig: (versionNumber: number, reason?: string) =>
    api.post(`/owner/ai-config/rollback/${versionNumber}`, reason ? { reason } : {}),
  health: () => api.get('/owner/health'),
  auditLogs: () => api.get('/owner/audit-logs'),
};
