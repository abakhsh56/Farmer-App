import { Pause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChatAudio } from '@/data/chat';
import { useLocale } from '@/i18n/LocaleProvider';
import { formatDuration } from '@/shop/api/media';

/**
 * A voice note, played in place.
 *
 * The link is prepared when the bubble appears rather than when the finger lands.
 * The shop mints a sixty-second signature on demand, so the old implementation
 * awaited that signature inside the press — and a WebView, seeing a promise where
 * it expected a gesture, refused `play()` and left the farmer with a button that
 * did nothing. Prefetching the link keeps the press synchronous: the element has
 * its source, the gesture is still live, and the first word is heard immediately.
 *
 * One recording plays at a time. A second bubble pauses the first, which is what
 * makes a conversation of several notes listenable rather than a chorus.
 *
 * The states are the ones a message can actually be in:
 *
 *  · **sending** — the upload's own fraction, so a bar stuck at 40% is visibly
 *    stuck rather than a spinner that means nothing;
 *  · **failed** — the shop's sentence plus retry, because the recording is still
 *    here and re-sending it must not mean re-recording it;
 *  · **sent** — play/pause with elapsed time, resuming where it was paused.
 */

/** The one recording allowed to be audible. */
let activeAudio: HTMLAudioElement | null = null;

export function VoiceBubble({
  audio,
  mine,
  onResolve,
  onRetry,
  onDiscard,
}: {
  audio: ChatAudio;
  mine: boolean;
  /** Asks the shop for a fresh signed link. Links live sixty seconds. */
  onResolve?: () => Promise<string | null>;
  onRetry?: () => void;
  onDiscard?: () => void;
}) {
  const { t } = useLocale();
  const elementRef = useRef<HTMLAudioElement | null>(null);
  const resolveRef = useRef(onResolve);
  resolveRef.current = onResolve;
  const [source, setSource] = useState<string | null>(audio.url);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [resolving, setResolving] = useState(false);

  const duration = audio.durationMs > 0 ? audio.durationMs : 0;
  const sending = audio.status === 'sending';
  const failed = audio.status === 'failed';
  const progress = sending ? Math.max(0, Math.min(1, audio.progress ?? 0)) : 0;
  const played = duration > 0 ? Math.min(1, elapsed / duration) : 0;

  /**
   * The link, fetched once while the bubble is quiet.
   *
   * A note whose signature expires while the thread sits open is re-signed on the
   * next play attempt, not on a timer: a busy conversation must not mint a link a
   * minute for every recording in it.
   */
  useEffect(() => {
    if (audio.url) {
      setSource(audio.url);
      return;
    }
    if (!audio.serverId || !resolveRef.current) return;
    let cancelled = false;
    setResolving(true);
    void resolveRef.current().then(
      (url) => {
        if (cancelled) return;
        setSource(url);
        setResolving(false);
      },
      () => {
        if (!cancelled) setResolving(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [audio.serverId, audio.url]);

  useEffect(
    () => () => {
      const element = elementRef.current;
      element?.pause();
      if (activeAudio === element) activeAudio = null;
      elementRef.current = null;
    },
    [],
  );

  const elementFor = (url: string): HTMLAudioElement => {
    let element = elementRef.current;
    if (!element) {
      element = new Audio();
      element.preload = 'auto';
      /* iOS needs this to play a recording without taking over the screen. */
      (element as HTMLAudioElement & { playsInline: boolean }).playsInline = true;
      elementRef.current = element;
    }
    if (element.src !== url) element.src = url;

    element.ontimeupdate = () => setElapsed(element.currentTime * 1000);
    element.onplay = () => setPlaying(true);
    element.onpause = () => setPlaying(false);
    element.onended = () => {
      setPlaying(false);
      setElapsed(0);
    };
    element.onerror = () => {
      setPlaying(false);
      setElapsed(0);
    };
    return element;
  };

  const start = (url: string) => {
    const element = elementFor(url);
    if (activeAudio && activeAudio !== element) activeAudio.pause();
    activeAudio = element;

    /* Play resumes where the farmer paused; only a finished note starts over. */
    if (element.ended) element.currentTime = 0;
    const started = element.play();
    if (!started) return;
    void started.then(
      () => setPlaying(true),
      async () => {
        /*
         * An expired signature is the one failure worth retrying by itself. The
         * second attempt happens after the signature round trip, so a platform may
         * still refuse it; the control then returns to play rather than pretending
         * to speak.
         */
        if (!resolveRef.current || !audio.serverId) {
          setPlaying(false);
          return;
        }
        setResolving(true);
        try {
          const fresh = await resolveRef.current();
          if (!fresh) {
            setPlaying(false);
            return;
          }
          setSource(fresh);
          const next = elementFor(fresh);
          if (activeAudio && activeAudio !== next) activeAudio.pause();
          activeAudio = next;
          next.currentTime = 0;
          void next.play().then(
            () => setPlaying(true),
            () => setPlaying(false),
          );
        } finally {
          setResolving(false);
        }
      },
    );
  };

  /*
   * The recording is fetched while the bubble is quiet, not after the press.
   * `preload` alone is only a hint; `load()` is what actually asks the shop for
   * the bytes, so by the time a finger lands the clip is buffered and the press
   * is a play rather than the start of a download.
   */
  useEffect(() => {
    if (!source) return;
    const element = elementFor(source);
    element.preload = 'auto';
    element.load?.();
    // `elementFor` only wires this render's handlers; source is the real input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const toggle = () => {
    if (playing) {
      elementRef.current?.pause();
      setPlaying(false);
      return;
    }
    if (source) {
      start(source);
      return;
    }
    if (!resolveRef.current) return;
    setResolving(true);
    void resolveRef.current().then(
      (url) => {
        setResolving(false);
        if (url) {
          setSource(url);
          start(url);
        }
      },
      () => setResolving(false),
    );
  };

  const ink = mine ? 'text-brand-foreground' : 'text-foreground';
  const track = mine ? 'bg-brand-foreground/25' : 'bg-foreground/15';
  const fill = mine ? 'bg-brand-foreground' : 'bg-brand';

  return (
    <div className="flex min-w-40 flex-col gap-1.5">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={toggle}
          disabled={sending || failed || resolving || (!source && !onResolve)}
          aria-label={playing ? t('chat.voice.pause') : t('chat.voice.play')}
          className={`grid size-9 shrink-0 place-items-center rounded-full disabled:opacity-50 ${
            mine ? 'bg-brand-foreground/20' : 'bg-foreground/10'
          }`}
        >
          {playing ? (
            <Pause className={`size-4 ${ink}`} aria-hidden />
          ) : (
            <Play className={`size-4 ${ink} rtl:-scale-x-100`} aria-hidden />
          )}
        </button>

        <span className="flex flex-1 flex-col gap-1">
          <span className={`h-1.5 overflow-hidden rounded-full ${track}`}>
            <span
              className={`block h-full rounded-full ${fill} transition-[width]`}
              style={{ width: `${Math.round((sending ? progress : played) * 100)}%` }}
            />
          </span>
          <span
            className={`text-caption tabular-nums ${mine ? 'text-brand-foreground/80' : 'text-muted-foreground'}`}
            aria-live="polite"
          >
            {sending
              ? t('chat.voice.uploading', { percent: Math.round(progress * 100) })
              : formatDuration(playing || elapsed > 0 ? elapsed : duration)}
          </span>
        </span>
      </div>

      {failed ? (
        <div className="flex items-center justify-between gap-2">
          <span className={`text-caption ${mine ? 'text-brand-foreground/80' : 'text-muted-foreground'}`}>
            {t('chat.voice.failed')}
          </span>
          <span className="flex gap-1">
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                aria-label={t('chat.voice.retry')}
                className={`grid size-7 place-items-center rounded-full ${mine ? 'bg-brand-foreground/20' : 'bg-foreground/10'}`}
              >
                <RotateCcw className={`size-3.5 ${ink}`} aria-hidden />
              </button>
            ) : null}
            {onDiscard ? (
              <button
                type="button"
                onClick={onDiscard}
                aria-label={t('chat.voice.discard')}
                className={`grid size-7 place-items-center rounded-full ${mine ? 'bg-brand-foreground/20' : 'bg-foreground/10'}`}
              >
                <Trash2 className={`size-3.5 ${ink}`} aria-hidden />
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
    </div>
  );
}
