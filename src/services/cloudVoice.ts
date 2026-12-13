/**
 * The Urdu voice, spoken by a cloud model through this app's own endpoint.
 *
 * This replaces a 63 MB Piper model and an 18 MB phonemiser that were shipped
 * inside the app. That bundle read beautifully with no network, but it cost every
 * install 79 MB and every live update the same 79 MB again — a download a farmer
 * on a rural connection pays for to receive a changed sentence. The voice is the
 * one feature that never needed to be local once a cheap cloud voice existed.
 *
 * What did NOT change is the contract with the screens: `speakWithAppVoice` still
 * asks for this app's Urdu voice and plays it part by part, sentence by sentence,
 * so the first sentence is heard while the rest is being made. `speech.ts` owns
 * that behaviour; this file only answers "give me the audio for this text".
 *
 * Three rules:
 *
 *  · **The key is never here.** The request goes to `/api/tts`, which is a
 *    serverless function holding `GEMINI_API_KEY`. A `VITE_` variable would be
 *    inlined into the JavaScript and shipped in the APK, where anyone can read it.
 *    `VITE_VOICE_ENDPOINT` only moves the endpoint, never carries a credential.
 *
 *  · **Urdu is read by an Urdu voice or not at all.** The endpoint is asked for
 *    `ur-PK` explicitly; there is no falling back to an English voice, because a
 *    farmer cannot tell a wrong-language reading from wrong advice.
 *
 *  · **A part is cached by its text.** Advice is stable for minutes and often
 *    pressed twice; the same sentence is not paid for twice in a session.
 */

/**
 * Where the voice endpoint lives.
 *
 * Two hosts, tried in order, because the same build runs in three places: the
 * Vercel deployment serves `/api/tts` same-origin, and the Worker below is the
 * endpoint that exists for the APKs and for a dev server, which has no functions
 * at all. The first that answers is remembered for the rest of the session, so the
 * farmer pays the failed attempt once.
 *
 * Both hold the key server-side; neither receives it from here. `VITE_VOICE_ENDPOINT`
 * overrides the first one for a deployment that hosts the function elsewhere.
 */
import { Capacitor } from '@capacitor/core';

const PRIMARY = ((import.meta.env.VITE_VOICE_ENDPOINT as string | undefined) ?? '/api/tts').trim();
const FALLBACK = 'https://farmer-voice-urdu-tts-d1zqij.freebuff.site';

/** How long a part waits before it is asked for once more after a `429`. */
const RETRY_AFTER_BUSY_MS = 700;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The host that last answered, so a dead primary is not retried every sentence. */
let chosen: string | null = null;

/**
 * How much text one request carries.
 *
 * The first part is what the farmer hears first, so it is the one that matters:
 * a whole passage in one request would make the pill silent until the last
 * sentence was synthesised. The split is on sentence ends, so a join is heard as
 * a pause rather than as two half-sentences.
 */
/**
 * Bigger than it was, because the quota is smaller than anyone assumed.
 *
 * Measured 2026-12-13: the free tier allows **ten requests a day per model**, and
 * a sentence-sized part spends one of them. At 220 characters a single piece of
 * advice was four to eight requests, so one card emptied the day and the speaker
 * was silent until midnight. At 420 a typical passage is two, and the parts are
 * still small enough that the first one is heard while the second is made.
 */
const CHUNK_CHARS = 420;

/** One synthesised part per sentence, kept for the life of the page. */
const parts = new Map<string, Blob>();

/**
 * The audio also goes into the browser's own cache, keyed by the sentence.
 *
 * Ten requests a day is one reading if every opening of the card asks again, so a
 * sentence that has been made once must never be made twice — not after a reload,
 * and not after the app is closed. The map above is the fast path; this is the one
 * that survives a restart, and it is why the second press of the same advice is
 * sound rather than a wait.
 */
const PART_CACHE = 'farmer-voice-v1';

function cacheKey(text: string): string {
  /* A short stable key. The Urdu sentence itself would make a key of kilobytes,
     and the key is only ever read inside this cache. */
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return `/voice/${hash.toString(36)}-${text.length}`;
}

async function readCachedPart(text: string): Promise<Blob | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(PART_CACHE);
    const hit = await cache.match(cacheKey(text));
    return hit ? await hit.blob() : null;
  } catch {
    return null;
  }
}

async function writeCachedPart(text: string, audio: Blob): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(PART_CACHE);
    await cache.put(
      cacheKey(text),
      new Response(audio, { headers: { 'Content-Type': audio.type || 'audio/wav' } }),
    );
  } catch {
    /* A full or unavailable cache is not a reason to lose the sentence that was
       just made; the session map already holds it. */
  }
}

/**
 * Splits on sentence ends, then on length, and never mid-sentence unless a single
 * sentence is longer than one request may carry.
 */
function split(text: string): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[۔۔?!?])\s+/)
    .filter((sentence) => sentence.length > 0);

  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > CHUNK_CHARS) {
      if (current) chunks.push(current);
      current = '';
      for (let index = 0; index < sentence.length; index += CHUNK_CHARS) {
        chunks.push(sentence.slice(index, index + CHUNK_CHARS));
      }
      continue;
    }
    if (current.length + sentence.length + 1 > CHUNK_CHARS) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

function candidates(): string[] {
  if (chosen) return [chosen];
  /*
   * In the installed app the page is served from `https://localhost`, where
   * `/api/tts` is not a function and can never answer, so the Worker is asked
   * first. The old order spent a failed request on every first press, and its
   * failure is the reason a press felt slower than the network behind it.
   */
  const order = Capacitor.isNativePlatform() ? [FALLBACK, PRIMARY] : [PRIMARY, FALLBACK];
  return [...new Set(order.filter((url) => url.length > 0))];
}

async function fetchPart(text: string, signal?: AbortSignal): Promise<Blob> {
  const cached = parts.get(text);
  if (cached) return cached;

  const stored = await readCachedPart(text);
  if (stored) {
    parts.set(text, stored);
    return stored;
  }

  let lastError: Error | null = null;

  for (const endpoint of candidates()) {
    /*
     * Two attempts per host. The endpoint lets a reading's sentences through at a
     * quarter-second spacing, and a burst can still trip it; one retry after the
     * gap turns that into a short pause inside the reading instead of a sentence
     * that is never heard.
     */
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, language: 'ur-PK' }),
          signal,
        });
      } catch (failure) {
        if (signal?.aborted) throw failure;
        lastError = failure instanceof Error ? failure : new Error('The voice could not be reached.');
        break;
      }

      if (response.ok) {
        const audio = await response.blob();
        chosen = endpoint;
        parts.set(text, audio);
        void writeCachedPart(text, audio);
        return audio;
      }

      /* A refusal is a short machine code, not prose. After the retry, 429 stops
         the reading: the limit is the provider's, and the other host shares it. */
      if (response.status === 429) {
        if (attempt === 0) {
          await wait(RETRY_AFTER_BUSY_MS);
          continue;
        }
        throw new Error('The Urdu voice is busy. Try again in a moment.');
      }

      const detail = await response.text().catch(() => '');
      lastError = new Error(`The Urdu voice is not available (${response.status}). ${detail}`.trim());
      break;
    }
  }

  throw lastError ?? new Error('The Urdu voice is not available.');
}

/**
 * Synthesises `text` and hands each part over as it arrives.
 *
 * Returns true when at least one part was made. The caller plays them back to
 * back; a part that fails is skipped so one bad sentence does not cost the farmer
 * the rest of the advice.
 */
export async function synthesiseUrduSpeech(
  text: string,
  onPart: (audio: Blob) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const chunks = split(text);
  let handed = 0;

  for (const chunk of chunks) {
    if (signal?.aborted) break;
    try {
      onPart(await fetchPart(chunk, signal));
      handed += 1;
    } catch (failure) {
      /* The first part failing means no voice at all; later ones are skipped. */
      if (handed === 0) throw failure;
    }
  }

  return handed > 0;
}

/**
 * Gets the first part ready before the pill is pressed.
 *
 * Wired to hover and focus. A failure is silent: the press itself will report
 * whatever is wrong, and a warm-up must never produce a message the farmer did
 * not ask for.
 */
export function warmUrduVoice(text: string): void {
  const first = split(text)[0];
  if (!first) return;
  void fetchPart(first).catch(() => undefined);
}

/**
 * Makes the whole reading before anyone presses play.
 *
 * The app can now start this when a screen opens and when an answer arrives, so a
 * press is a playback rather than a request. The parts are kept in the session
 * cache, so the playback path finds every sentence already made. Failures stay
 * silent: the press itself reports what went wrong.
 */
export function prewarmUrduVoice(text: string): void {
  if (!text) return;
  void synthesiseUrduSpeech(text, () => undefined).catch(() => undefined);
}

/** Forgets the cached parts, on the device as well. Used by tests. */
export function clearVoiceCache(): void {
  parts.clear();
  if (typeof caches !== 'undefined') void caches.delete(PART_CACHE).catch(() => undefined);
}
