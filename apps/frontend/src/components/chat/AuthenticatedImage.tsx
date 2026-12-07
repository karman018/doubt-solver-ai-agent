import { useEffect, useState, useCallback } from 'react';
import { RotateCcw, X, ZoomIn } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { refreshAccessToken, resolveApiUrl } from '../../services/api';

interface Props {
  src: string;
  alt: string;
  className?: string;
  onError?: () => void;
  unavailableLabel?: string;
}

export default function AuthenticatedImage({ src, alt, className, onError, unavailableLabel }: Props) {
  const token = useAuthStore((s) => s.token);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [zoomed, setZoomed] = useState(false);

  const needsAuthFetch = src.startsWith('/api/');

  const triggerRetry = useCallback(() => {
    setFailed(false);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!needsAuthFetch) {
      setObjectUrl(null);
      setFailed(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    async function load() {
      try {
        const target = resolveApiUrl(src);
        let res = await fetch(target, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (res.status === 401) {
          const refreshed = await refreshAccessToken();
          if (refreshed) {
            res = await fetch(target, {
              headers: { Authorization: `Bearer ${refreshed}` },
            });
          }
        }
        if (!res.ok) throw new Error('Failed to load image');
        const blob = await res.blob();
        createdUrl = URL.createObjectURL(blob);
        if (!cancelled) {
          setObjectUrl(createdUrl);
          setFailed(false);
        } else {
          URL.revokeObjectURL(createdUrl);
        }
      } catch {
        if (!cancelled) {
          setFailed(true);
          onError?.();
        }
      }
    }

    load();
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src, token, needsAuthFetch, reloadNonce]);

  if (failed) {
    return (
      <div className="text-xs bg-slate-100 text-slate-600 border border-slate-200 rounded-lg px-3 py-2 mb-2 flex items-center gap-2">
        <span>{unavailableLabel || 'Unable to load uploaded image'}</span>
        <button
          type="button"
          onClick={triggerRetry}
          className="inline-flex items-center gap-1 underline font-medium"
        >
          <RotateCcw size={11} />
          Retry
        </button>
      </div>
    );
  }

  const finalSrc = needsAuthFetch ? objectUrl : src;
  if (!finalSrc) {
    return <div className="h-24 w-40 rounded-lg bg-black/10 animate-pulse mb-2" />;
  }

  return (
    <>
      <div className="relative group inline-block">
        <img
          src={finalSrc}
          alt={alt}
          onClick={() => setZoomed(true)}
          className={`${className || ''} cursor-zoom-in`}
        />
        <button
          type="button"
          onClick={() => setZoomed(true)}
          aria-label="Zoom uploaded image"
          className="hidden group-hover:flex items-center justify-center absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/60 text-white"
        >
          <ZoomIn size={12} />
        </button>
      </div>

      {zoomed && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setZoomed(false)}
        >
          <div className="relative max-w-4xl max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setZoomed(false)}
              aria-label="Close image preview"
              className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-white text-gray-800 shadow flex items-center justify-center hover:bg-gray-100"
            >
              <X size={16} />
            </button>
            <img src={finalSrc} alt={alt} className="max-h-[85vh] max-w-full rounded-xl bg-white" />
          </div>
        </div>
      )}
    </>
  );
}
