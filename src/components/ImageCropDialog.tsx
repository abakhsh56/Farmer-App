import { RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';

/**
 * Framing a photo before it is sent.
 *
 * Every picture in this app leaves the phone compressed to 400 kB, and compression
 * alone cannot fix a bad frame: a farmer photographing a label from a metre away
 * gets a legible bottle and an unreadable square centimetre of text. Cropping is
 * the one edit that turns that capture into the picture he meant — the label,
 * the leaf, the seed bag — and it is done here, on the device, before a single
 * byte is uploaded.
 *
 * The interaction is the one every phone already taught: the photo fills the frame,
 * a finger drags it into place, a slider zooms, and the frame is what gets sent.
 * There is no free-form mask and no rotation, because a crop that needs a tutorial
 * is a crop a farmer in a field will not use.
 *
 * The output is a JPEG drawn from the same transform the preview shows, so what is
 * sent is exactly what was framed.
 */
export function ImageCropDialog({
  file,
  aspect = 1,
  onCancel,
  onConfirm,
  onSkip,
}: {
  file: File;
  /** Width ÷ height of the frame. Square by default, which suits a chat bubble. */
  aspect?: number;
  onCancel: () => void;
  onConfirm: (cropped: Blob) => void;
  /**
   * Send the picture unframed. Cropping is an offer, never a toll gate: a farmer
   * photographing a whole field, or one who simply does not want to frame it, taps
   * this and the original is compressed and sent. Without it the only ways out of
   * the dialog were crop-or-cancel, which is how a photo pick turned into a task.
   */
  onSkip?: () => void;
}) {
  const { t } = useLocale();
  const stage = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{
    id: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const [url, setUrl] = useState<string | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const centred = useRef(false);

  /* One object URL for the picture being framed, released with the dialog. */
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    const element = new Image();
    element.onload = () => setImage(element);
    element.src = objectUrl;
    setUrl(objectUrl);
    return () => {
      element.onload = null;
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  /* The frame's real size, which is what the drag is clamped to. It is measured
     rather than assumed, because the same dialog opens at different widths on a
     small phone and in a browser. */
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () =>
      setFrame({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const baseScale =
    image && frame.width > 0
      ? Math.max(frame.width / image.naturalWidth, frame.height / image.naturalHeight)
      : 1;
  const scale = baseScale * zoom;

  const clamp = (value: { x: number; y: number }, at: number) => {
    if (!image) return value;
    const minX = Math.min(0, frame.width - image.naturalWidth * at);
    const minY = Math.min(0, frame.height - image.naturalHeight * at);
    return {
      x: Math.min(0, Math.max(minX, value.x)),
      y: Math.min(0, Math.max(minY, value.y)),
    };
  };

  /* Centre it once the picture and the frame are both known. */
  useEffect(() => {
    if (!image || frame.width === 0 || centred.current) return;
    centred.current = true;
    const at = Math.max(frame.width / image.naturalWidth, frame.height / image.naturalHeight);
    setOffset({
      x: (frame.width - image.naturalWidth * at) / 2,
      y: (frame.height - image.naturalHeight * at) / 2,
    });
  }, [image, frame]);

  const reset = () => {
    if (!image) return;
    setZoom(1);
    setOffset({
      x: (frame.width - image.naturalWidth * baseScale) / 2,
      y: (frame.height - image.naturalHeight * baseScale) / 2,
    });
  };

  const confirm = () => {
    if (!image || frame.width === 0 || busy) return;
    setBusy(true);

    const outWidth = 1080;
    const outHeight = Math.round(outWidth / aspect);
    const canvas = document.createElement('canvas');
    canvas.width = outWidth;
    canvas.height = outHeight;
    const context = canvas.getContext('2d');

    if (!context) {
      onConfirm(file);
      return;
    }

    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, outWidth, outHeight);
    /* The preview's own transform, scaled from the frame to the output: what was
       framed is what is sent, to the pixel. */
    const ratio = outWidth / frame.width;
    context.scale(ratio, ratio);
    context.translate(offset.x, offset.y);
    context.scale(scale, scale);
    context.drawImage(image, 0, 0);

    canvas.toBlob(
      (blob) => {
        setBusy(false);
        if (blob) onConfirm(blob);
        else onCancel();
      },
      'image/jpeg',
      0.9,
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('crop.title')}
      className="fixed inset-0 z-50 mx-auto flex w-full max-w-[430px] flex-col bg-ink-950 px-4 pb-5 pt-4 text-cream-50"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-subheading">{t('crop.title')}</p>
          <p className="mt-0.5 text-caption text-cream-50/70">{t('crop.hint')}</p>
        </div>
        <button
          type="button"
          aria-label={t('common.cancel')}
          onClick={onCancel}
          className="grid size-9 shrink-0 place-items-center rounded-full bg-cream-50/10"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      <div
        ref={stage}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            id: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            originX: offset.x,
            originY: offset.y,
          };
        }}
        onPointerMove={(event) => {
          const active = drag.current;
          if (!active || active.id !== event.pointerId) return;
          setOffset(
            clamp(
              {
                x: active.originX + (event.clientX - active.startX),
                y: active.originY + (event.clientY - active.startY),
              },
              scale,
            ),
          );
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        style={{ aspectRatio: String(aspect) }}
        className="relative mx-auto mt-4 w-full max-w-[340px] touch-none select-none overflow-hidden rounded-lg bg-ink-900"
      >
        {url ? (
          <img
            src={url}
            alt=""
            draggable={false}
            className="pointer-events-none absolute start-0 top-0 max-w-none origin-top-left"
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
          />
        ) : null}

        {/* The frame, in the app's own accent: the photo outside it is dimmed by
            the crop line rather than by a second overlay. */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-lg ring-2 ring-cream-50/80 ring-inset"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-1/3 h-px bg-cream-50/25"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-2/3 h-px bg-cream-50/25"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 start-1/3 w-px bg-cream-50/25"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 start-2/3 w-px bg-cream-50/25"
        />
      </div>

      <div className="mt-5">
        <div className="flex items-center justify-between text-caption text-cream-50/70">
          <span>{t('crop.zoom')}</span>
          <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
        </div>
        <input
          type="range"
          min={1}
          max={3}
          step={0.01}
          value={zoom}
          aria-label={t('crop.zoom')}
          onChange={(event) => {
            const next = Number(event.target.value);
            const at = baseScale * next;
            setOffset((current) => clamp(current, at));
            setZoom(next);
          }}
          className="mt-2 w-full accent-[var(--color-clay-500)]"
        />
      </div>

      {onSkip ? (
        <button
          type="button"
          onClick={onSkip}
          className="mx-auto mt-4 rounded-full py-1.5 text-caption font-medium text-cream-50/80 underline underline-offset-4"
        >
          {t('crop.skip')}
        </button>
      ) : null}

      <div className="mt-auto flex gap-2 pt-5">
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-full border-cream-50/30 bg-transparent text-cream-50"
          onClick={reset}
        >
          <RotateCcw className="size-4" aria-hidden />
          {t('crop.reset')}
        </Button>
        <Button
          type="button"
          className="h-11 flex-1 rounded-full bg-cream-50 text-ink-950"
          onClick={confirm}
          disabled={busy || !image}
        >
          {t('crop.apply')}
        </Button>
      </div>
    </div>
  );
}
