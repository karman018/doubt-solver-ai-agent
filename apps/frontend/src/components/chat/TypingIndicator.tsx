import { Atom, Square } from 'lucide-react';

export type StreamState =
  | 'idle'
  | 'sending'
  | 'reading_image'
  | 'searching_curriculum'
  | 'waiting_for_ai'
  | 'streaming'
  | 'saving'
  | 'completed'
  | 'failed'
  | 'incomplete'
  | 'cancelled';

interface Props {
  streamingContent?: string;
  streamState?: StreamState;
  onCancel?: () => void;
}

/**
 * Renders the AI status indicator ("sending" / "reading image" / "searching curriculum" /
 * "thinking" / "saving") and live streaming text as plain text.
 */
export default function TypingIndicator({ streamingContent, streamState, onCancel }: Props) {
  const statusLabel =
    streamState === 'sending'
      ? 'Sending question...'
      : streamState === 'reading_image'
      ? 'Reading uploaded image...'
      : streamState === 'searching_curriculum'
      ? 'Searching approved curriculum...'
      : streamState === 'saving'
      ? 'Saving response...'
      : 'DoubtSolver AI is thinking';

  const canCancel =
    onCancel &&
    (streamState === 'sending' ||
      streamState === 'reading_image' ||
      streamState === 'searching_curriculum' ||
      streamState === 'waiting_for_ai' ||
      streamState === 'streaming');

  return (
    <div className="flex gap-3">
      <div className="w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center mt-1 bg-gradient-to-br from-blue-500 to-teal-500">
        <Atom size={14} className="text-white" />
      </div>

      <div className="flex-1 max-w-[80%]">
        <div className="bg-white border border-gray-100 shadow-sm rounded-2xl rounded-tl-sm px-4 py-3">
          {streamingContent ? (
            <div className="text-sm text-gray-800 leading-relaxed whitespace-pre-wrap">
              {streamingContent}
              <span className="inline-block w-1.5 h-4 bg-blue-500 ml-0.5 animate-pulse rounded-sm align-text-bottom" />
              {streamState === 'saving' && (
                <p className="text-xs text-teal-600 mt-2 font-medium">Saving response...</p>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 h-5">
              <span className="text-xs text-gray-400 mr-1">{statusLabel}</span>
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="typing-dot w-1.5 h-1.5 rounded-full bg-blue-400"
                  style={{ animationDelay: `${(i - 1) * 0.2}s` }}
                />
              ))}
            </div>
          )}
        </div>

        {canCancel && (
          <div className="mt-1.5 px-1">
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-red-600 transition-colors"
            >
              <Square size={10} className="fill-current" />
              Stop generating
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
