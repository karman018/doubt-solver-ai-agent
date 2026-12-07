import { useState } from 'react';
import { BookOpen, Sparkles, Maximize2, X, ImageOff } from 'lucide-react';
import type { MessageVisual } from '@doubtsolver/shared';
import AuthenticatedImage from './AuthenticatedImage';

interface Props {
  visual: MessageVisual;
}

export default function DiagramCard({ visual }: Props) {
  const [svgZoomed, setSvgZoomed] = useState(false);
  const [assetUnavailable, setAssetUnavailable] = useState(false);
  const isSource = visual.kind === 'extracted_figure' || visual.kind === 'rendered_page_excerpt';

  return (
    <>
      <figure
        data-testid={`diagram-card-${visual.id}`}
        className="my-3 rounded-xl border border-gray-200 bg-slate-50/70 overflow-hidden shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-2 bg-white border-b border-gray-100">
          <div className="min-w-0 flex items-center gap-1.5 flex-1">
            {isSource ? (
              <BookOpen size={13} className="text-emerald-600 flex-shrink-0" />
            ) : (
              <Sparkles size={13} className="text-blue-600 flex-shrink-0" />
            )}
            <span className="text-xs font-semibold text-gray-800 truncate">{visual.title}</span>
          </div>
          <span
            className={`text-[10px] font-medium px-2 py-0.5 rounded-full max-w-full truncate ${
              isSource
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-blue-50 text-blue-700 border border-blue-200'
            }`}
          >
            {visual.attributionLabel}
          </span>
        </div>

        <div className="p-2.5 flex flex-col items-center justify-center bg-white/60">
          {assetUnavailable || (!visual.imageUrl && !visual.svgMarkup) ? (
            <div
              data-testid={`visual-unavailable-${visual.id}`}
              className="w-full max-w-md py-6 px-4 rounded-lg border border-dashed border-amber-200 bg-amber-50/60 flex flex-col items-center text-center gap-1.5"
            >
              <ImageOff size={18} className="text-amber-600" />
              <p className="text-xs font-medium text-amber-900">Visual evidence unavailable</p>
              <p className="text-[11px] text-amber-800/80">
                {visual.figureLabel ? `${visual.figureLabel} — ` : ''}
                The referenced image asset could not be retrieved or is restricted. Preserved source metadata remains below.
              </p>
            </div>
          ) : visual.imageUrl ? (
            <AuthenticatedImage
              src={visual.imageUrl}
              alt={visual.altText || visual.title}
              unavailableLabel="Visual evidence unavailable"
              onError={() => setAssetUnavailable(true)}
              className="max-h-72 w-auto max-w-full rounded-lg border border-gray-100 object-contain"
            />
          ) : visual.svgMarkup ? (
            <div className="relative group w-full flex justify-center">
              <div
                onClick={() => setSvgZoomed(true)}
                className="w-full max-w-md cursor-zoom-in [&>svg]:w-full [&>svg]:h-auto"
                dangerouslySetInnerHTML={{ __html: visual.svgMarkup }}
              />
              <button
                type="button"
                onClick={() => setSvgZoomed(true)}
                aria-label={`Zoom diagram: ${visual.title}`}
                className="hidden sm:group-hover:flex items-center justify-center absolute top-2 right-2 w-7 h-7 rounded-full bg-gray-900/70 text-white"
              >
                <Maximize2 size={12} />
              </button>
            </div>
          ) : null}
        </div>

        {(visual.caption || visual.sourceTitle) && (
          <figcaption className="px-3 py-2 text-[11px] text-gray-600 border-t border-gray-100 bg-slate-50/90 leading-snug">
            {visual.caption && <span className="block text-gray-700">{visual.caption}</span>}
            {isSource && visual.sourceTitle && (
              <span className="block text-[10px] text-emerald-700 mt-0.5">
                Source: {visual.sourceTitle}
                {visual.pageNumber ? ` · Page ${visual.pageNumber}` : ''}
                {visual.chapterName ? ` · ${visual.chapterName}` : ''}
              </span>
            )}
          </figcaption>
        )}
      </figure>

      {svgZoomed && visual.svgMarkup && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setSvgZoomed(false)}
        >
          <div
            className="bg-white rounded-2xl border border-gray-200 p-4 max-w-3xl w-full space-y-2 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-gray-900">{visual.title}</p>
                <p className="text-[11px] text-blue-700">{visual.attributionLabel}</p>
              </div>
              <button
                type="button"
                onClick={() => setSvgZoomed(false)}
                aria-label="Close zoomed diagram"
                className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700"
              >
                <X size={16} />
              </button>
            </div>
            <div
              className="w-full [&>svg]:w-full [&>svg]:h-auto"
              dangerouslySetInnerHTML={{ __html: visual.svgMarkup }}
            />
            {visual.caption && <p className="text-xs text-gray-600">{visual.caption}</p>}
          </div>
        </div>
      )}
    </>
  );
}
