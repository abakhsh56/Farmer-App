import { Mic, Play, Square, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import { useSession } from '@/session/SessionProvider';
import { useVisits } from '@/visits/VisitProvider';
import { useShopApi } from './ShopApiProvider';
import { normaliseShopCode } from './api/deepLink';
import { formatDuration, voiceMimeTypeFor, voiceRecordingSupported } from './api/media';
import { VoiceComposer, useRecorderFailureText } from '@/chat/VoiceComposer';
import { useVoiceRecorder } from '@/chat/useVoiceRecorder';
import type { PendingRecording } from '@/chat/useVoiceRecorder';

/**
 * Asking the shop for a visit.
 *
 * A visit request carries three things a farmer can actually give: a personal
 * note, a voice message and the time that suits him. The note and the time are
 * the visit row itself; the recording is sent as the same voice note the chat
 * composer sends, so the owner hears the farmer's own words rather than a summary
 * of them. Nothing is sent until the shop accepts it, and the sheet stays open
 * until then.
 */

type Props = {
  onClose: () => void;
  /**
   * The shop the sheet was opened for, when it is opened from a shop or product
   * page rather than from that shop's own conversation.
   *
   * A shop the farmer is connected to takes the request over its backend. Any
   * other shop — a branch found in the directory, a listing on a product — has no
   * channel to it, so the same request goes into this phone's own visit book,
   * which is what that shop's page already did. One sheet either way.
   */
  dealer?: { id: string; name: string };
};

export function ShopRequestSheet({ onClose, dealer }: Props) {
  const { t } = useLocale();
  const shop = useShopApi();
  const visits = useVisits();
  const { requestIdentity } = useSession();
  const [note, setNote] = useState('');
  const [window, setWindow] = useState('');
  const [sending, setSending] = useState(false);
  const recorder = useVoiceRecorder();
  const recorderError = useRecorderFailureText(recorder.failure);
  const [voice, setVoice] = useState<PendingRecording | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const preview = useRef<HTMLAudioElement | null>(null);
  /* A connected shop has a channel; a shop the farmer only found does not. */
  const linked = shop.configured && (dealer === undefined || shop.credential?.shopId === dealer.id);
  const canRecord = linked && voiceRecordingSupported() && shop.mediaSupported;

  /* One object URL for the attached recording, revoked when it is replaced or the
     sheet closes: a cancelled voice note must not stay in the page's memory. */
  useEffect(() => {
    if (!voice) {
      preview.current?.pause();
      preview.current = null;
      setPreviewing(false);
      return;
    }
    const url = URL.createObjectURL(voice.blob);
    return () => {
      preview.current?.pause();
      preview.current = null;
      setPreviewing(false);
      URL.revokeObjectURL(url);
    };
  }, [voice]);

  const listen = () => {
    if (!voice) return;
    if (previewing) {
      preview.current?.pause();
      setPreviewing(false);
      return;
    }
    const url = URL.createObjectURL(voice.blob);
    const element = preview.current ?? new Audio(url);
    if (preview.current && element.src !== url) element.src = url;
    preview.current = element;
    element.currentTime = 0;
    void element.play().then(
      () => setPreviewing(true),
      () => setPreviewing(false),
    );
    element.onended = () => setPreviewing(false);
  };

  const submit = async () => {
    if (!linked) {
      requestIdentity(() => {
        if (!dealer) return;
        const result = visits.requestVisit(dealer.id);
        if (result.ok) {
          toast.success(t('visit.request.sent'));
          onClose();
        } else {
          toast.error(t(result.error));
        }
      }, 'session.why.visit');
      return;
    }

    setSending(true);
    try {
      /* The recording goes first. A visit row that says \"voice message\" while the
         bytes never arrived would be the one thing this sheet must not do. */
      if (voice) {
        const delivered = await shop.sendMedia({
          kind: 'voice',
          blob: voice.blob,
          mimeType: voiceMimeTypeFor(voice.mimeType),
          durationMs: voice.durationMs,
        });
        if (!delivered) {
          toast.error(t('shop.failed'));
          return;
        }
      }

      const ok = await shop.askVisit(note.trim() || null, window.trim() || null);
      if (ok) {
        toast.success(t('shop.request.sent'));
        onClose();
      } else {
        toast.error(t('shop.failed'));
      }
    } finally {
      setSending(false);
    }
  };

  const attach = (recording: PendingRecording) => {
    setVoice(recording);
    recorder.take();
  };

  return (
    <div
      role="presentation"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/60 px-4 pb-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('shop.request.visit')}
        onClick={(event) => event.stopPropagation()}
        className="max-h-[88dvh] w-full max-w-[430px] overflow-y-auto rounded-xl border border-border bg-card p-4 shadow-2xl"
      >
        <p className="text-subheading">{t('shop.request.visit')}</p>
        <p className="mt-0.5 text-caption text-muted-foreground">{t('shop.request.visitHint')}</p>

        <div className="mt-3 space-y-3">
          {linked ? null : (
            <p className="rounded-md bg-muted px-3.5 py-3 text-body-sm text-muted-foreground">
              {t('shop.request.visitToShop', { shop: dealer?.name ?? '' })}
            </p>
          )}

          {linked ? (
          <div>
            <label className="block text-caption text-muted-foreground" htmlFor="shop-note">
              {t('shop.request.note')}
            </label>
            <textarea
              id="shop-note"
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={t('shop.request.notePlaceholder')}
              className="mt-1 min-h-20 w-full resize-none rounded-md bg-muted px-3.5 py-2.5 text-body"
            />
          </div>
          ) : null}

          {canRecord ? (
            <div>
              <p className="text-caption text-muted-foreground">{t('shop.request.voice')}</p>

              {recorder.status !== 'idle' ? (
                <div className="mt-1 overflow-hidden rounded-md border border-border">
                  <VoiceComposer
                    status={recorder.status}
                    durationMs={recorder.durationMs}
                    recording={recorder.recording}
                    onSendNow={() => recorder.stop()}
                    onCancel={recorder.cancel}
                    onSend={attach}
                  />
                </div>
              ) : voice ? (
                <div className="mt-1 flex items-center gap-2 rounded-md bg-muted px-3 py-2">
                  <button
                    type="button"
                    onClick={listen}
                    aria-label={previewing ? t('chat.voice.pause') : t('chat.voice.play')}
                    className="grid size-9 shrink-0 place-items-center rounded-full bg-background text-brand"
                  >
                    {previewing ? (
                      <Square className="size-3.5" aria-hidden />
                    ) : (
                      <Play className="size-4 rtl:-scale-x-100" aria-hidden />
                    )}
                  </button>
                  <span className="flex-1 text-body-sm tabular-nums">
                    {t('shop.request.voiceReady', { duration: formatDuration(voice.durationMs) })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setVoice(null)}
                    aria-label={t('chat.voice.cancel')}
                    className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void recorder.start()}
                  className="mt-1 flex w-full items-center gap-2 rounded-md border border-dashed border-border px-3 py-2.5 text-start text-body-sm text-muted-foreground"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
                    <Mic className="size-4" aria-hidden />
                  </span>
                  {t('shop.request.voiceRecord')}
                </button>
              )}

              {recorderError ? (
                <p role="status" className="mt-1 text-caption text-amber-700 dark:text-amber-100">
                  {recorderError}
                </p>
              ) : null}
            </div>
          ) : null}

          {linked ? (
          <div>
            <label className="block text-caption text-muted-foreground" htmlFor="shop-window">
              {t('shop.request.window')}
            </label>
            <input
              id="shop-window"
              value={window}
              onChange={(event) => setWindow(event.target.value)}
              placeholder={t('shop.request.windowPlaceholder')}
              className="mt-1 h-11 w-full rounded-md bg-muted px-3.5 text-body"
            />
          </div>
          ) : null}
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="outline" className="h-11 flex-1 rounded-full" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            className="h-11 flex-1 rounded-full"
            onClick={() => void submit()}
            disabled={sending || recorder.status !== 'idle'}
          >
            {sending ? t('shop.request.sending') : t('shop.request.send')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Connecting to a shop by its code, inside the app.
 *
 * The deep link is the fast path; this is the fallback for the farmer who has the
 * code in front of them and no camera pointed at it — the same six characters, typed.
 */
export function ShopConnectSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  const shop = useShopApi();
  /* The shop identifies a farmer by his phone number, so a connect has to be
     attributable before it is sent — the same rule every other attributed action
     in the app follows. */
  const { account, requestIdentity } = useSession();
  const [code, setCode] = useState('');
  const [sending, setSending] = useState(false);
  /*
   * A join that waited for sign-in, resumed once the account is actually there.
   *
   * The sheet cannot hand the join to `requestIdentity` and let it run on its own:
   * the callback it stores was created before sign-in, so the shop client inside it
   * still sees "no account" and the join is refused with a generic failure. Waiting
   * for `account` and submitting from the render that has it is what makes the
   * code typed before signing in still work afterwards.
   */
  const [pendingJoin, setPendingJoin] = useState(false);

  const submit = async () => {
    const normalised = normaliseShopCode(code);
    if (!normalised) {
      toast.error(t('shop.connect.invalid'));
      return;
    }

    setSending(true);
    try {
      if (await shop.joinWithCode(normalised)) {
        toast.success(t('shop.join.joined', { shop: shop.credential?.shopName ?? '' }));
        onClose();
      } else {
        toast.error(t('shop.connect.failed'));
      }
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (!pendingJoin || !account) return;
    setPendingJoin(false);
    void submit();
    /* `submit` is deliberately not a dependency: this effect exists to run it from
       the render that has the account, and re-running on every render would send
       the join twice. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingJoin, account]);

  return (
    <div
      role="presentation"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/60 px-4 pb-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('shop.connect.title')}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[430px] rounded-xl border border-border bg-card p-4 shadow-2xl"
      >
        <p className="text-subheading">{t('shop.connect.title')}</p>
        <p className="mt-1 text-body-sm text-muted-foreground">{t('shop.connect.body')}</p>

        <input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder={t('shop.connect.placeholder')}
          aria-label={t('shop.connect.placeholder')}
          autoCapitalize="characters"
          className="mt-3 h-11 w-full rounded-md bg-muted px-3.5 text-body tracking-widest"
        />

        <div className="mt-4 flex gap-2">
          <Button variant="outline" className="h-11 flex-1 rounded-full" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            className="h-11 flex-1 rounded-full"
            onClick={() => {
              if (!account) {
                requestIdentity(() => setPendingJoin(true), 'session.why.message');
                return;
              }
              void submit();
            }}
            disabled={sending}
          >
            {t('shop.connect.submit')}
          </Button>
        </div>
      </div>
    </div>
  );
}
