import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ChatLanguage = 'auto' | 'english' | 'gujarati' | 'hindi';

interface ChatSelection {
  classLevel: 11 | 12 | null;
  subjectId: string | null;
  subjectName: string | null;
  chapterId: string | null;
  chapterName: string | null;
  language: ChatLanguage;
}

interface ChatStore {
  selection: ChatSelection;
  isStreaming: boolean;
  streamingContent: string;
  setSelection: (partial: Partial<ChatSelection>) => void;
  resetSelection: () => void;
  setStreaming: (streaming: boolean) => void;
  appendStreamChunk: (chunk: string) => void;
  clearStreamContent: () => void;
}

const DEFAULT_SELECTION: ChatSelection = {
  classLevel: null,
  subjectId: null,
  subjectName: null,
  chapterId: null,
  chapterName: null,
  language: 'auto',
};

export const useChatStore = create<ChatStore>()(
  persist(
    (set) => ({
      selection: DEFAULT_SELECTION,
      isStreaming: false,
      streamingContent: '',
      setSelection: (partial) =>
        set((state) => ({ selection: { ...state.selection, ...partial } })),
      resetSelection: () =>
        set((state) => ({
          selection: { ...DEFAULT_SELECTION, language: state.selection.language },
        })),
      setStreaming: (streaming) => set({ isStreaming: streaming }),
      appendStreamChunk: (chunk) =>
        set((state) => ({ streamingContent: state.streamingContent + chunk })),
      clearStreamContent: () => set({ streamingContent: '' }),
    }),
    {
      name: 'doubtsolver-chat-prefs',
      partialize: (state) => ({
        selection: {
          ...DEFAULT_SELECTION,
          language: state.selection.language,
        },
      }),
    }
  )
);
