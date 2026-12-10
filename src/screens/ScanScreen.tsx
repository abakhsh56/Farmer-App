import {
  Camera,
  ChevronLeft,
  Image as ImageIcon,
  Leaf,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
  Volume2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAiCredits } from '@/aiagent/AiCreditsProvider';
import { AnswerSources } from '@/components/AnswerSources';
import { ImageCropDialog } from '@/components/ImageCropDialog';
import { SectionLabel } from '@/components/SectionLabel';
import { EmptyState, LoadingState } from '@/components/States';
import { Button } from '@/components/ui/button';
import { compressImage } from '@/chat/compressImage';
import { useCredit } from '@/credit/CreditProvider';
import { dealerNameKey } from '@/data/dealers';
import { formatMoney, formatNumber } from '@/i18n/format';
import type { MessageKey } from '@/i18n/catalog';
import { useLocale } from '@/i18n/LocaleProvider';
import { LOCALE_REGISTRY } from '@/i18n/locales';
import { useLocation } from '@/location/LocationProvider';
import { useInsights } from '@/insights/InsightProvider';
import {
  Choicebox,
  ChoiceboxIndicator,
  ChoiceboxItem,
  ChoiceboxItemHeader,
  ChoiceboxItemTitle,
} from '@/components/kibo-ui/choicebox';
import { toImageRef } from '@/scan/imageRef';
import { readLeaf } from '@/scan/leafModel';
import { toScanSample } from '@/scan/sample';
import { useStockists } from '@/services/hooks';
import { useServices } from '@/services/registry';
import type { AiScanResult } from '@/services/types';
import { useSpeech } from '@/speech/SpeechProvider';

type Step = 'capture' | 'crop' | 'analysing' | 'blocked' | 'refused' | 'result';

type CropOption = { nameKey: MessageKey; code: string };

/**
 * The crops the gateway has published entries for. The code, not the label, is
 * what travels: the server accepts a client's crop only when it is one of this
 * farmer's own active crops, so sending a label would be ignored.
 */
const CROPS: ReadonlyArray<CropOption> = [
  { nameKey: 'crop.cotton', code: 'cotton' },
  { nameKey: 'crop.wheat', code: 'wheat' },
  { nameKey: 'crop.maize', code: 'maize' },
  { nameKey: 'crop.rice', code: 'rice' },
];

/**
 * The Crop check flow: a real photo, the farmer's crop, and what the AI gateway
 * says about the plant.
 *
 * What this screen used to be was a demonstration. It never asked the camera for
 * anything, waited 1200 ms, and printed a hardcoded `MATCH = 82` with a fixed
 * product underneath — a diagnosis-shaped screen that had read nothing. Two things
 * were missing, and only two:
 *
 *  · the photo never reached the model. `blob:` URLs are not images to the gateway,
 *    so `/ai/diagnose` was asked to describe a photo it had not received;
 *  · the result was not the gateway's. `AiScanResult` carries the diagnosis, the
 *    confidence the server computed from its own retrieval, the citations with
 *    their evidence tiers, the product chain read from the database and an
 *    escalation flag — none of it was rendered.
 *
 * Both are wired here. The screen no longer knows what a pest looks like: it asks,
 * shows what came back, and says how sure it is. Confidence below the product's
 * threshold escalates to a person instead of naming a treatment, which is the rule
 * the whole assistant is built on.
 *
 * Two things were added after that, and they are why the screen ends where it does:
 * the verdict can be rated ("was this right?"), and the shops that actually stock
 * the treatment are listed with a door into the order form. A diagnosis a farmer
 * cannot act on is trivia.
 */
export function ScanScreen({
  onBack,
  onOpenDealers,
  onOrder,
}: {
  /** Leaves the flow entirely — the pushed screen's own Back. */
  onBack: () => void;
  onOpenDealers: () => void;
  /**
   * The treatment's own door: the shop's shelf, with the product this diagnosis
   * named already in the basket.
   *
   * The scan does not build an order itself. The terms a farmer agrees to and the
   * total he is shown have to be the same form every other door opens, or the
   * price on a diagnosis would be a second, quieter way to order.
   */
  onOrder: (target: { dealerId: string; shopName: string; canonicalProductId: string }) => void;
}) {
  const { t, locale } = useLocale();
  const services = useServices();
  const insights = useInsights();
  const credit = useCredit();
  const aiCredits = useAiCredits();
  const speech = useSpeech();
  const speechTag = LOCALE_REGISTRY.ur.tag;

  const [step, setStep] = useState<Step>('capture');
  const [crop, setCrop] = useState<CropOption>(
    CROPS.find((option) => option.nameKey === insights.primary?.nameKey) ?? CROPS[0]!,
  );
  /** The framed photo waiting in the crop dialog, and the one being prepared. */
  const [framing, setFraming] = useState<File | null>(null);
  const [preparing, setPreparing] = useState(false);
  /** What was sent: the data URL the model reads, and a local URL for the bubble. */
  const [photo, setPhoto] = useState<{
    imageRef: string;
    previewUrl: string;
    /** Kept so the on-device classifier can read the same pixels. */
    blob: Blob;
  } | null>(null);
  const [result, setResult] = useState<AiScanResult | null>(null);
  /** The farmer's answer to the verdict, and whether it reached the gateway. */
  const [rating, setRating] = useState<'helpful' | 'not_this' | null>(null);
  const [ratingState, setRatingState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  /**
   * The separate question that follows "Not this": may this photo be kept?
   *
   * `idle` and `asked` are the two states before an answer, and `declined` is an
   * answer — not an error. A refusal hides the card and stores nothing. The photo
   * is never uploaded while this is anything other than `saving`.
   */
  const [keepState, setKeepState] = useState<
    'idle' | 'asking' | 'saving' | 'saved' | 'declined' | 'failed'
  >('idle');

  const camera = useRef<HTMLInputElement | null>(null);
  const gallery = useRef<HTMLInputElement | null>(null);

  /* The bubble's URL is local to this screen and would leak a file handle per
     diagnosis if it were never released. */
  const previewUrl = photo?.previewUrl;
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const speaking = speech.speaking === 'scan-verdict';
  const verdictSpeech = result
    ? [result.diagnosis, t('scan.uncertainty')].filter(Boolean).join('. ')
    : '';
  const warmVoice = speech.warm;
  useEffect(() => {
    if (step === 'result' && verdictSpeech) warmVoice(speechTag, verdictSpeech);
  }, [step, verdictSpeech, warmVoice, speechTag]);

  /**
   * Framed and shrunk first, then turned into the reference the gateway reads.
   *
   * The credit is spent at the request, not here, so closing the crop dialog or
   * picking a second photo costs nothing.
   */
  const prepare = async (picked: Blob) => {
    setPreparing(true);
    try {
      /* 1280 px and ~400 kB: enough leaf detail for the model, small enough for a
         2G line. `compressImage` never upscales, so a small photo is sent as is. */
      const compressed = await compressImage(picked, { mimeType: 'image/jpeg', maxEdge: 1280 });
      const imageRef = await toImageRef(compressed.blob);
      setPhoto({
        imageRef,
        previewUrl: URL.createObjectURL(compressed.blob),
        blob: compressed.blob,
      });
      setResult(null);
      setRating(null);
      setRatingState('idle');
      setKeepState('idle');
      setStep('crop');
    } catch {
      toast.error(t('scan.error.photo'));
    } finally {
      setPreparing(false);
    }
  };

  const startAnalysis = async () => {
    if (!photo || step === 'analysing') return;
    if (!aiCredits.spend('scan')) {
      setStep('blocked');
      return;
    }
    setStep('analysing');
    try {
      /*
       * The app's own classifier first, on this phone.
       *
       * It is the reading the vision model is worst at: measured on this
       * project's photos, PlantVillage MobileNetV2 named maize common rust at
       * 98% where the general model said 60%. Capped at four seconds because a
       * first run loads 9 MB of weights, and a slow phone must not look stuck —
       * no reading is a normal scan, a frozen screen is not.
       */
      const leaf = await Promise.race([
        readLeaf(photo.blob, crop.code).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000)),
      ]);

      const diagnosis = await services.ai.diagnose(photo.imageRef, {
        cropCode: crop.code,
        language: locale === 'ur' ? 'ur' : 'en',
        ...(leaf ? { specialist: leaf } : {}),
      });
      setResult(diagnosis);
      setRating(null);
      setRatingState('idle');
      setKeepState('idle');
      setStep(diagnosis.gate === 'agriculture' ? 'result' : 'refused');
    } catch {
      /* The server answers 401 for a guest and 502/503 when the model is down;
         both are "try again", never a diagnosis invented on the phone. */
      toast.error(t('scan.error.failed'));
      setStep('crop');
    }
  };

  /**
   * The rating goes to the same route the assistant's answers are rated on, keyed
   * by the request id the gateway returned with this verdict.
   *
   * "Not this" carries the `incorrect` reason: a wrong disease and a wrong crop
   * are different complaints, and the gateway already has a word for the one this
   * screen can detect. A failure is shown and the buttons come back, because a
   * rating a farmer meant to give should not be lost to one bad request.
   */
  const rate = async (verdict: 'helpful' | 'not_this') => {
    const requestId = result?.requestId;
    if (!requestId || ratingState === 'sending' || ratingState === 'sent') return;
    setRating(verdict);
    setRatingState('sending');
    try {
      await services.ai.feedback(
        requestId,
        verdict === 'helpful',
        verdict === 'helpful' ? undefined : 'incorrect',
      );
      setRatingState('sent');
      /* "Not this" is the one answer that carries information a model can learn
         from, so it is also the one that asks about keeping the photo. Asking
         after the rating, not before it, keeps a privacy question from standing
         between the farmer and the correction he wanted to give. */
      if (verdict === 'not_this') setKeepState('asking');
    } catch {
      setRating(null);
      setRatingState('failed');
    }
  };

  /**
   * The consent, then the upload.
   *
   * Called only from the "Yes, keep it" button. When the sample cannot be built —
   * no photo, no request id, an unsupported crop — nothing is uploaded and the
   * card says so honestly instead of pretending a photo was kept.
   */
  const keepPhoto = async () => {
    const sample = toScanSample({
      photo: photo?.blob ?? null,
      cropCode: crop.code,
      verdict: 'not_this',
      result,
    });
    if (!sample) {
      setKeepState('failed');
      return;
    }
    setKeepState('saving');
    try {
      await services.ai.contributeScanSample(sample);
      setKeepState('saved');
    } catch {
      setKeepState('failed');
    }
  };

  const restart = () => {
    setResult(null);
    setPhoto(null);
    setRating(null);
    setRatingState('idle');
    setKeepState('idle');
    setStep('capture');
  };

  /* ── capture ─────────────────────────────────────────────────────────── */

  if (step === 'capture') {
    return (
      <div className="flex flex-col px-4 pt-4 pb-6">
        <header className="flex items-center gap-2">
          <button
            type="button"
            aria-label={t('common.back')}
            onClick={onBack}
            className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
          >
            <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
          </button>
          <h1 className="text-title">{t('scan.title')}</h1>
        </header>
        <p className="mt-2 text-body-sm text-muted-foreground">{t('scan.intro')}</p>

        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          aria-label={t('scan.takePhoto')}
          className="hidden"
          onChange={(event) => {
            setFraming(event.target.files?.[0] ?? null);
            event.target.value = '';
          }}
        />
        <input
          ref={gallery}
          type="file"
          accept="image/*"
          aria-label={t('scan.gallery')}
          className="hidden"
          onChange={(event) => {
            setFraming(event.target.files?.[0] ?? null);
            event.target.value = '';
          }}
        />

        <button
          type="button"
          disabled={preparing}
          onClick={() => camera.current?.click()}
          className="mt-4 flex flex-col items-center gap-3 rounded-lg border border-dashed border-ink-300 bg-card px-4 py-10"
        >
          <span className="grid size-14 place-items-center rounded-full bg-brand-soft">
            <Camera className="size-6 text-brand" aria-hidden />
          </span>
          <span className="text-subheading">{t('scan.takePhoto')}</span>
        </button>

        <Button
          variant="outline"
          className="mt-3 h-12 w-full rounded-md"
          disabled={preparing}
          onClick={() => gallery.current?.click()}
        >
          <ImageIcon className="size-4.5" aria-hidden />
          {t('scan.gallery')}
        </Button>

        <p className="mt-3 text-caption text-muted-foreground">
          {t('agent.credits.costs', {
            chat: aiCredits.costOf('chat'),
            scan: aiCredits.costOf('scan'),
          })}
        </p>

        {framing ? (
          <ImageCropDialog
            file={framing}
            aspect={1}
            onCancel={() => setFraming(null)}
            onSkip={() => {
              const picked = framing;
              setFraming(null);
              if (picked) void prepare(picked);
            }}
            onConfirm={(framed) => {
              setFraming(null);
              void prepare(framed);
            }}
          />
        ) : null}
      </div>
    );
  }

  /* ── which crop ──────────────────────────────────────────────────────── */

  if (step === 'crop') {
    return (
      <div className="flex h-full flex-col px-4 pt-4 pb-6">
        <header className="flex items-center gap-2">
          <button
            type="button"
            aria-label={t('common.back')}
            onClick={restart}
            className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
          >
            <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
          </button>
          <h1 className="text-title">{t('scan.title')}</h1>
        </header>

        {photo ? (
          <img
            src={photo.previewUrl}
            alt={t('scan.photoAlt')}
            className="mt-3 size-24 rounded-md object-cover"
          />
        ) : null}

        <SectionLabel className="mt-4">{t('scan.step.crop')}</SectionLabel>
        <Choicebox
          value={crop.nameKey}
          onValueChange={(next) => {
            if (typeof next !== 'string') return;
            const chosen = CROPS.find((option) => option.nameKey === next);
            if (chosen) setCrop(chosen);
          }}
          className="mt-3"
        >
          {CROPS.map((option) => (
            <ChoiceboxItem key={option.nameKey} value={option.nameKey} className="rounded-md">
              <ChoiceboxItemHeader>
                <ChoiceboxItemTitle>{t(option.nameKey)}</ChoiceboxItemTitle>
                <ChoiceboxIndicator />
              </ChoiceboxItemHeader>
            </ChoiceboxItem>
          ))}
        </Choicebox>

        <Button className="mt-auto h-12 w-full rounded-md" onClick={() => void startAnalysis()}>
          {t('common.next')}
        </Button>
      </div>
    );
  }

  /* ── the allowance ───────────────────────────────────────────────────── */

  if (step === 'blocked') {
    return (
      <div className="flex h-full flex-col px-4 pt-4 pb-6">
        <header className="flex items-center gap-2">
          <button
            type="button"
            aria-label={t('common.back')}
            onClick={() => setStep('crop')}
            className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
          >
            <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
          </button>
          <h1 className="text-title">{t('scan.title')}</h1>
        </header>

        <EmptyState
          icon={ShieldAlert}
          title={t(aiCredits.refusedReason('scan') ?? 'agent.credits.exhausted')}
          body={t('agent.credits.blockedBody', {
            left: formatNumber(aiCredits.remaining, locale),
            cost: aiCredits.costOf('scan'),
            time: new Intl.DateTimeFormat(locale === 'ur' ? 'ur-PK' : 'en-PK', {
              hour: 'numeric',
              minute: '2-digit',
            }).format(new Date(aiCredits.resetsAt)),
          })}
          action={
            <Button variant="outline" className="h-11 rounded-full" onClick={restart}>
              {t('agent.credits.backToStart')}
            </Button>
          }
        />
      </div>
    );
  }

  /* ── not a plant, or nothing published about it ──────────────────────── */

  if (step === 'refused') {
    const offDomain = result?.gate === 'off_domain';
    return (
      <div className="flex h-full flex-col px-4 pt-4 pb-6">
        <header className="flex items-center gap-2">
          <button
            type="button"
            aria-label={t('common.back')}
            onClick={restart}
            className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
          >
            <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
          </button>
          <h1 className="text-title">{t('scan.title')}</h1>
        </header>

        <EmptyState
          icon={TriangleAlert}
          title={t(offDomain ? 'scan.offDomain.title' : 'scan.notCovered.title')}
          body={t(offDomain ? 'scan.offDomain.body' : 'scan.notCovered.body')}
          action={
            <Button variant="outline" className="h-11 rounded-full" onClick={restart}>
              {t('agent.credits.backToStart')}
            </Button>
          }
        />
      </div>
    );
  }

  /* ── reading the photo ───────────────────────────────────────────────── */

  if (step === 'analysing' || preparing) {
    return (
      <div className="flex h-full flex-col px-4 pt-4">
        <h1 className="text-title">{t('scan.title')}</h1>
        <LoadingState label={t('scan.analysing')} />
      </div>
    );
  }

  /* ── the diagnosis ───────────────────────────────────────────────────── */

  if (!result) return null;

  const confident = !result.escalate;
  const product = result.product;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2.5 border-b border-border px-4 py-3.5">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={restart}
          className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-inverted">
          <Leaf className="size-4.5 text-brand" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-subheading">{t('scan.assistant')}</span>
          <span className="block text-caption text-brand">{t('scan.analyzed')}</span>
        </span>
      </header>

      <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-4">
        {photo ? (
          <div className="flex justify-end">
            <img
              src={photo.previewUrl}
              alt={t('scan.photoAlt')}
              className="size-32 rounded-lg rounded-ee-sm object-cover"
            />
          </div>
        ) : null}

        <Bubble>
          <p className="text-overline text-muted-foreground uppercase">{t('scan.confidence.title')}</p>
          <span
            className={`mt-1.5 inline-flex items-center rounded-sm px-2.5 py-1 text-label font-medium ${
              confident
                ? 'bg-red-50 text-red-700 dark:bg-red-500/20 dark:text-red-100'
                : 'bg-amber-50 text-amber-800 dark:bg-amber-500/20 dark:text-amber-100'
            }`}
          >
            {t(confident ? 'scan.confidence.likely' : 'scan.confidence.check')} ·{' '}
            {t('agent.confidence', { pct: result.confidence })}
          </span>

          {/* What the model said it saw, before anything about treatment: the
              observation and the recommendation are different claims. */}
          {result.diagnosis ? (
            <>
              <p className="mt-3 text-overline text-muted-foreground uppercase">
                {t('scan.result.problem')}
              </p>
              <p className="mt-1 text-body font-medium leading-snug">{result.diagnosis}</p>
            </>
          ) : null}

          {/* The entry's own words, so the farmer can check the diagnosis against
              the plant in front of them instead of trusting a sentence. */}
          {result.symptoms && result.symptoms.length > 0 ? (
            <>
              <p className="mt-3 text-overline text-muted-foreground uppercase">
                {t('scan.result.symptoms')}
              </p>
              <ul className="mt-1 space-y-1">
                {result.symptoms.map((line) => (
                  <li key={line} className="flex gap-1.5 text-body-sm leading-snug">
                    <span aria-hidden>·</span>
                    <span className="min-w-0">{line}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          {result.explanation ? (
            <>
              <p className="mt-3 text-overline text-muted-foreground uppercase">
                {t('scan.result.why')}
              </p>
              <p className="mt-1 text-body-sm leading-relaxed">{result.explanation}</p>
            </>
          ) : null}

          {/* A diagnosis without a treatment is deliberate, not missing data:
              the server withholds the treatment line below its confirmation
              threshold. Saying so is the difference between "we are not sure"
              and a screen that looks like it forgot to load the advice. */}
          {result.diagnosis && !result.treatment ? (
            <>
              <p className="mt-3 text-overline text-muted-foreground uppercase">
                {t('scan.result.treatment')}
              </p>
              <p className="mt-1 text-body-sm leading-relaxed">{t('scan.result.withheld')}</p>
            </>
          ) : null}

          {result.treatment ? (
            <>
              <p className="mt-3 text-overline text-muted-foreground uppercase">
                {t('scan.result.treatment')}
              </p>
              <p className="mt-1 text-body-sm leading-relaxed">{result.treatment}</p>
              {result.guidanceSource ? (
                <p className="mt-1 text-caption text-muted-foreground">{result.guidanceSource}</p>
              ) : null}
            </>
          ) : null}

          <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
            {t('scan.confidence.body', { percent: result.confidence })}
          </p>
          <p className="mt-1 text-caption leading-relaxed text-muted-foreground">
            {t('scan.answer.model')}
          </p>
          {result.uncertaintyKey ? (
            <p className="mt-1 text-caption leading-relaxed text-muted-foreground">
              {t(result.uncertaintyKey)}
            </p>
          ) : null}

          <button
            type="button"
            aria-label={speaking ? t('weather.stopListening') : t('scan.listen')}
            aria-pressed={speaking}
            onClick={() => {
              if (speaking) {
                speech.stop();
                return;
              }
              speech.speak({ id: 'scan-verdict', text: verdictSpeech, lang: speechTag });
            }}
            className="mt-2.5 inline-flex w-fit items-center gap-1.5 rounded-full bg-brand-soft px-2.5 py-1.5 text-label text-brand"
          >
            <Volume2 className="size-3.5" aria-hidden />
            {speaking ? t('weather.stopListening') : t('scan.listen')}
          </button>

          <AnswerSources citations={result.citations} locale={locale} t={t} />
        </Bubble>

        {/* Below the threshold the app does not name a treatment at all — that is
            the rule, and this is the one place it shows on this screen. */}
        {result.escalate ? (
          <Bubble className="bg-amber-50 dark:bg-amber-500/10">
            <p className="flex items-center gap-2 text-body font-medium text-amber-900 dark:text-amber-100">
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              {t('scan.escalate.title')}
            </p>
            <p className="mt-1 text-body-sm leading-relaxed text-amber-900/85 dark:text-amber-100/85">
              {t('scan.escalate.body')}
            </p>
            <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
              {t('scan.uncertainty')}
            </p>
          </Bubble>
        ) : null}

        {/* A verdict the farmer can answer back to. Only offered when the gateway
            gave this answer an id to key a rating on: without one there is
            nothing to attach it to, and a button that sends nothing is worse
            than no button. */}
        {result.requestId ? (
          <div className="rounded-md border border-border bg-muted/40 p-3.5">
            <p className="text-body-sm font-medium">{t('scan.feedback.prompt')}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={rating === 'helpful'}
                disabled={ratingState === 'sending' || ratingState === 'sent'}
                onClick={() => void rate('helpful')}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-label disabled:opacity-50"
              >
                <ThumbsUp className="size-4" aria-hidden />
                <span>{t('scan.feedback.helpful')}</span>
              </button>
              <button
                type="button"
                aria-pressed={rating === 'not_this'}
                disabled={ratingState === 'sending' || ratingState === 'sent'}
                onClick={() => void rate('not_this')}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-label disabled:opacity-50"
              >
                <ThumbsDown className="size-4" aria-hidden />
                <span>{t('scan.feedback.notThis')}</span>
              </button>
            </div>
            {ratingState === 'sent' ? (
              <p role="status" className="mt-2 text-label text-brand">
                {t('scan.feedback.thanks')}
              </p>
            ) : null}
            {ratingState === 'failed' ? (
              <p role="alert" className="mt-2 text-label text-red-700 dark:text-red-100">
                {t('scan.feedback.failed')}
              </p>
            ) : null}

            {/* The consent question, and only after "Not this". Nothing is uploaded
                until the farmer presses the yes button, and a no leaves no trace
                beyond the rating he already sent. */}
            {keepState === 'asking' || keepState === 'saving' ? (
              <div className="mt-3 border-t border-border pt-3">
                <p className="text-body-sm font-medium">{t('scan.keep.prompt')}</p>
                <p className="mt-1 text-caption leading-relaxed text-muted-foreground">
                  {t('scan.keep.body')}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={keepState === 'saving'}
                    onClick={() => void keepPhoto()}
                    className="inline-flex min-h-11 items-center rounded-full bg-brand px-3.5 text-label font-medium text-brand-foreground disabled:opacity-50"
                  >
                    {t('scan.keep.yes')}
                  </button>
                  <button
                    type="button"
                    disabled={keepState === 'saving'}
                    onClick={() => setKeepState('declined')}
                    className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-3.5 text-label disabled:opacity-50"
                  >
                    {t('scan.keep.no')}
                  </button>
                </div>
              </div>
            ) : null}

            {keepState === 'saved' ? (
              <p role="status" className="mt-2 text-label text-brand">
                {t('scan.keep.saved')}
              </p>
            ) : null}
            {keepState === 'failed' ? (
              <p role="alert" className="mt-2 text-label text-amber-800 dark:text-amber-100">
                {t('scan.keep.failed')}
              </p>
            ) : null}
          </div>
        ) : null}

        {/* The treatment comes from the cited entry, and its registration and
            dealer ids are read from the database — never written beside the
            diagnosis. No product means no shopping block, not a canned one. */}
        {product ? (
          <Bubble className="bg-surface-inverted text-cream-50">
            <p className="text-caption font-medium tracking-[0.08em] text-brand uppercase">
              {t('scan.treatmentTitle')}
            </p>
            <p className="mt-1.5 text-subheading text-cream-50">{product.name}</p>
            {product.registrationNo ? (
              <p className="mt-0.5 text-label text-cream-50/75">
                {t('scan.product.evidence', { number: product.registrationNo })}
              </p>
            ) : null}
            <p className="mt-0.5 text-caption text-cream-50/60">{t('scan.product.chain')}</p>

            {/* The treatment is only half the answer; the counter is the other
                half. These are live listings of this product near the farmer,
                each one a door into the order form with it already selected. */}
            <StockistRows canonicalProductId={product.canonicalId} onOrder={onOrder} />

            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => credit.open()}
                className="flex-1 rounded-md bg-brand py-2.5 text-center text-body-sm font-medium text-brand-foreground"
              >
                {t('scan.requestCredit')}
              </button>
              <button
                type="button"
                onClick={onOpenDealers}
                className="flex-1 rounded-md bg-white/12 py-2.5 text-center text-body-sm font-medium text-white"
              >
                {t('scan.viewDealers')}
              </button>
            </div>
          </Bubble>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Who near the farmer actually lists the treatment, and the way to the counter.
 *
 * Read from the dealer projection rather than written beside the diagnosis, for
 * the same reason the product is: a shop appears because it currently carries
 * the product, and the price is that listing's own. Opening a row does not order
 * anything by itself — it opens the shop's shelf with this product selected, so
 * the total, the terms and the order the dealer receives are the real ones.
 */
function StockistRows({
  canonicalProductId,
  onOrder,
}: {
  canonicalProductId: string;
  onOrder: (target: { dealerId: string; shopName: string; canonicalProductId: string }) => void;
}) {
  const { t, locale } = useLocale();
  const location = useLocation();
  const stockists = useStockists(
    canonicalProductId,
    location.radiusKm,
    location.dealerOrigin ?? location.activePoint,
  );

  if (stockists.status === 'loading' && stockists.data.length === 0) {
    return <p className="mt-2 text-label text-cream-50/70">{t('scan.product.checking')}</p>;
  }
  if (stockists.status === 'error' && stockists.data.length === 0) {
    return (
      <p role="status" className="mt-2 text-label text-cream-50/70">
        {t('scan.product.error')}
      </p>
    );
  }
  if (stockists.data.length === 0) {
    return (
      <p className="mt-2 text-label text-cream-50/80">
        {t('scan.product.none', { radius: formatNumber(location.radiusKm, locale) })}
      </p>
    );
  }

  return (
    <ul className="mt-2 space-y-1.5">
      {stockists.data.slice(0, 3).map((row) => {
        const nameKey = dealerNameKey(row.dealerId);
        const name = nameKey ? t(nameKey) : row.name;
        return (
          <li key={row.dealerId}>
            <button
              type="button"
              onClick={() => onOrder({ dealerId: row.dealerId, shopName: name, canonicalProductId })}
              className="flex w-full items-center gap-2 rounded-md bg-white/10 px-3 py-2.5 text-start"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body-sm font-medium text-cream-50">
                  {name}
                </span>
                <span className="mt-0.5 block text-caption text-cream-50/70">
                  {t('common.km', { km: formatNumber(row.distanceKm, locale) })}
                  {' · '}
                  {row.unitPrice === null
                    ? t('scan.product.askPrice')
                    : formatMoney(row.unitPrice, locale, t)}
                </span>
              </span>
              <span className="shrink-0 rounded-full bg-brand px-2.5 py-1 text-caption font-medium text-brand-foreground">
                {t('scan.product.order')}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** An incoming message row: assistant avatar, then the bubble. */
function Bubble({
  children,
  className = 'bg-muted',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="flex gap-2">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-inverted">
        <Leaf className="size-3.5 text-brand" aria-hidden />
      </span>
      <div className={`max-w-[85%] rounded-lg rounded-ss-sm px-3.5 py-3.5 ${className}`}>
        {children}
      </div>
    </div>
  );
}
