/**
 * The device's own voice.
 *
 * The weather card and the scan verdict each carry a `Listen` pill, and spoken
 * advice is the whole point of them: the sentence under that pill — when to
 * spray, what is wrong with the plant — is the one a farmer acts on in a field,
 * and often without reading it comfortably. This module is the piece the app was
 * missing, and it is deliberately thin: it wraps the platform's speech synthesis
 * and nothing else, so reading a sentence that is already on screen costs no
 * provider, no key and no network.
 *
 * Three decisions are the module rather than plumbing:
 *
 * · **One voice, matched to the language, and never a different language.** A
 *   voice is chosen for the farmer's own tag — `ur-PK` first, any `ur` voice
 *   after that. Where the device has no voice for the language the app's own
 *   Urdu voice reads it, and there is no third step: the platform's default made
 *   the pill always answer, and on a device with no Urdu it answered in English.
 *   Urdu is read by an Urdu voice or not at all.
 *
 * · **The text arrives whole; the platform gets it in parts.** Engines drop long
 *   utterances mid-sentence, so the words are split at sentence ends and queued.
 *   Splitting on punctuation rather than on a character count is what keeps
 *   "Finish before noon." from being heard as two half-sentences.
 *
 * · **The voice is not the app's to leave running.** Every part queues into one
 *   engine, so a second press replaces the first instead of talking over it, and
 *   `stopSpeaking` exists for the screen to call when it goes away.
 *
 * · **When the device has no voice for the language, the app fetches it.** This
 *   is the case that matters most, because it is the common one: Windows ships no
 *   Urdu speech pack at all (its own capability list offers no Indic or Pakistani
 *   language), iOS ships none, and Android only sometimes. Measured on this
 *   machine, a device with three en-US voices reads an Urdu sentence with an
 *   English voice — the farmer hears English, which is the exact failure this
 *   file exists to prevent. So the Urdu audio is requested and played through an
 *   `<audio>` element instead, which needs no key and is not blocked the way a
 *   cross-origin `fetch` would be.
 *
 *   A keyless web endpoint was tried for this and does not work from a page, and
 *   the file records it so the next person does not spend the same hour on it:
 *   that endpoint answers a bare request with `audio/mpeg`, but with a browser's
 *   own headers it answers **404 `text/html`**, which Chrome then refuses as
 *   `ERR_BLOCKED_BY_ORB` — verified in this app's own network log.
 *
 *   The offline answer — an Urdu model running on the device — was investigated
 *   and is real but not finished, and this records exactly where it stops: Piper
 *   does publish an Urdu voice (`rhasspy/piper-voices` → `ur/ur_PK` →
 *   `ur_PK-aegis_female-medium`, 63 MB), and a browser runtime for it exists. The
 *   ready-made package is `@mintplex-labs/piper-tts-web`, but it can only fetch
 *   voices from a fixed mirror, and **that mirror contains no Urdu at all**
 *   (`"ur does not exist on main"`), so pointing it at `ur_PK-…` asks for
 *   `…/main/undefined.json` and gets a 404 — measured in this app's own network
 *   log. Finishing it therefore means running `@diffusionstudio/piper-wasm`
 *   directly against a model we host ourselves, which is a day's work and a 63 MB
 *   asset, not a configuration change.
 *
 * The speech recogniser is *not* here: `ScanScreen` owns that, because it is a
 * control on a screen rather than a capability of the app.
 */

/** What one utterance may carry before engines start dropping its tail. */
const CHUNK_CHARS = 180;



/**
 * A shade under normal speed.
 *
 * Advice is the one thing on these screens a farmer may write down or repeat to
 * someone, and the platforms' default rate is tuned for a screen reader used by
 * someone following along with their eyes.
 */
const RATE = 0.95;

/**
 * Full volume.
 *
 * The speaker pill exists to be heard in a field, often beside a tractor. At 0.8
 * the device voice was comfortable at a desk but needed a second press and a walk
 * to a quieter spot outdoors; the farmer asked for it loud, so it is loud. The
 * device volume buttons remain the control for a quieter place.
 */
const VOICE_VOLUME = 1;

/**
 * The speech engine, read through a check rather than assumed.
 *
 * `jsdom` has neither, and neither do locked-down browsers, so the capability is
 * probed once here and every caller above can stay free of `try`/`catch`.
 */
function engine(): { synth: SpeechSynthesis; Utterance: typeof SpeechSynthesisUtterance } | null {
  if (typeof window === 'undefined') return null;
  if (typeof window.speechSynthesis === 'undefined') return null;
  if (typeof window.SpeechSynthesisUtterance === 'undefined') return null;
  return { synth: window.speechSynthesis, Utterance: window.SpeechSynthesisUtterance };
}

/** False when this device cannot speak at all, whatever the language. */
export function speechSupported(): boolean {
  return engine() !== null;
}

/** The language part of a BCP 47 tag: `ur-PK` → `ur`. */
export function baseLanguage(tag: string): string {
  return tag.split('-')[0]?.toLowerCase() ?? '';
}

/**
 * The voice that should read this language, or `undefined` when the device has
 * none. An exact tag wins over the same language in another region — `ur-PK`
 * over `ur-IN` — because the two differ in the words the voice gets right.
 */
export function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  tag: string,
): SpeechSynthesisVoice | undefined {
  const wanted = tag.toLowerCase();
  const base = baseLanguage(tag);
  return (
    voices.find((voice) => voice.lang.toLowerCase() === wanted) ??
    voices.find((voice) => baseLanguage(voice.lang) === base)
  );
}

/**
 * The text in parts the platform can finish.
 *
 * Sentences are packed up to the limit and never split across parts, except when
 * a single sentence is longer than the limit — where it is broken on a space,
 * because a voice that starts mid-word is the one artefact a listener cannot
 * account for.
 */
export function splitForSpeech(text: string, limit = CHUNK_CHARS): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?۔؟])\s+/)
    .filter((sentence) => sentence.length > 0);

  const parts: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (current.length === 0) current = sentence;
    else if (current.length + sentence.length + 1 <= limit) current = `${current} ${sentence}`;
    else {
      parts.push(current);
      current = sentence;
    }

    while (current.length > limit) {
      const space = current.lastIndexOf(' ', limit);
      const cut = space > 0 ? space : limit;
      parts.push(current.slice(0, cut));
      current = current.slice(cut).trim();
    }
  }

  if (current.length > 0) parts.push(current);
  return parts;
}

/*
 * There is no `spokenVoice` any more, and its absence is the fix.
 *
 * It used to return the platform's default when the device had no voice for the
 * language, so that a pressed speaker always answered. Measured on this machine,
 * that answered in English — three en-US voices reading Urdu script — which a
 * farmer cannot tell apart from wrong advice. A voice for another language is
 * not a substitute for a missing one; the app's own Urdu voice
 * (`services/cloudVoice.ts`) is, and when it cannot run the right answer is silence.
 */

export type SpeakOptions = {
  /** BCP 47 tag, e.g. `ur-PK`. */
  lang: string;
  /** Omitted when the device has not delivered a voice list; the engine decides. */
  voice?: SpeechSynthesisVoice;
  /** Fired when the first part actually begins — not when it was queued. */
  onStart?: () => void;
  /** Fired when the last part ends, or when the engine refuses a part. */
  onEnd?: () => void;
};

/* --------------------------------------------------------------------------
   The voice the app carries — Piper's Urdu model, run on this device.
   -------------------------------------------------------------------------- */

let voicePlayer: HTMLAudioElement | null = null;
/** Bumped by every stop, so a model still waking up cannot start talking later. */
let voiceToken = 0;
/** Object URLs handed to the element and not yet freed — one per part unplayed. */
let voiceUrls: string[] = [];

/**
 * A quarter-second of silence, played inside the press.
 *
 * The app's Urdu voice is fetched before it can be heard, and a WebView refuses
 * `play()` once the press that authorised it has finished — the button looked
 * pressed and the farmer heard nothing. Playing a silent clip synchronously in
 * the handler unlocks this one element for the rest of the press, so the real
 * audio that arrives a moment later is allowed to start.
 */
let silentClipUrl: string | null = null;

/** A short, genuinely silent WAV, made once on this device. */
function silentClip(): string {
  if (silentClipUrl) return silentClipUrl;
  const rate = 8000;
  const samples = 400;
  const buffer = new ArrayBuffer(44 + samples);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  /* 8-bit PCM is unsigned: half-scale is silence, zero would be a click. */
  for (let index = 0; index < samples; index += 1) view.setUint8(44 + index, 128);
  silentClipUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  return silentClipUrl;
}

/** Unlocks the shared audio element while a finger is still on the control. */
export function primeSpeechPlayback(): void {
  if (typeof window === 'undefined' || typeof window.Audio === 'undefined') return;
  const element = (voicePlayer ??= new window.Audio());
  element.muted = true;
  element.src = silentClip();
  void element.play().then(
    () => {
      element.muted = false;
    },
    () => {
      /* The press reports its own failure; this unlock is best effort. */
      element.muted = false;
    },
  );
}

function freeVoiceUrl(url: string): void {
  voiceUrls = voiceUrls.filter((pending) => pending !== url);
  /* Only an object URL is ours to revoke; a keyless part is a remote URL. */
  if (url.startsWith('blob:')) URL.revokeObjectURL(url);
}

/**
 * The keyless Urdu voice, used only when the app's own voice cannot be made.
 *
 * The app's voice is a cloud model, and a cloud model has a daily quota. On
 * 2026-11-29 every TTS model answered `429` on the same key, so a pressed
 * speaker did nothing at all and said "the voice could not be played" — the
 * feature's whole purpose failing for a billing reason the farmer cannot act on.
 *
 * So there is one more voice, and it is the one that needs no key and no quota:
 * the same Urdu reader the search engine uses. It is deliberately last and it is
 * never mixed with the app's voice — a press is answered by exactly one voice, so
 * the farmer hears one accent instead of two. Each part is short because that
 * endpoint reads a short phrase at a time; the parts are the same sentence splits
 * the app voice already uses, so the joins still land on punctuation.
 */
const KEYLESS_VOICE = 'https://translate.google.com/translate_tts';

/** One URL per part, in reading order. Urdu is asked for explicitly. */
export function keylessVoiceUrls(text: string): string[] {
  return splitForSpeech(text, 170)
    .filter((part) => part.trim().length > 0)
    .map(
      (part) =>
        `${KEYLESS_VOICE}?ie=UTF-8&client=tw-ob&tl=ur&q=${encodeURIComponent(part.trim())}`,
    );
}

/** Drops everything waiting to be played. Called by a stop, and by a new press. */
function freeVoiceUrls(): void {
  for (const url of voiceUrls) URL.revokeObjectURL(url);
  voiceUrls = [];
}

/**
 * Reads the text with the app's own Urdu voice, part by part.
 *
 * Resolves true once the first part is playing, false when nothing was made at
 * all. The caller does *not* hand Urdu to another voice when that happens — it
 * says nothing and lets the next press bring the model up — so a `false` here
 * means `cloudVoice.ts` has already logged the real cause.
 *
 * **Why one part at a time.** The model runs on this thread, and it used to make
 * the whole passage before handing over a single WAV: 13 seconds of audio for the
 * weather advice, and the farmer heard none of it until the last sentence was
 * built. Now the first sentence plays while the rest is being made, which is what
 * makes a press feel answered — the wait is one sentence, not one passage. The
 * parts are handed over in reading order and played back to back, and each break
 * lands on a sentence end, so the joins are heard as pauses rather than seams.
 *
 * The voice is now made by a cloud model through this app's own endpoint, so the
 * first press pays a round trip rather than a 79 MB download. `cloudVoice.ts`
 * caches a part by its text and offers a warm-up for a finger already on the pill.
 */
export async function speakWithAppVoice(
  text: string,
  onEnd?: () => void,
  onFirstSound?: () => void,
): Promise<boolean> {
  if (typeof window === 'undefined' || typeof window.Audio === 'undefined') return false;

  const token = ++voiceToken;

  const { synthesiseUrduSpeech } = await import('./cloudVoice');
  const element = (voicePlayer ??= new window.Audio());
  element.volume = VOICE_VOLUME;

  /* One voice at a time: a newer press replaces the part still being heard. */
  element.onended = null;
  element.onerror = null;
  element.pause();
  freeVoiceUrls();

  const queue: string[] = [];
  let synthesisFinished = false;
  let busy = false;
  let handed = 0;
  let answered = false;
  let heard = false;
  let settle: (started: boolean) => void = () => undefined;
  const started = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const answer = (value: boolean) => {
    if (answered) return;
    answered = true;
    settle(value);
  };

  /** Hands the next part to the element, or finishes when there is none left. */
  const pump = () => {
    /* Stopped, or replaced by a newer press: the queue is not ours any more. */
    if (token !== voiceToken || busy) return;

    const url = queue.shift();
    if (!url) {
      if (synthesisFinished) onEnd?.();
      return;
    }

    busy = true;
    const done = () => {
      busy = false;
      freeVoiceUrl(url);
      pump();
    };
    element.onended = done;
    /* A part that will not play is skipped rather than left as a silence in the
       middle of the advice; the reading only stops if the last part fails. */
    element.onerror = done;
    element.src = url;
    void element.play().then(
      () => {
        /* The first part that actually plays is the moment the farmer hears
           something — the pump before this one may still be a sentence being
           made, and a spinner that clears early is a lie. */
        if (!heard && token === voiceToken) {
          heard = true;
          onFirstSound?.();
        }
        answer(true);
      },
      done,
    );
  };

  let spoken = false;
  try {
    spoken = await synthesiseUrduSpeech(text, (audio) => {
      /* The farmer stopped, or pressed again, while this part was being made. */
      if (token !== voiceToken) return;
      const url = URL.createObjectURL(audio);
      voiceUrls.push(url);
      queue.push(url);
      handed += 1;
      pump();
    });
  } catch {
    /*
     * The app's voice is out of quota, or unreachable. That is not the farmer's
     * problem to read about: the keyless Urdu voice below answers instead, and
     * only if that fails too does the press go unanswered (see `answer(false)`).
     */
    spoken = false;
  }

  synthesisFinished = true;
  if (token !== voiceToken) {
    /* A newer press owns the voice now, and it must not have its state cleared. */
    answer(true);
  } else if (!spoken && handed === 0) {
    const keyless = keylessVoiceUrls(text);
    if (keyless.length === 0) answer(false);
    else queue.push(...keyless);
  }
  pump();

  return started;
}

/**
 * Starts getting the app's Urdu voice ready without pressing anything: the first
 * sentence the farmer is about to hear is made in advance.
 *
 * `text` is the advice the pill would read, which is known before it is pressed.
 * Wired to the `Listen` pill's hover and focus — see `SpeechProvider.warm`.
 *
 * Only the first part is made here, not the whole passage, and that is a quota
 * decision: the free tier allows ten requests a day per model, and the card warms
 * itself every time it opens. The rest is made while the first sentence is being
 * heard, which is what the press pays for anyway.
 */
export function warmAppVoice(text: string): void {
  void import('./cloudVoice')
    .then((voice) => voice.warmUrduVoice(text))
    .catch(() => undefined);
}

/**
 * Reads the text aloud. Returns false when it could not be started at all, which
 * is the caller's cue that the control has nothing to do.
 */
export function speakText(text: string, { lang, voice, onStart, onEnd }: SpeakOptions): boolean {
  const target = engine();
  if (!target) return false;

  const parts = splitForSpeech(text);
  if (parts.length === 0) return false;

  /* One voice at a time: a second press replaces the first rather than layering
     two readings of the same advice. */
  target.synth.cancel();

  parts.forEach((part, index) => {
    const utterance = new target.Utterance(part);
    utterance.lang = lang;
    if (voice) utterance.voice = voice;
    utterance.rate = RATE;
    utterance.volume = VOICE_VOLUME;

    if (index === 0 && onStart) utterance.onstart = () => onStart();
    if (index === parts.length - 1) {
      utterance.onend = () => onEnd?.();
      /* `onerror` is the only signal a refused voice gives, and without it the
         pill would stay stuck in its speaking state for ever. */
      utterance.onerror = () => onEnd?.();
    }

    target.synth.speak(utterance);
  });

  return true;
}

/** Everything queued or in progress stops. Safe to call when nothing is speaking. */
export function stopSpeaking(): void {
  engine()?.synth.cancel();

  /* Bumping the token is what stops the queue: a part still being made is
     dropped, and the pump refuses to hand over the next one. A keyless part is a
     remote URL, so the element is paused rather than its source revoked. */
  voiceToken += 1;
  if (voicePlayer) {
    voicePlayer.onended = null;
    voicePlayer.onerror = null;
    voicePlayer.pause();
  }
  freeVoiceUrls();
}
