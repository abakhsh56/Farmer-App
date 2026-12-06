import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocale } from '@/i18n/LocaleProvider';

/**
 * A photo, at the size it was taken.
 *
 * Every picture in the app — a shop's cover, a product's photo, a chat attachment,
 * a community post — was drawn at thumbnail size with no way to look closer, which
 * is exactly what a farmer needs when the thing he is trying to read is the label
 * on a bottle. One viewer is mounted for the whole app rather than one per screen,
 * so a photo opens the same way wherever it was tapped.
 */
type Viewer = { open: (src: string, alt?: string) => void };

const ImageViewerContext = createContext<Viewer | null>(null);

export function ImagePreviewProvider({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  const [shown, setShown] = useState<{ src: string; alt: string } | null>(null);

  const open = useCallback((src: string, alt = '') => setShown({ src, alt }), []);
  const value = useMemo<Viewer>(() => ({ open }), [open]);

  useEffect(() => {
    if (!shown) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShown(null);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [shown]);

  return (
    <ImageViewerContext.Provider value={value}>
      {children}
      {shown ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={shown.alt || t('image.view')}
          onClick={() => setShown(null)}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-ink-950/95 p-4"
        >
          <button
            type="button"
            onClick={() => setShown(null)}
            aria-label={t('image.close')}
            className="absolute end-3 top-3 grid size-10 place-items-center rounded-full bg-cream-50/15 text-cream-50 backdrop-blur"
          >
            <X className="size-5" aria-hidden />
          </button>
          <img
            src={shown.src}
            alt={shown.alt}
            className="max-h-full max-w-full object-contain"
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      ) : null}
    </ImageViewerContext.Provider>
  );
}

/** The viewer, or a no-op outside the provider so a bare test can still render. */
export function useImageViewer(): Viewer {
  return useContext(ImageViewerContext) ?? { open: () => undefined };
}
