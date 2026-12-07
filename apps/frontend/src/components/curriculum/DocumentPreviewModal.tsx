import { X, FileText, Image as ImageIcon } from 'lucide-react';
import type { DocumentFigure, LearningDocument } from '@doubtsolver/shared';
import AuthenticatedImage from '../chat/AuthenticatedImage';

export interface DocumentPreviewData {
  document: LearningDocument;
  chunks: Array<{
    id: string;
    chunkIndex: number;
    pageNumber: number | null;
    sectionTitle?: string;
    topic?: string;
    chunkText: string;
  }>;
  figures?: DocumentFigure[];
}

interface Props {
  preview: DocumentPreviewData | null;
  loading?: boolean;
  onClose: () => void;
}

export default function DocumentPreviewModal({ preview, loading, onClose }: Props) {
  if (!preview && !loading) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl border border-gray-200 max-w-2xl w-full max-h-[85vh] flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <div className="flex items-center gap-2 min-w-0">
            <FileText size={16} className="text-blue-600 flex-shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-gray-900 truncate">
                {preview?.document.title || 'Loading preview...'}
              </p>
              {preview?.document && (
                <p className="text-xs text-gray-500">
                  Class {preview.document.classLevel} {preview.document.subjectName} ·{' '}
                  {preview.document.academicYear} · {preview.document.chunkCount} chunks ·{' '}
                  {preview.figures?.length ?? preview.document.figureCount ?? 0} extracted figures
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close document preview"
            className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!loading && preview?.figures && preview.figures.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                <ImageIcon size={13} className="text-emerald-600" />
                Extracted Figures & Visuals ({preview.figures.length})
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {preview.figures.map((fig) => (
                  <div key={fig.id} className="p-2.5 rounded-xl border border-gray-200 bg-gray-50/70 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-gray-500">
                      <span className="font-medium text-gray-800 truncate">
                        {fig.figureLabel || `Diagram (${fig.visualType})`}
                      </span>
                      <span>Page {fig.pageNumber}</span>
                    </div>
                    <AuthenticatedImage
                      src={fig.imageUrl}
                      alt={fig.altText || fig.caption || 'Extracted PDF figure'}
                      className="max-h-40 w-auto mx-auto rounded-lg border border-gray-100 bg-white object-contain"
                    />
                    {fig.caption && (
                      <p className="text-[11px] text-gray-600 line-clamp-2">{fig.caption}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {loading ? (
            <p className="text-xs text-gray-500">Loading extracted chunks & figures...</p>
          ) : preview && preview.chunks.length === 0 ? (
            <p className="text-xs text-gray-500">
              No extracted text chunks stored for this document ({preview.document.processingStatus}).
            </p>
          ) : (
            preview?.chunks.map((ch) => (
              <div key={ch.id} className="p-3 rounded-xl border border-gray-100 bg-gray-50/70 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-gray-500">
                  <span className="font-medium text-gray-700">
                    Chunk #{ch.chunkIndex + 1}
                    {ch.sectionTitle ? ` · ${ch.sectionTitle}` : ''}
                  </span>
                  <span>{ch.pageNumber !== null ? `Page ${ch.pageNumber}` : 'Text section'}</span>
                </div>
                <p className="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed">{ch.chunkText}</p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
