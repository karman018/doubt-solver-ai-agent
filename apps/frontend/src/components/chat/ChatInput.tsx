import { useState, useRef, useEffect, KeyboardEvent, ChangeEvent } from 'react';
import { Send, Image, X, Loader2, ChevronDown, AlertTriangle, CheckCircle2, ScanText } from 'lucide-react';
import type { OcrPreviewResult } from '@doubtsolver/shared';
import { cn } from '../../lib/utils';

interface RestoredDraft {
  content: string;
  mode: string;
  imageBase64?: string;
  key: number;
}

interface Props {
  onSend: (content: string, mode: string, imageBase64?: string) => void;
  onOcrPreview?: (imageBase64: string) => Promise<OcrPreviewResult>;
  disabled?: boolean;
  placeholder?: string;
  initialMode?: string;
  restoredDraft?: RestoredDraft | null;
}

const MODES = [
  { value: 'detailed', label: 'Detailed' },
  { value: 'simple', label: 'Simple' },
  { value: 'steps', label: 'Step-by-Step' },
  { value: 'exam', label: 'Exam Format' },
  { value: 'practice', label: 'Practice Q' },
];

export default function ChatInput({
  onSend,
  onOcrPreview,
  disabled,
  placeholder,
  initialMode,
  restoredDraft,
}: Props) {
  const [content, setContent] = useState('');
  const [mode, setMode] = useState(initialMode || 'detailed');
  const [showModes, setShowModes] = useState(false);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageError, setImageError] = useState('');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrError, setOcrError] = useState('');
  const [ocrResult, setOcrResult] = useState<OcrPreviewResult | null>(null);
  const [ocrEditedText, setOcrEditedText] = useState('');
  const [diagramDescription, setDiagramDescription] = useState('');
  const [ocrConfirmed, setOcrConfirmed] = useState(false);
  const ocrRequestSeq = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function resetOcrState() {
    ocrRequestSeq.current += 1;
    setOcrLoading(false);
    setOcrError('');
    setOcrResult(null);
    setOcrEditedText('');
    setDiagramDescription('');
    setOcrConfirmed(false);
  }

  async function triggerOcrPreview(base64: string) {
    if (!onOcrPreview) return;
    const reqSeq = ocrRequestSeq.current + 1;
    ocrRequestSeq.current = reqSeq;
    setOcrLoading(true);
    setOcrError('');
    setOcrResult(null);
    setOcrEditedText('');
    setDiagramDescription('');
    setOcrConfirmed(false);

    try {
      const preview = await onOcrPreview(base64);
      if (ocrRequestSeq.current !== reqSeq) return;
      setOcrResult(preview);
      setOcrEditedText(preview.extractedText || '');
    } catch (err) {
      if (ocrRequestSeq.current !== reqSeq) return;
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        (err instanceof Error
          ? err.message
          : 'Local OCR failed to read this photo. Please try a clearer photo or type your question.');
      setOcrError(msg);
    } finally {
      if (ocrRequestSeq.current === reqSeq) {
        setOcrLoading(false);
      }
    }
  }

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
    }
  }, [initialMode]);

  useEffect(() => {
    if (restoredDraft) {
      setContent(restoredDraft.content);
      setMode(restoredDraft.mode || 'detailed');
      setImageBase64(restoredDraft.imageBase64 || null);
      setImagePreview(restoredDraft.imageBase64 || null);
      setImageError('');
      resetOcrState();
      if (restoredDraft.imageBase64 && !restoredDraft.content.trim() && onOcrPreview) {
        void triggerOcrPreview(restoredDraft.imageBase64);
      }
    }
  }, [restoredDraft]);

  const isOcrManagedImage = Boolean(imageBase64 && onOcrPreview);
  const needsDiagramDesc = Boolean(ocrResult?.status === 'needs_diagram_description');
  const isUnreadableOcr = Boolean(
    isOcrManagedImage &&
      !ocrLoading &&
      (ocrError || ocrResult?.status === 'unreadable')
  );
  const canSubmitWithOcr = Boolean(
    ocrResult &&
      ocrResult.status !== 'unreadable' &&
      ocrEditedText.trim().length > 0 &&
      (!needsDiagramDesc || diagramDescription.trim().length > 0)
  );
  const isSendDisabled =
    disabled ||
    ocrLoading ||
    (isOcrManagedImage
      ? isUnreadableOcr || !canSubmitWithOcr || !ocrConfirmed
      : !content.trim() && !imageBase64);

  function submitCombined(forceConfirmed = false) {
    if (disabled || ocrLoading) return;
    if (isOcrManagedImage) {
      if (isUnreadableOcr || !canSubmitWithOcr) return;
      if (!forceConfirmed && !ocrConfirmed) return;
      const combinedParts = [
        ocrEditedText.trim(),
        diagramDescription.trim() ? `Diagram description: ${diagramDescription.trim()}` : '',
        content.trim(),
      ].filter(Boolean);
      const finalText = combinedParts.join('\n\n').trim();
      if (!finalText) return;
      setImageError('');
      onSend(finalText, mode, imageBase64 || undefined);
      setContent('');
      setImageBase64(null);
      setImagePreview(null);
      resetOcrState();
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
      return;
    }

    if (!content.trim() && !imageBase64) return;
    setImageError('');
    onSend(content.trim(), mode, imageBase64 || undefined);
    setContent('');
    setImageBase64(null);
    setImagePreview(null);
    resetOcrState();
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }

  function handleSend() {
    submitCombined(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  function handleTextChange(e: ChangeEvent<HTMLTextAreaElement>) {
    setContent(e.target.value);
    // Auto-resize
    const ta = e.target;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
  }

  function processImageFile(file: File) {
    setImageError('');
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      setImageError('Unsupported image type. Please upload JPEG, PNG, or WebP.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setImageError('Image too large. Maximum size is 5MB.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      setImageError('Could not read the selected image file. Please try another file.');
    };
    reader.onload = (ev) => {
      const result = ev.target?.result as string;
      setImageBase64(result);
      setImagePreview(result);
      if (onOcrPreview) {
        void triggerOcrPreview(result);
      }
    };
    reader.readAsDataURL(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function handleImageUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    processImageFile(file);
  }

  const currentMode = MODES.find((m) => m.value === mode);

  return (
    <div className="border-t border-gray-100 bg-white p-4">
      {imageError && (
        <div className="mb-3 flex items-center justify-between gap-2 bg-red-50 text-red-600 text-xs px-3 py-2 rounded-xl border border-red-100">
          <span>{imageError}</span>
          <button type="button" onClick={() => setImageError('')} className="hover:text-red-800">
            <X size={12} />
          </button>
        </div>
      )}
      {/* Image preview + local OCR review */}
      {imagePreview && (
        <div className="mb-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-start gap-3">
            <div className="relative inline-block shrink-0">
              <img src={imagePreview} alt="Upload preview" className="h-20 rounded-xl border border-gray-200 object-cover" />
              <button
                type="button"
                aria-label="Remove uploaded image"
                onClick={() => {
                  setImageBase64(null);
                  setImagePreview(null);
                  resetOcrState();
                }}
                className="absolute -top-2 -right-2 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center hover:bg-red-600"
              >
                <X size={10} />
              </button>
            </div>

            {onOcrPreview && (
              <div className="flex-1 min-w-0 text-xs">
                {ocrLoading && (
                  <div className="flex items-center gap-2 text-blue-700 font-medium py-2">
                    <Loader2 size={14} className="animate-spin shrink-0" />
                    <span>Reading image locally with PaddleOCR (photo stays private on server)...</span>
                  </div>
                )}

                {!ocrLoading && ocrError && (
                  <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-2.5 space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle size={14} />
                      <span>Local OCR Error</span>
                    </div>
                    <p>{ocrError}</p>
                    <p className="text-[11px] text-red-600">
                      Upload a clearer photo or remove the image (×) to type your question.
                    </p>
                  </div>
                )}

                {!ocrLoading && ocrResult && ocrResult.status === 'unreadable' && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-2.5 space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle size={14} />
                      <span>Photo Unreadable</span>
                    </div>
                    <p>
                      {ocrResult.warningMessage ||
                        'Could not read the question clearly from this photo. Please upload a clearer photo or remove it and type your question.'}
                    </p>
                  </div>
                )}

                {!ocrLoading && ocrResult && ocrResult.status !== 'unreadable' && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                        <ScanText size={14} className="text-teal-600" />
                        Editable OCR Question Preview
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200">
                        Local PaddleOCR • {Math.round(ocrResult.confidence * 100)}% confidence
                      </span>
                    </div>

                    {ocrResult.status === 'needs_diagram_description' && (
                      <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-2 text-[11px] flex items-start gap-1.5">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                        <span>
                          {ocrResult.warningMessage ||
                            'A diagram or figure was detected. Please describe the diagram details below — DoubtSolver will never guess diagram details.'}
                        </span>
                      </div>
                    )}

                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600">
                        Review and correct extracted text before submitting:
                      </span>
                      <textarea
                        aria-label="Extracted question preview"
                        value={ocrEditedText}
                        onChange={(e) => setOcrEditedText(e.target.value)}
                        rows={3}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </label>

                    {needsDiagramDesc && (
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-amber-800">
                          Diagram description (required):
                        </span>
                        <textarea
                          aria-label="Diagram description"
                          value={diagramDescription}
                          onChange={(e) => setDiagramDescription(e.target.value)}
                          rows={2}
                          placeholder="Describe labels, components, directions, or values visible in the diagram..."
                          className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                        />
                      </label>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ocrConfirmed}
                          onChange={(e) => setOcrConfirmed(e.target.checked)}
                        />
                        <span>Confirm extracted question text</span>
                      </label>

                      <button
                        type="button"
                        disabled={disabled || !canSubmitWithOcr}
                        onClick={() => submitCombined(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <CheckCircle2 size={13} />
                        <span>Confirm &amp; Submit</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="flex items-end gap-2">
        {/* Mode selector */}
        <div className="relative">
          <button
            onClick={() => setShowModes(!showModes)}
            className="flex items-center gap-1 text-xs px-2.5 py-2 bg-gray-50 border border-gray-200 rounded-xl text-gray-600 hover:bg-gray-100 transition-colors whitespace-nowrap"
          >
            {currentMode?.label}
            <ChevronDown size={12} />
          </button>
          {showModes && (
            <div className="absolute bottom-full left-0 mb-1 bg-white border border-gray-200 rounded-xl shadow-lg py-1 z-10 min-w-[140px]">
              {MODES.map((m) => (
                <button
                  key={m.value}
                  onClick={() => { setMode(m.value); setShowModes(false); }}
                  className={cn(
                    'w-full text-left px-3 py-2 text-xs hover:bg-gray-50 transition-colors',
                    mode === m.value ? 'text-blue-600 font-medium bg-blue-50' : 'text-gray-700'
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Text input */}
        <div className="flex-1 relative">
          <textarea
            ref={textareaRef}
            value={content}
            onChange={handleTextChange}
            onKeyDown={handleKeyDown}
            onPaste={(e) => {
              const imgItem = Array.from(e.clipboardData?.items || []).find((it) =>
                it.type.startsWith('image/')
              );
              const file = imgItem?.getAsFile();
              if (file) {
                e.preventDefault();
                processImageFile(file);
              }
            }}
            disabled={disabled}
            placeholder={placeholder || 'Ask your doubt here... (Enter to send, Shift+Enter for new line)'}
            rows={1}
            className="w-full resize-none px-4 py-2.5 pr-10 bg-gray-50 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent disabled:opacity-50 placeholder-gray-400 leading-relaxed"
          />
        </div>

        {/* Image upload */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={handleImageUpload}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled}
          className="p-2.5 rounded-xl text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors disabled:opacity-50"
          title="Upload image"
        >
          <Image size={18} />
        </button>

        {/* Send */}
        <button
          onClick={handleSend}
          disabled={isSendDisabled}
          className="p-2.5 bg-gradient-to-r from-blue-600 to-teal-600 text-white rounded-xl hover:from-blue-700 hover:to-teal-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
        >
          {disabled ? (
            <Loader2 size={18} className="animate-spin" />
          ) : (
            <Send size={18} />
          )}
        </button>
      </div>

      <p className="text-xs text-gray-400 mt-2 text-center">
        AI responses may contain errors. Always verify with your teacher or textbook.
      </p>
    </div>
  );
}
