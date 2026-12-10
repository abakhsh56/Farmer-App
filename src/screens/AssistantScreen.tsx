import {
  Camera,
  ChevronDown,
  ChevronLeft,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Mic,
  TriangleAlert,
  Volume2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAiCredits } from '@/aiagent/AiCreditsProvider';
import {
  SIGN_IN_FAILURE,
  diagnosePhoto,
  respond,
  type AgentDeps,
  type AgentReply,
} from '@/aiagent/agent';
import { useCredit } from '@/credit/CreditProvider';
import { append, createState, hydrate, serialise, turnId, type AssistantState } from '@/assistant/store';
import {
  answerOf,
  detectKind,
  draftFromText,
  fillSlot,
  isReady,
  type RequestDraft,
} from '@/assistant/requestFlow';
import { AnswerSources } from '@/components/AnswerSources';
import { ImageCropDialog } from '@/components/ImageCropDialog';
import { SectionLabel } from '@/components/SectionLabel';
import { compressImage } from '@/chat/compressImage';
import { Button } from '@/components/ui/button';
import { dealerNameKey } from '@/data/dealers';
import { useInsights } from '@/insights/InsightProvider';
import { useVisits } from '@/visits/VisitProvider';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { LOCALE_REGISTRY, type Locale } from '@/i18n/locales';
import { formatMoney, formatNumber, intlLocale } from '@/i18n/format';
import { useLocation } from '@/location/LocationProvider';
import type { Verdict } from '@/scan/analyze';
import { useServices } from '@/services/registry';
import { distanceKmBetween } from '@/shop/geo';
import { useShopApi } from '@/shop/ShopApiProvider';
import { ownerFor, usePersistentDocument } from '@/services/persistence';
import { toImageRef } from '@/scan/imageRef';
import { useSession } from '@/session/SessionProvider';
import { useSpeech } from '@/speech/SpeechProvider';
import { recordingSupported, startRecording, type Recording } from '@/speech/record';
import { urduHalf } from '@/speech/urdu';
import {
  isRateQuotable,
  rateRange,
  type AiAnswer,
  type AiAppDealer,
  type AiAppProduct,
} from '@/services/types';

/**
 * The assistant, as a conversation.
 *
 * This is the tab that replaced the camera. Asking is what a farmer does most
 * days; photographing a leaf is what they do when something looks wrong, and that
 * flow still exists — it is reached from the Home card's *Crop check* row, and by
 * attaching a photo here.
 *
 * Three pieces of layout are product decisions rather than styling:
 *
 *  · **The header and the composer do not scroll.** The thread is the only thing
 *    that moves, so the question box is always under the thumb and the way out of
 *    the conversation is always at the top. A chat whose composer can be scrolled
 *    away is a chat that feels like a form.
 *
 *  · **The thread is saved as a document.** It goes through the same
 *    `usePersistentDocument` route as every other store, so a question survives a
 *    reload, is written to the phone before the backend, and reaches the backend
 *    through the same queue when there is one. What is stored is the sentence and
 *    its source; the rich cards are live service output and are re-made, never
 *    replayed as stale numbers.
 *
 *  · **Motion carries the liveliness, not colour.** One arrival animation, three
 *    typing dots, one listening pulse. The palette stays at the product's 5–8%
 *    brand accent, which is what keeps a conversation readable at 11px in Urdu.
 *
 * The rule under all of it is the product's: the assistant may explain, but it
 * may not invent. Weather, prices, shops and stock come from the services the rest
 * of the app reads, and every answer shows the source it was read from.
 */

/** What the screen keeps for a live turn, and cannot reconstruct after a reload. */
type Live = { kind: 'reply'; reply: AgentReply } | { kind: 'local'; verdict: Verdict };

/**
 * `onBack` rather than a tab change: this screen is opened *from* a tab and hides
 * the tab bar while it is up, so the way out has to be a named destination and not
 * the absence of one.
 */
/** The words the speaker reads for one answer: the Urdu half, or the whole reply. */
function spokenAnswer(turn: { text: string; detail?: string }): string {
  const combined = [turn.text, turn.detail].filter(Boolean).join('. ');
  return /english\s*:/i.test(turn.text) ? urduHalf(turn.text) : combined;
}

export function AssistantScreen({ onBack }: { onBack: () => void }) {
  const { t, locale } = useLocale();
  const credits = useAiCredits();
  const services = useServices();
  const location = useLocation();
  const insights = useInsights();
  /* The two other workflows the farmer talks about, read from their own stores so
     the answer and the screen cannot disagree about what is owed or pending. */
  const creditBook = useCredit();
  const visitBook = useVisits();
  /*
   * The shop network itself, which is the only source that carries a counter's
   * phone number. The marketplace read the assistant used to receive held names
   * and distances, so "nearest dealer ka number?" could only be answered with "I
   * do not have a number" — while the Shop tab was showing one.
   */
  const shopApi = useShopApi();
  const speech = useSpeech();
  const { account, isGuest } = useSession();

  /*
   * The conversation belongs to the *account* when there is one, exactly like
   * every other document: a shared phone must not hand the next person the last
   * person's questions.
   */
  const ownerId = useMemo(() => ownerFor(account?.id ?? null), [account?.id]);
  const document = usePersistentDocument<AssistantState>({
    collection: 'assistant',
    ownerId,
    seed: createState,
    hydrate,
    serialise,
  });
  const turns = document.data.turns;

  /*
   * The live half of each reply, by turn id: the weather tiles, the shop rows,
   * the evidence list. Deliberately in memory rather than in the document — they
   * are readings with an observation time, and re-showing last week's as today's
   * answer is the confidence this app exists not to fake.
   */
  const live = useRef(new Map<string, Live>());

  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [listening, setListening] = useState(false);
  /* The recording is uploaded and transcribed: the button has stopped listening but
     the words have not arrived yet, and that gap needs its own sentence. */
  const [transcribing, setTranscribing] = useState(false);
  const [crop, setCrop] = useState<File | null>(null);
  const recording = useRef<Recording | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const objectUrls = useRef<string[]>([]);

  const micAvailable = recordingSupported();

  useEffect(
    () => () => {
      objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
      recording.current?.stop();
      speech.stop();
    },
    // The voice is stopped once, when the screen goes away; re-running this on
    // every render of `speech` would cut a reply off mid-sentence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /*
   * The thread follows the conversation: a new answer is the thing the farmer is
   * waiting for, and making them scroll for it is the failure a chat fixes.
   */
  useEffect(() => {
    const element = thread.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [turns.length, thinking]);

  /* An answer's voice is made as the answer appears, so pressing Listen starts
     the sentence instead of fetching it. */
  const latestAnswer = [...turns].reverse().find((turn) => turn.role === 'assistant');
  const latestAnswerId = latestAnswer?.id;
  const latestAnswerSpeech = latestAnswer ? spokenAnswer(latestAnswer) : '';
  const warmVoice = speech.warm;
  useEffect(() => {
    if (latestAnswerSpeech) warmVoice(LOCALE_REGISTRY.ur.tag, latestAnswerSpeech);
  }, [latestAnswerId, latestAnswerSpeech, warmVoice]);

  /** Everything the assistant may read, read from the live services at call time. */
  const deps = (): AgentDeps => ({
    ask: (question, context) => services.ai.ask(question, context),
    diagnose: (imageRef, context) => services.ai.diagnose(imageRef, context),
    weather: () =>
      services.weather.current({ lat: location.activePoint.lat, lon: location.activePoint.lon }),
    /* The origin rule is the Shop tab's: a temporary area is passed explicitly,
       and with no saved location the point in play is passed too, so a guest's
       question is never refused for having no origin. */
    dealers: (radiusKm) =>
      services.dealer.search({ radiusKm, origin: location.dealerOrigin ?? location.activePoint }),
    market: () => services.market.rates(),
    radiusKm: location.radiusKm,
    /*
     * Urdu, always.
     *
     * The farmer asks in Urdu and the answer is meant to be read (and heard) in
     * Urdu even when the interface was left in English. The knowledge gateway
     * uses this to choose the reply language; the app's own chrome still follows
     * the language setting.
     */
    language: 'ur',
    /* The last two exchanges, so a follow-up refers to the right crop and pest.
       Only the farmer's words and the reply text travel, never the service rows. */
    history: turns.slice(-4).map((turn) => ({ role: turn.role, text: turn.text })),
    /*
     * The same readings the screens are showing, attached to the question.
     *
     * This is what makes any wording answerable: the model does not need the
     * sentence to contain the word "weather" or "rate" to answer about either.
     * A failed service simply leaves that reading out; the prompt then says the
     * app does not have it, and nothing is invented to take its place.
     */
    appData: async (question) => {
      const point = location.activePoint;
      const origin = location.dealerOrigin ?? point;
      const crop = insights.primary;
      const [weather, dealers, market, products] = await Promise.allSettled([
        services.weather.current({ lat: point.lat, lon: point.lon }),
        services.dealer.search({ radiusKm: location.radiusKm, origin }),
        services.market.rates(),
        /*
         * The shops' own shelves, searched with the farmer's words.
         *
         * "Urea kahan milega?" and "is there Tilt nearby?" are questions about
         * stock, and a shop list cannot answer them. This is the same product
         * search the Shop tab's search page runs, over the nearest shops, so the
         * answer names the counter, the price and the stock the listing holds.
         */
        services.dealer.searchProducts({ radiusKm: location.radiusKm, origin, query: question }),
      ]);

      const reading =
        weather.status === 'fulfilled' &&
        weather.value.status !== 'failing' &&
        weather.value.error === undefined
          ? {
              tempC: weather.value.data.tempC,
              humidityPct: weather.value.data.humidityPct,
              windKph: weather.value.data.windKph,
              condition: weather.value.data.conditionKey
                ? t(weather.value.data.conditionKey)
                : weather.value.data.conditionText,
              observedAt: weather.value.observedAt,
              source: weather.value.sourceLabel,
            }
          : null;

      /*
       * One shop list, merged from the two places a shop exists.
       *
       * The Shop tab already merges them (the platform is authoritative for the
       * name and the number; the marketplace for verification and opening hours),
       * and the assistant must read the same rows the farmer can see. Keyed by
       * name because the two systems mint different ids for the same counter.
       */
      const byName = new Map<string, AiAppDealer>();
      const addShop = (row: AiAppDealer) => {
        const key = row.name.trim().toLowerCase();
        if (!key) return;
        const existing = byName.get(key);
        byName.set(key, {
          name: row.name,
          distanceKm: row.distanceKm ?? existing?.distanceKm ?? null,
          openNow: row.openNow ?? existing?.openNow ?? null,
          verified: row.verified || (existing?.verified ?? false),
          phone: row.phone ?? existing?.phone ?? null,
          address: row.address ?? existing?.address ?? null,
        });
      };

      for (const shop of shopApi.shops) {
        addShop({
          name: shop.name,
          distanceKm:
            shop.latitude !== null && shop.longitude !== null
              ? Number(
                  distanceKmBetween(point, { lat: shop.latitude, lon: shop.longitude }).toFixed(1),
                )
              : null,
          openNow: null,
          verified: false,
          phone: shop.phone,
          address: shop.locationLabel ?? shop.city,
        });
      }

      if (dealers.status === 'fulfilled' && dealers.value.status !== 'failing') {
        for (const dealer of dealers.value.data.slice(0, 8)) {
          const key = dealerNameKey(dealer.id);
          const name = key ? t(key as MessageKey) : dealer.name;
          addShop({
            name,
            distanceKm: dealer.distanceKm,
            openNow: dealer.openNow === undefined ? null : dealer.openNow,
            verified: dealer.verifiedAt !== null,
            phone: byName.get(name.trim().toLowerCase())?.phone ?? null,
            address: null,
          });
        }
      }

      const shops = [...byName.values()]
        .sort((a, b) => (a.distanceKm ?? Number.POSITIVE_INFINITY) - (b.distanceKm ?? Number.POSITIVE_INFINITY))
        .slice(0, 8);

      /* What those shops have actually listed, nearest first. A price or a stock
         count is quoted only as the shop sent it; NULL stays NULL. */
      const listings: AiAppProduct[] =
        products.status === 'fulfilled' && products.value.status !== 'failing'
          ? products.value.data.slice(0, 8).map((hit) => ({
              name: hit.product.name,
              brand: hit.product.brand,
              category: hit.product.category,
              packSize: hit.product.packSize,
              price: hit.product.unitPrice,
              currency: hit.product.currency,
              inStock: hit.product.inStock,
              availableQty: hit.product.availableQty,
              shop: hit.dealerName,
              distanceKm: hit.distanceKm,
              phone: byName.get(hit.dealerName.trim().toLowerCase())?.phone ?? null,
            }))
          : [];

      const rates =
        market.status === 'fulfilled' && market.value.status !== 'failing'
          ? market.value.data.slice(0, 6).map((rate) => {
              const range = rateRange([rate]);
              return {
                name: rate.nameKey ? t(rate.nameKey) : rate.nameEn,
                min: range?.min ?? null,
                max: range?.max ?? null,
                market: rate.marketName,
                observedAt: new Date(rate.observedOn).getTime(),
              };
            })
          : [];

      return {
        weather: reading,
        dealers: shops,
        products: listings,
        market: rates,
        point,
        radiusKm: location.radiusKm,
        credit: creditBook.data.requests.slice(-4).map((entry) => {
          const terms = entry.terms[entry.terms.length - 1];
          const agreement = creditBook.data.agreements.find((row) => row.requestId === entry.id);
          return {
            shop: t(entry.dealerKey),
            product: t(entry.productKey),
            status: entry.status,
            amount: terms ? terms.amount : null,
            fee: terms ? terms.fee : null,
            due: terms ? t(terms.dueKey) : null,
            outstanding: agreement ? creditBook.outstandingOf(agreement) : null,
          };
        }),
        visits: visitBook.requests.slice(-4).map((entry) => {
          const key = dealerNameKey(entry.dealerKey);
          return {
            shop: key ? t(key) : entry.dealerKey,
            status: entry.status,
            requestedAt: entry.createdAt,
          };
        }),
        advisories: insights.personalized.slice(0, 4).map((row) => ({
          title: locale === 'ur' && row.titleUr ? row.titleUr : row.title,
          body: locale === 'ur' && row.bodyUr ? row.bodyUr : row.body,
          source: row.sourceLabel ?? row.source,
          kind: row.kind,
        })),
        crop: crop ? t(crop.nameKey) : null,
        stage: crop ? t(crop.stageKey) : null,
        place: location.placeLabel || null,
        now: Date.now(),
      };
    },
  });

  const push = (turn: Parameters<typeof append>[1]) => {
    document.setData((current) => append(current, turn));
  };

  /**
   * One question, one credit, charged before the request.
   *
   * A refusal is answered with the reason and the time the allowance returns, not
   * with a spinner for work that was never going to happen.
   */
  /*
   * A request that is being collected, read back or waiting on a yes.
   *
   * It is live state, not a stored turn: what is stored is the sentence the
   * assistant said, and a confirmation card replayed after a reload would ask the
   * farmer to confirm a request he already sent or already dropped.
   */
  const [requestDraft, setRequestDraft] = useState<RequestDraft | null>(null);
  const sendingRequest = useRef(false);

  const readBack = (draft: RequestDraft): string =>
    draft.kind === 'credit'
      ? t('agent.request.readCredit', {
          amount: formatMoney(draft.amount ?? 0, locale, t),
          note: draft.note,
        })
      : t('agent.request.readVisit', {
          purpose: draft.purpose,
          when: draft.window ? t('agent.request.when', { when: draft.window }) : '',
        });

  const say = (text: string, kind: 'answer' | 'failed' = 'answer') => {
    push({ id: turnId(), at: Date.now(), role: 'assistant' as const, text, kind });
  };

  /**
   * The one call, made once.
   *
   * There is no idempotency key on either request, so a second call is a second
   * card in the shop's queue. The guard is the ref, not the button: two taps in
   * the same frame both pass a state check.
   */
  const sendRequest = async (draft: RequestDraft) => {
    if (sendingRequest.current) return;
    sendingRequest.current = true;
    setThinking(true);
    try {
      const ok =
        draft.kind === 'credit'
          ? await shopApi.askCredit(draft.amount ?? 0, draft.note.trim() || null)
          : await shopApi.askVisit(draft.purpose.trim() || null, draft.window);
      say(
        t(
          ok
            ? draft.kind === 'credit'
              ? 'agent.request.sentCredit'
              : 'agent.request.sentVisit'
            : 'agent.request.failed',
        ),
        ok ? 'answer' : 'failed',
      );
      setRequestDraft(null);
    } finally {
      sendingRequest.current = false;
      setThinking(false);
    }
  };

  const cancelRequest = () => {
    setRequestDraft(null);
    say(t('agent.request.cancelled'));
  };

  /**
   * Collect, read back, and stop.
   *
   * Returns true when the sentence was a request (or an answer to one), so the
   * screen does not also send it to the model: an order is not a question, and a
   * model asked to answer it would either chat about it or send a second card.
   */
  const handleRequest = (question: string): boolean => {
    const answer = answerOf(question);

    if (requestDraft?.awaiting) {
      const filled = fillSlot(requestDraft, question);
      if (!isReady(filled)) {
        say(t(filled.awaiting === 'amount' ? 'agent.request.askAmount' : 'agent.request.askPurpose'));
        setRequestDraft(filled);
        return true;
      }
      say(readBack(filled));
      setRequestDraft({ ...filled, awaiting: null });
      return true;
    }

    if (requestDraft) {
      if (answer === 'no') {
        cancelRequest();
        return true;
      }
      if (answer === 'yes') {
        void sendRequest(requestDraft);
        return true;
      }
    }

    const kind = detectKind(question);
    if (!kind) return false;

    /* A request is sent with the shop's own token, so there has to be one. */
    if (!shopApi.credential) {
      say(t('agent.request.needShop'), 'failed');
      return true;
    }

    const draft = draftFromText(question, kind);
    if (!isReady(draft)) {
      say(t(draft.awaiting === 'amount' ? 'agent.request.askAmount' : 'agent.request.askPurpose'));
      setRequestDraft(draft);
      return true;
    }

    say(readBack(draft));
    setRequestDraft({ ...draft, awaiting: null });
    return true;
  };

  const ask = async (text: string) => {
    const question = text.trim();
    if (thinking || question.length === 0) return;
    if (!credits.spend('chat')) {
      toast.error(t(credits.refusedReason('chat') ?? 'agent.credits.exhausted'));
      return;
    }

    const asked = { id: turnId(), at: Date.now(), role: 'farmer' as const, text: question };
    push(asked);
    setInput('');
    setThinking(true);

    /* An order or a visit is not a question for the model; it has its own flow. */
    if (handleRequest(question)) {
      setThinking(false);
      return;
    }

    const reply = await respond(question, deps());

    /*
     * A failed call falls back to the offline gate rather than to nothing. The
     * deterministic rules in `scan/analyze` still refuse an off-topic question and
     * still hand an uncovered one to a person, and the screen says which of the
     * two answered — that sentence is the difference between a degraded answer
     * and a broken app.
     */
    /*
     * A failed call is reported as a failed call. It used to fall back to the
     * offline domain gate, which turned "the assistant could not be reached"
     * into "this is not covered by approved sources" — a content refusal for a
     * transport problem, and the sentence the farmer saw as a broken chatbot.
     */
    const outcome: Live = { kind: 'reply', reply };

    const answered = { id: turnId(), at: Date.now(), role: 'assistant' as const, ...summarise(outcome, t, locale) };
    live.current.set(answered.id, outcome);
    push(answered);
    speech.warm(LOCALE_REGISTRY.ur.tag, spokenAnswer(answered));
    setThinking(false);
  };

  /**
   * A photo is a diagnosis, not a chat turn, and it costs what a diagnosis costs.
   * The same service the Crop check screen uses, reached from the conversation.
   */
  const sendPhoto = (file: File | undefined) => {
    if (!file || thinking) return;
    /* Framed first, then paid for: a credit is spent on a diagnosis, not on
       opening a crop dialog the farmer may close again. */
    setCrop(file);
  };

  /** The framed photo, made smaller before it leaves the phone and then diagnosed. */
  const diagnose = async (picked: Blob) => {
    if (thinking) return;

    /*
     * The gateway needs a signed-in farmer, because the daily allowance is per
     * farmer. A guest's photo used to be compressed, uploaded and refused with
     * 401, so the reply read "That could not be answered / Sign in to use the
     * assistant." — the one thing they could act on, worded as a broken bot, and
     * a credit spent on it. The photo stays in the thread; the answer slot gets
     * the sign-in card with its button.
     */
    if (isGuest) {
      push({
        id: turnId(),
        at: Date.now(),
        role: 'farmer' as const,
        text: '',
        photo: (picked as File).name ?? 'photo.jpg',
      });
      const refused: Live = { kind: 'reply', reply: SIGN_IN_FAILURE };
      const answered = {
        id: turnId(),
        at: Date.now(),
        role: 'assistant' as const,
        ...summarise(refused, t, locale),
      };
      live.current.set(answered.id, refused);
      push(answered);
      return;
    }

    if (!credits.spend('scan')) {
      toast.error(t(credits.refusedReason('scan') ?? 'agent.credits.exhausted'));
      return;
    }

    /* A 6 MB camera photo becomes 400 kB here, for the same reason the chat does it:
       a farmer on 2G must not pay to upload detail no model needs. */
    const photo = await compressImage(picked, { mimeType: 'image/jpeg', maxEdge: 1280 });
    const url = URL.createObjectURL(photo.blob);
    objectUrls.current.push(url);

    const sent = {
      id: turnId(),
      at: Date.now(),
      role: 'farmer' as const,
      text: '',
      photo: (picked as File).name ?? 'photo.jpg',
    };
    push(sent);
    setThinking(true);

    let reply: AgentReply;
    try {
      /*
       * A data URL, not this bubble's object URL. `blob:` means nothing outside
       * this WebView, and the gateway only attaches the image for `data:image/…`
       * — so sending the object URL asked the vision model to describe a photo it
       * never received, and the answer was written from the prompt alone.
       */
      reply = await diagnosePhoto(await toImageRef(photo.blob), deps());
    } catch {
      toast.error(t('scan.error.photo'));
      setThinking(false);
      return;
    }

    const outcome: Live = { kind: 'reply', reply };
    const answered = { id: turnId(), at: Date.now(), role: 'assistant' as const, ...summarise(outcome, t, locale) };
    live.current.set(answered.id, outcome);
    push(answered);
    setThinking(false);
  };

  /**
   * The microphone: record, transcribe, then fill the box.
   *
   * Not the platform's recogniser. That was tried, and on this very build it was
   * the reported bug: the control said "Listening…" and nothing was ever heard,
   * because the constructor exists in the packaged Chromium without a speech
   * service behind it. Recording works everywhere the app ships, and the words are
   * made by our own Urdu endpoint.
   *
   * The box is filled rather than sent, so the farmer can see what was heard and
   * correct it before spending a credit — a misheard word must not become a
   * question they did not ask.
   */
  const toggleRecording = () => {
    if (listening) {
      recording.current?.stop();
      return;
    }

    /*
     * The button answers the finger before the microphone does.
     *
     * `getUserMedia` on a phone is a permission check and a device start — measured
     * at a few hundred milliseconds, and worse the first time. The button used to
     * wait for that before it showed anything, so a press looked ignored and the
     * farmer pressed again. Now "listening" is the press itself, and the recording
     * ends it if the microphone never opened.
     */
    setTranscribing(false);
    setListening(true);

    const started = startRecording({
      onText: (said) => setInput((current) => (current.length > 0 ? `${current} ${said}` : said)),
      onFailure: (reason) =>
        toast.error(
          t(
            reason === 'denied'
              ? 'voice.micDenied'
              : reason === 'empty'
                ? 'voice.micEmpty'
                : 'voice.micFailed',
          ),
        ),
      /* The words take a round trip. Saying so is what stops the farmer thinking
         the app lost the sentence and recording it a second time. */
      onTranscribing: () => {
        setListening(false);
        setTranscribing(true);
      },
      onEnd: () => {
        setListening(false);
        setTranscribing(false);
      },
    });

    recording.current = started;
    if (started === null) setListening(false);
  };

  const startOver = () => {
    live.current.clear();
    document.setData(createState());
    speech.stop();
    setInput('');
  };

  const remainingLabel = t('agent.credits.count', {
    left: formatNumber(credits.remaining, locale),
    total: formatNumber(credits.allowance, locale),
  });

  const speak = (turn: { id: string; text: string; detail?: string }) => {
    const speakingThis = speech.speaking === turn.id;
    if (speakingThis) {
      speech.stop();
      return;
    }
    /*
     * Read the Urdu half, not both halves.
     *
     * The answer is bilingual, but the voice is Urdu. Handing the English
     * section to an Urdu voice does not say it in English — it pronounces
     * English words as Urdu sounds, which is the one thing worse than silence.
     * The numbers and source line are added only for a monolingual answer.
     */
    speech.speak({
      id: turn.id,
      text: spokenAnswer(turn),
      /* The answer is always read in Urdu, whatever language the chrome uses. */
      lang: LOCALE_REGISTRY.ur.tag,
    });
  };

  return (
    <div className="flex h-full flex-col">
      {/* ── header: fixed to the top of the screen, never scrolled away ─────── */}
      <header className="flex items-center gap-2 border-b border-border bg-background px-3 py-2.5">
        <button
          type="button"
          onClick={onBack}
          aria-label={t('common.back')}
          className="-ms-1 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 text-foreground backdrop-blur"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-inverted">
          <Sparkles className="size-4 text-brand" aria-hidden />
        </span>
        <h1 className="min-w-0 flex-1 truncate text-subheading">{t('agent.title')}</h1>

        {/*
          The allowance, where a chat app puts its balance, and a panel that says
          how it is spent. The old line under the title stated a number without
          ever explaining the rule behind it, which made "97 of 100" look like a
          score; opening it is where the farmer learns that a question costs one,
          a photo costs five, and the hundred comes back at midnight.
        */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setCreditsOpen((open) => !open)}
            aria-expanded={creditsOpen}
            aria-controls="assistant-credits"
            aria-label={t('agent.credits.title')}
            className="inline-flex h-9 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-caption font-medium tabular-nums text-foreground"
          >
            <span>{formatNumber(credits.remaining, locale)}</span>
            <span aria-hidden className="text-muted-foreground">
              /
            </span>
            <span className="text-muted-foreground">
              {formatNumber(credits.allowance, locale)}
            </span>
            <ChevronDown
              className={`size-3.5 text-muted-foreground motion-safe:transition-transform ${
                creditsOpen ? 'rotate-180' : ''
              }`}
              aria-hidden
            />
          </button>

          {creditsOpen ? (
            <>
              {/* Tap-anywhere-else closes it, and it sits under the panel rather
                  than over the thread, so the thread keeps its scroll position. */}
              <button
                type="button"
                aria-hidden
                tabIndex={-1}
                onClick={() => setCreditsOpen(false)}
                className="fixed inset-0 z-40 cursor-default"
              />
              <div
                id="assistant-credits"
                role="dialog"
                aria-label={t('agent.credits.title')}
                className="absolute end-0 top-11 z-50 w-64 animate-fade rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
              >
                <p className="text-label font-medium">{t('agent.credits.title')}</p>
                <p className="mt-1 text-heading tabular-nums">{remainingLabel}</p>
                <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
                  {t('agent.credits.costs', {
                    chat: credits.costOf('chat'),
                    scan: credits.costOf('scan'),
                  })}
                </p>
                <p className="mt-1 text-caption leading-relaxed text-muted-foreground">
                  {t('agent.credits.resets', {
                    time: new Intl.DateTimeFormat(intlLocale(locale), {
                      hour: 'numeric',
                      minute: '2-digit',
                    }).format(new Date(credits.resetsAt)),
                  })}
                </p>
              </div>
            </>
          ) : null}
        </div>

        {turns.length > 0 ? (
          <button
            type="button"
            onClick={startOver}
            aria-label={t('assist.newChat')}
            className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground"
          >
            <RotateCcw className="size-4" aria-hidden />
          </button>
        ) : null}
      </header>

      {/* ── thread: the only part that scrolls ──────────────────────────────── */}
      <div
        ref={thread}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4"
        aria-live="polite"
      >
        {turns.length === 0 ? (
          <div className="animate-fade pt-6">
            <p className="mx-auto grid size-14 place-items-center rounded-full bg-brand-soft">
              <Sparkles className="size-6 text-brand" aria-hidden />
            </p>
            <h2 className="mt-4 text-center text-title">{t('assist.empty.title')}</h2>
            <p className="mx-auto mt-1.5 max-w-[32ch] text-center text-body-sm text-muted-foreground">
              {t('assist.empty.body')}
            </p>

            <section className="mt-5" aria-label={t('agent.suggestions')}>
              <SectionLabel>{t('agent.suggestions')}</SectionLabel>
              <ul className="mt-2 flex flex-wrap gap-2">
                {(
                  [
                    { key: 'agent.suggest.weather', prompt: t('agent.suggest.weatherPrompt') },
                    { key: 'agent.suggest.dealers', prompt: t('agent.suggest.dealersPrompt') },
                    { key: 'agent.suggest.rate', prompt: t('agent.suggest.ratePrompt') },
                    { key: 'agent.suggest.pest', prompt: t('agent.suggest.pestPrompt') },
                  ] as ReadonlyArray<{ key: MessageKey; prompt: string }>
                ).map(({ key, prompt }) => (
                  <li key={key}>
                    <button
                      type="button"
                      onClick={() => void ask(prompt)}
                      className="flex items-center gap-1.5 rounded-full bg-muted px-3.5 py-2 text-body-sm font-medium leading-none text-muted-foreground"
                    >
                      <Sparkles className="size-3.5" aria-hidden />
                      {t(key)}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        ) : null}

        {turns.map((turn) =>
          turn.role === 'farmer' ? (
            <div key={turn.id} className="flex animate-rise justify-end">
              <p className="max-w-[85%] rounded-lg rounded-ee-sm bg-brand px-3.5 py-2.5 text-body-sm leading-relaxed text-brand-foreground">
                {turn.photo ? (
                  <>
                    <Camera className="me-1.5 inline size-3.5" aria-hidden />
                    {t('agent.photoSent', { name: turn.photo })}
                  </>
                ) : (
                  <>
                    <span className="sr-only">{t('agent.you')}: </span>
                    {turn.text}
                  </>
                )}
              </p>
            </div>
          ) : (
            <AssistantTurnBubble
              key={turn.id}
              turn={turn}
              outcome={live.current.get(turn.id)}
              speaking={speech.speaking === turn.id}
              onSpeak={() => speak(turn)}
            />
          ),
        )}

        {/* The read-back, as a card with the two answers: the sentence above it is
            the same request in words, and this is where the farmer acts on it. */}
        {requestDraft && !requestDraft.awaiting ? (
          <div className="ms-11 rounded-lg border border-border bg-card p-3">
            <p className="text-caption font-medium text-muted-foreground">
              {t('agent.request.title')}
            </p>
            <p className="mt-1 text-body-sm leading-relaxed">
              {requestDraft.kind === 'credit'
                ? formatMoney(requestDraft.amount ?? 0, locale, t)
                : requestDraft.purpose}
            </p>
            {requestDraft.kind === 'credit' && requestDraft.note ? (
              <p className="mt-0.5 line-clamp-2 text-caption text-muted-foreground">
                {requestDraft.note}
              </p>
            ) : null}
            {requestDraft.kind === 'visit' && requestDraft.window ? (
              <p className="mt-0.5 text-caption text-muted-foreground">{requestDraft.window}</p>
            ) : null}
            <div className="mt-2.5 flex gap-2">
              <Button className="h-9 flex-1 rounded-full" onClick={() => void sendRequest(requestDraft)}>
                {t('agent.request.confirm')}
              </Button>
              <Button variant="outline" className="h-9 flex-1 rounded-full" onClick={cancelRequest}>
                {t('agent.request.cancel')}
              </Button>
            </div>
          </div>
        ) : null}

        {thinking ? (
          <div className="flex animate-fade gap-2">
            <AssistantFace />
            <div className="rounded-lg rounded-ss-sm bg-muted px-3.5 py-3">
              <p role="status" aria-live="polite" className="flex items-center gap-1.5">
                {[0, 1, 2].map((dot) => (
                  <span
                    key={dot}
                    className="size-1.5 animate-typing rounded-full bg-muted-foreground"
                    style={{ animationDelay: `${dot * 140}ms` }}
                  />
                ))}
                <span className="sr-only">{t('agent.thinking')}</span>
                <span className="ms-0.5 text-caption text-muted-foreground" aria-hidden>
                  {t('agent.thinking')}
                </span>
              </p>
            </div>
          </div>
        ) : null}
      </div>

      {/* ── composer: fixed above the tab bar, never scrolled away ──────────── */}
      <form
        className="border-t border-border bg-background px-3 pb-2.5 pt-2.5"
        aria-busy={thinking}
        onSubmit={(event) => {
          event.preventDefault();
          void ask(input);
        }}
      >
        <div className="flex items-end gap-1 rounded-lg border border-border bg-card px-1.5 py-1.5">
          <button
            type="button"
            onClick={() => filePicker.current?.click()}
            aria-label={t('agent.attach')}
            className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground"
          >
            <Camera className="size-5" aria-hidden />
          </button>
          <input
            ref={filePicker}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(event) => {
              void sendPhoto(event.target.files?.[0]);
              // Cleared so the same photo can be sent again after a retake.
              event.target.value = '';
            }}
          />

          <label className="sr-only" htmlFor="assistant-composer">
            {t('agent.placeholder')}
          </label>
          <textarea
            id="assistant-composer"
            rows={1}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void ask(input);
              }
            }}
            placeholder={
              transcribing
                ? t('assist.transcribing')
                : listening
                  ? t('assist.listening')
                  : t('agent.placeholder')
            }
            className="max-h-28 min-h-9 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-body placeholder:text-muted-foreground focus-visible:outline-none"
          />

          {micAvailable ? (
            <button
              type="button"
              onClick={toggleRecording}
              aria-label={t('assist.mic')}
              aria-pressed={listening}
              className={`grid size-9 shrink-0 place-items-center rounded-full ${
                listening ? 'animate-mic-pulse bg-brand-soft text-brand' : 'text-muted-foreground'
              }`}
            >
              <Mic className="size-5" aria-hidden />
            </button>
          ) : null}

          <Button
            type="submit"
            size="icon"
            className="size-9 shrink-0 rounded-full"
            aria-label={t('agent.send')}
            disabled={thinking || input.trim().length === 0}
          >
            <Send className="size-4 rtl:rotate-180" aria-hidden />
          </Button>
        </div>
      </form>

      {crop ? (
        <ImageCropDialog
          file={crop}
          aspect={4 / 3}
          onCancel={() => setCrop(null)}
          onConfirm={(blob) => {
            setCrop(null);
            void diagnose(blob);
          }}
          onSkip={() => {
            const file = crop;
            setCrop(null);
            void diagnose(file);
          }}
        />
      ) : null}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════════
   The stored half of an answer
   ═══════════════════════════════════════════════════════════════════════════ */

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

/**
 * What a turn keeps once the screen is gone.
 *
 * The lead sentence, one supporting line, and a label for the shape of the
 * answer. Everything a reload needs to show the conversation honestly, and
 * nothing that would let a week-old reading pretend to be a new one.
 */
function summarise(
  outcome: Live,
  t: Translate,
  locale: Locale,
): { text: string; detail?: string; kind: 'answer' | 'weather' | 'dealers' | 'market' | 'scan' | 'failed' } {
  if (outcome.kind === 'local') {
    const { verdict } = outcome;
    if (verdict.kind === 'refuse') {
      return { text: t('scan.offDomain.title'), detail: t('scan.assistant.fallback'), kind: 'failed' };
    }
    if (verdict.kind === 'escalate') {
      return { text: t('scan.notCovered.title'), detail: t('scan.assistant.fallback'), kind: 'failed' };
    }
    const labels = (verdict.citations ?? []).map((citation) => citation.label).join(' · ');
    return {
      text: verdict.text ?? t('scan.answer.local'),
      detail: [t('scan.assistant.fallback'), labels].filter(Boolean).join(' · '),
      kind: 'answer',
    };
  }

  const { reply } = outcome;

  if (reply.kind === 'failed') {
    return reply.signInRequired
      ? { text: t('agent.signIn.title'), detail: t('agent.signIn.body'), kind: 'failed' }
      : { text: t('agent.failed'), detail: reply.message, kind: 'failed' };
  }

  if (reply.kind === 'weather') {
    const reading = reply.reading;
    const text =
      reading.status === 'failing'
        ? t('agent.weather.unavailable')
        : t('agent.weather.lead', {
            condition: reading.data.conditionText ?? t('agent.value.unknown'),
          });
    const numbers = [
      reading.data.tempC === null
        ? null
        : t('agent.value.temp', { value: formatNumber(reading.data.tempC, locale) }),
      reading.data.humidityPct === null
        ? null
        : t('agent.value.percent', { value: formatNumber(reading.data.humidityPct, locale) }),
      reading.data.windKph === null
        ? null
        : t('agent.value.wind', { value: formatNumber(reading.data.windKph, locale) }),
    ].filter(Boolean);

    return { text, detail: numbers.join(' · '), kind: 'weather' };
  }

  if (reply.kind === 'dealers') {
    const text = reply.failed
      ? t('agent.dealers.failed')
      : reply.dealers.length === 0
        ? t('agent.dealers.none', { km: formatNumber(reply.radiusKm, locale) })
        : t('agent.dealers.lead', {
            count: reply.dealers.length,
            km: formatNumber(reply.radiusKm, locale),
          });
    const names = reply.dealers
      .slice(0, 3)
      .map((dealer) => (dealerNameKey(dealer.id) ? t(dealerNameKey(dealer.id) as MessageKey) : dealer.name))
      .join(' · ');
    return { text, detail: [names, reply.source].filter(Boolean).join(' · '), kind: 'dealers' };
  }

  if (reply.kind === 'market') {
    return {
      text: reply.failed ? t('agent.market.failed') : t('agent.market.lead'),
      detail: reply.rates
        .slice(0, 3)
        .map((rate) => (rate.nameKey ? t(rate.nameKey) : rate.nameEn))
        .join(' · '),
      kind: 'market',
    };
  }

  if (reply.kind === 'scan') {
    return {
      text: reply.result.diagnosis ?? t('scan.notCovered.title'),
      detail: t('agent.confidence', { pct: reply.result.confidence }),
      kind: 'scan',
    };
  }

  const answer = reply.answer;
  if (answer.gate !== 'agriculture') {
    return {
      text: answer.refusalReasonKey ? t(answer.refusalReasonKey) : t('scan.notCovered.title'),
      kind: 'answer',
    };
  }

  return {
    text: answer.text ?? t('scan.answer.local'),
    detail: [t('agent.confidence', { pct: answer.confidence })]
      .concat(answer.citations.map((citation) => citation.label))
      .join(' · '),
    kind: 'answer',
  };
}

/* ══════════════════════════════════════════════════════════════════════════════
   One assistant turn
   ═══════════════════════════════════════════════════════════════════════════ */

function AssistantTurnBubble({
  turn,
  outcome,
  speaking,
  onSpeak,
}: {
  turn: { id: string; text: string; detail?: string };
  outcome: Live | undefined;
  speaking: boolean;
  onSpeak: () => void;
}) {
  const { t } = useLocale();

  return (
    <div className="flex animate-rise gap-2">
      <AssistantFace />
      <div className="min-w-0 max-w-[86%] rounded-lg rounded-ss-sm bg-muted px-3.5 py-3">
        {outcome ? (
          <LiveReply outcome={outcome} />
        ) : (
          /* Reloaded from storage: the sentence and its source, not a replay of
             numbers that were true an hour ago. */
          <>
            <p className="whitespace-pre-line text-body-sm leading-relaxed">{turn.text}</p>
            {turn.detail ? (
              <p className="mt-1.5 text-caption leading-relaxed text-muted-foreground">{turn.detail}</p>
            ) : null}
          </>
        )}

        {/* The answer and its source. No standing disclaimer under it: a farmer
            who asks a question wants the answer, and a sentence repeated under
            every reply is read once and skipped for ever afterwards. */}
        <div className="mt-2">
          <button
            type="button"
            onClick={onSpeak}
            aria-label={speaking ? t('assist.stop') : t('assist.listen')}
            className="inline-flex items-center gap-1.5 rounded-full bg-background/60 px-2.5 py-1 text-caption font-medium text-brand"
          >
            {speaking ? (
              <Square className="size-3" aria-hidden />
            ) : (
              <Volume2 className="size-3.5" aria-hidden />
            )}
            {speaking ? t('assist.stop') : t('assist.listen')}
          </button>
        </div>
      </div>
    </div>
  );
}

function AssistantFace() {
  return (
    <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-surface-inverted">
      <Sparkles className="size-3.5 text-brand" aria-hidden />
    </span>
  );
}

/**
 * The live reply, rendered by the source that produced it.
 *
 * Every branch says where its numbers came from, because that is the promise the
 * assistant makes: it may explain, it may not invent.
 */
function LiveReply({ outcome }: { outcome: Live }) {
  const { t, locale } = useLocale();

  if (outcome.kind === 'local') {
    const verdict = outcome.verdict;
    if (verdict.kind === 'refuse') {
      return (
        <>
          <p className="text-body font-medium">{t('scan.offDomain.title')}</p>
          <p className="mt-1 text-body-sm leading-relaxed">{t('scan.offDomain.body')}</p>
          <p className="mt-2 text-caption text-muted-foreground">{t('scan.assistant.fallback')}</p>
        </>
      );
    }
    if (verdict.kind === 'escalate') {
      return (
        <>
          <p className="flex items-center gap-2 text-body font-medium text-amber-900 dark:text-amber-100">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            {t('scan.notCovered.title')}
          </p>
          <p className="mt-1 text-body-sm leading-relaxed text-amber-900/85 dark:text-amber-100/85">
            {t('scan.notCovered.body')}
          </p>
          <ExpertCta />
          <p className="mt-2 text-caption text-muted-foreground">{t('scan.assistant.fallback')}</p>
        </>
      );
    }
    return (
      <>
        <p className="text-body-sm leading-relaxed">{verdict.text ?? t('scan.answer.local')}</p>
        {verdict.citations ? (
          <AnswerSources citations={verdict.citations} locale={locale} t={t} />
        ) : null}
        <p className="mt-2 text-caption text-muted-foreground">{t('scan.assistant.fallback')}</p>
      </>
    );
  }

  const reply = outcome.reply;

  if (reply.kind === 'failed') {
    /*
     * "Sign in" and "the service is down" are different sentences on purpose.
     * The gateway needs a signed-in farmer, so a guest used to be shown
     * "AI request failed (401.)" — a status code where the app should have
     * asked them to sign in, and what everyone read as a broken assistant.
     */
    if (reply.signInRequired) {
      return (
        <>
          <p className="flex items-center gap-1.5 text-body-sm font-medium">
            <TriangleAlert className="size-3.5 shrink-0 text-amber-600" aria-hidden />
            {t('agent.signIn.title')}
          </p>
          <p className="mt-1 text-caption leading-relaxed text-muted-foreground">
            {t('agent.signIn.body')}
          </p>
          <SignInCta />
        </>
      );
    }
    return (
      <>
        <p className="flex items-center gap-1.5 text-body-sm text-amber-700 dark:text-amber-100">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
          {t('agent.failed')}
        </p>
        <p className="mt-1 text-caption text-muted-foreground">{reply.message}</p>
      </>
    );
  }

  if (reply.kind === 'weather') {
    const reading = reply.reading;
    const numbers: ReadonlyArray<{ key: MessageKey; value: string }> = [
      {
        key: 'agent.stat.temp',
        value:
          reading.data.tempC === null
            ? t('agent.value.unknown')
            : t('agent.value.temp', { value: formatNumber(reading.data.tempC, locale) }),
      },
      {
        key: 'agent.stat.humidity',
        value:
          reading.data.humidityPct === null
            ? t('agent.value.unknown')
            : t('agent.value.percent', { value: formatNumber(reading.data.humidityPct, locale) }),
      },
      {
        key: 'agent.stat.wind',
        value:
          reading.data.windKph === null
            ? t('agent.value.unknown')
            : t('agent.value.wind', { value: formatNumber(reading.data.windKph, locale) }),
      },
      {
        key: 'agent.stat.feels',
        value:
          reading.data.feelsLikeC === null
            ? t('agent.value.unknown')
            : t('agent.value.temp', { value: formatNumber(reading.data.feelsLikeC, locale) }),
      },
    ];

    return (
      <>
        <p className="text-body-sm">
          {reading.status === 'failing'
            ? t('agent.weather.unavailable')
            : t('agent.weather.lead', {
                condition: reading.data.conditionText ?? t('agent.value.unknown'),
              })}
        </p>
        {reading.status === 'failing' ? null : (
          <dl className="mt-2.5 grid grid-cols-2 gap-2">
            {numbers.map(({ key, value }) => (
              <div key={key} className="rounded-md bg-background/60 px-2.5 py-2">
                <dt className="text-caption text-muted-foreground">{t(key)}</dt>
                <dd className="text-body-sm font-medium tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </>
    );
  }

  if (reply.kind === 'dealers') {
    return (
      <>
        <p className="text-body-sm">
          {reply.failed
            ? t('agent.dealers.failed')
            : reply.dealers.length === 0
              ? t('agent.dealers.none', { km: formatNumber(reply.radiusKm, locale) })
              : t('agent.dealers.lead', {
                  count: reply.dealers.length,
                  km: formatNumber(reply.radiusKm, locale),
                })}
        </p>
        {reply.dealers.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {reply.dealers.slice(0, 5).map((dealer) => {
              const key = dealerNameKey(dealer.id);
              return (
                <li key={dealer.id} className="rounded-md bg-background/60 px-2.5 py-2">
                  <p className="text-body-sm font-medium">{key ? t(key) : dealer.name}</p>
                  <p className="text-caption text-muted-foreground">
                    {[
                      t('common.km', { km: formatNumber(dealer.distanceKm, locale) }),
                      dealer.verifiedAt !== null
                        ? t('dealers.verified')
                        : t('dealer.profile.unverified'),
                      dealer.openNow === true
                        ? t('agent.dealers.open')
                        : dealer.openNow === false
                          ? t('agent.dealers.closed')
                          : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </li>
              );
            })}
          </ul>
        ) : null}
      </>
    );
  }

  if (reply.kind === 'market') {
    const now = Date.now();
    return (
      <>
        <p className="text-body-sm">{reply.failed ? t('agent.market.failed') : t('agent.market.lead')}</p>
        <ul className="mt-2 space-y-1.5">
          {reply.rates.map((rate) => {
            const range = rateRange([rate]);
            const current = isRateQuotable(rate, now);
            return (
              <li
                key={`${rate.commodity}-${rate.marketName}`}
                className="rounded-md bg-background/60 px-2.5 py-2"
              >
                <p className="text-body-sm font-medium">
                  {rate.nameKey ? t(rate.nameKey) : rate.nameEn}
                </p>
                <p className="text-caption text-muted-foreground">
                  {range
                    ? t('agent.market.range', {
                        min: formatMoney(range.min, locale, t),
                        max: formatMoney(range.max, locale, t),
                        market: rate.marketName,
                      })
                    : t('agent.market.unreported', { market: rate.marketName })}
                </p>
                {current ? null : (
                  <p className="text-caption text-amber-700 dark:text-amber-100">
                    {t('agent.market.stale')}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  if (reply.kind === 'scan') {
    const result = reply.result;
    return (
      <>
        <p className="text-body-sm font-medium">{t('agent.scan.title')}</p>
        <p className="mt-1 text-body-sm">{result.diagnosis ?? t('scan.notCovered.title')}</p>
        <p className="mt-1 text-caption text-muted-foreground">
          {t('agent.confidence', { pct: result.confidence })}
        </p>
        {result.uncertaintyKey ? (
          <p className="mt-1.5 rounded-md bg-amber-50 px-2.5 py-2 text-caption text-amber-800 dark:bg-amber-500/20 dark:text-amber-100">
            {t(result.uncertaintyKey)}
          </p>
        ) : null}
        {result.escalate ? (
          <p className="mt-1.5 text-caption text-muted-foreground">{t('agent.escalate')}</p>
        ) : null}
      </>
    );
  }

  const answer: AiAnswer = reply.answer;

  /*
   * A refusal and a hand-off are different answers, and what separates them is
   * what the farmer can do next: one says this is not a farming question, the
   * other says nobody has published an answer yet and offers a person. They used
   * to be three branches inside the scan screen; the conversation is where an
   * uncovered question lands now, so the expert hand-off moved here with it.
   */
  if (answer.gate === 'off_domain') {
    return (
      <>
        <p className="text-body font-medium">{t('scan.offDomain.title')}</p>
        <p className="mt-1 text-body-sm leading-relaxed">{t('scan.offDomain.body')}</p>
      </>
    );
  }

  if (answer.gate === 'not_covered' || answer.escalate) {
    return (
      <>
        <p className="flex items-center gap-2 text-body font-medium text-amber-900 dark:text-amber-100">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          {t('scan.notCovered.title')}
        </p>
        <p className="mt-1 text-body-sm leading-relaxed text-amber-900/85 dark:text-amber-100/85">
          {t('scan.notCovered.body')}
        </p>
        <ExpertCta />
      </>
    );
  }

  return (
    <>
      {answer.generation === 'retrieval' ? (
        <p className="mb-1.5 text-caption font-medium text-brand">{t('scan.answer.retrieval')}</p>
      ) : null}
      <p className="whitespace-pre-line text-body-sm leading-relaxed">{answer.text}</p>
      {answer.caveats.map((caveat) => (
        <p key={caveat} className="mt-1.5 text-caption text-muted-foreground">
          {caveat}
        </p>
      ))}
      <AnswerSources citations={answer.citations} locale={locale} t={t} />
      {answer.escalate ? (
        <p className="mt-2 text-caption text-muted-foreground">{t('agent.escalate')}</p>
      ) : null}
    </>
  );
}

/**
 * The assistant needs an account, and says so with the way to get one.
 *
 * The gateway answers only a signed-in farmer, because the daily allowance is
 * per farmer. A guest tapping this raises the same identity sheet as every other
 * gated action rather than being left with a status code.
 */
function SignInCta() {
  const { t } = useLocale();
  const { prompt } = useSession();

  return (
    <button
      type="button"
      onClick={() => prompt('session.why.assistant')}
      className="mt-2.5 rounded-md bg-brand/10 px-3 py-2 text-label font-medium text-brand"
    >
      {t('agent.signIn.action')}
    </button>
  );
}

/**
 * Asking a person, when the app has no answer.
 *
 * Accountable, so it is gated like every other accountable action: the sheet is
 * raised first, and the request is made only for a farmer who has an identity.
 */
function ExpertCta() {
  const { t } = useLocale();
  const { requestIdentity } = useSession();
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <p className="mt-2 text-label font-medium text-amber-900 dark:text-amber-100">
        {t('scan.escalate.sent')}
      </p>
    );
  }

  return (
    <button
      type="button"
      onClick={() => requestIdentity(() => setSent(true), 'session.why.expert')}
      className="mt-2.5 rounded-md bg-amber-900/10 px-3 py-2 text-label font-medium text-amber-900 dark:bg-amber-100/15 dark:text-amber-100"
    >
      {t('scan.escalate.cta')}
    </button>
  );
}

