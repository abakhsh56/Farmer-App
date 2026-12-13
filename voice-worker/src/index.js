/**
 * The Urdu voice endpoint, as a Worker.
 *
 * This is the same job as `api/tts.ts` — the sentence in, WAV out, with the key
 * held server-side — hosted where this project can actually reach it today, so
 * all three environments (dev, staging, production) speak without waiting for the
 * Vercel project to be created. When that project exists, `/api/tts` answers
 * first and this is the fallback; `src/services/cloudVoice.ts` tries in that order.
 *
 * `GEMINI_API_KEY` arrives as a Worker secret, not a variable and not a build-time
 * value: nothing here is inlined anywhere, and no device ever sees it.
 *
 * Deliberate limits, because the endpoint is public and the key is somebody's:
 *
 *   · POST only, Urdu only, and at most 900 characters per request — the client
 *     splits by sentence well below that.
 *   · Per-address throttle in the isolate. It forgets when the isolate recycles,
 *     which is the right trade for a free tier: it stops a loop, not a determined
 *     attacker, and the provider's own free-tier quota is the wall behind it.
 *   · The provider's error body is never forwarded, since it can echo the text.
 */

/**
 * The models this endpoint may speak with, best first.
 *
 * One model was the whole failure on 2026-12-13: `gemini-3.8-flash-tts` spent its
 * free-tier quota, every request answered `429`, and because there was nothing
 * behind it the speaker was silent on every phone. `api/tts.ts` already tries a
 * list; this is the same list, because Gemini's free-tier quotas are per model
 * and the next one is usually still fresh on the same key.
 */
const MODELS = ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];
const VOICE = 'Kore';
const LANGUAGE = 'ur-PK';

const SAMPLE_RATE = 24000;
const CHANNELS = 1;
const BITS = 16;

const MAX_CHARS = 900;

/**
 * A quarter-second between requests, and 300 a day per address, per isolate.
 *
 * It was one request a second and forty a day, which a normal reading broke in two
 * ways at once. The client splits a passage into sentences and sends them back to
 * back, so part two arrived inside the one-second gap and the reading stopped after
 * the first sentence. And forty requests is fewer than ten passages: the warm-up
 * that runs when a card opens spends the whole day before anyone presses anything,
 * and after that every press answers `429` — the pill that "does nothing".
 */
const MIN_GAP_MS = 250;
const DAILY_CAP = 300;

/** address → { last, count, day } */
const seen = new Map();

function throttled(address) {
  return throttledIn(seen, address, MIN_GAP_MS, DAILY_CAP);
}

/** The same rule, with its own book, for the heavier upload.
 *
 * Transcription carries up to a few hundred kB of audio per request and is the
 * more expensive of the two calls, so it gets its own counter rather than sharing
 * the speech one — pressing Listen should not spend the microphone's allowance. */
const heard = new Map();
const TRANSCRIBE_GAP_MS = 1500;
const TRANSCRIBE_DAILY_CAP = 80;

function throttledIn(store, address, minGap, dailyCap) {
  const today = new Date().toISOString().slice(0, 10);
  const entry = store.get(address);
  const now = Date.now();

  if (!entry || entry.day !== today) {
    store.set(address, { last: now, count: 1, day: today });
    return false;
  }
  if (entry.count >= dailyCap) return true;
  if (now - entry.last < minGap) return true;

  entry.last = now;
  entry.count += 1;
  return false;
}

/* ── speech in ────────────────────────────────────────────────────────────── */

/**
 * Models that accept audio input, best first.
 *
 * Same contract as `api/transcribe.ts`: the purpose-built transcriber first, then
 * the multimodal flash models. A 429 moves to the next model because the free-tier
 * quotas are per model; any other refusal is the provider saying no to the request
 * itself.
 */
const TRANSCRIBE_MODELS = ['gemini-3.5-transcribe', 'gemini-2.5-flash', 'gemini-3.8-flash'];

/** Base64 characters, not bytes — about 6 MB of audio, far more than one sentence. */
const MAX_AUDIO_CHARS = 8 * 1024 * 1024;

/**
 * What the model is told. The speaker is a farmer in Punjab, the words go into
 * Urdu script, and the reply is the transcript and nothing else — a model that
 * translates instead answers a question nobody asked.
 */
const TRANSCRIBE_INSTRUCTION = [
  'Transcribe this voice recording word for word.',
  'The speaker is a farmer in Punjab, Pakistan, speaking Urdu (possibly with Punjabi words).',
  'Write the transcript in Urdu script, exactly as spoken.',
  'Do not translate, do not summarise, do not add commentary, do not use quotation marks.',
  'If you hear no speech at all, reply with nothing.',
].join(' ');

function transcriptOf(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const text = parts.map((part) => part?.text ?? '').join(' ').trim();
  return text;
}

/**
 * Speech in, Urdu text out.
 *
 * The app's microphone needs one host that exists in the installed APK and on the
 * static site, where `/api/transcribe` — a Vercel function — is not there to
 * answer. This route is that host: the same key, held here, never on a device.
 */
async function handleTranscribe(request, env, origin) {
  if (!env.GEMINI_API_KEY) return json({ error: 'transcribe-not-configured' }, 503, origin);

  const address = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (throttledIn(heard, address, TRANSCRIBE_GAP_MS, TRANSCRIBE_DAILY_CAP)) {
    return json({ error: 'transcribe-busy' }, 429, origin);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'audio-required' }, 400, origin);
  }

  const data = typeof body?.audio === 'string' ? body.audio.trim() : '';
  if (data.length === 0 || data.length > MAX_AUDIO_CHARS) {
    return json({ error: 'audio-required', maxChars: MAX_AUDIO_CHARS }, 400, origin);
  }

  const mimeType =
    typeof body?.mimeType === 'string' && body.mimeType.includes('/')
      ? body.mimeType
      : 'audio/webm';

  const payload = JSON.stringify({
    contents: [{ parts: [{ inlineData: { mimeType, data } }, { text: TRANSCRIBE_INSTRUCTION }] }],
    generationConfig: { temperature: 0 },
  });

  let exhausted = 0;
  let lastStatus = null;

  for (const model of TRANSCRIBE_MODELS) {
    let upstream;
    try {
      upstream = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: payload,
        },
      );
    } catch {
      lastStatus = 'unreachable';
      continue;
    }

    if (upstream.status === 429) {
      exhausted += 1;
      continue;
    }
    if (!upstream.ok) {
      lastStatus = upstream.status;
      continue;
    }

    const words = transcriptOf(await upstream.json().catch(() => null));
    if (words === null) {
      lastStatus = 'no-words';
      continue;
    }

    /* An empty transcript is a real answer — silence, or a field recording — and
       the app says "nothing was heard" rather than inventing a sentence. */
    return json({ text: words }, 200, origin);
  }

  if (exhausted > 0 && exhausted === TRANSCRIBE_MODELS.length) {
    return json({ error: 'transcribe-busy' }, 429, origin);
  }
  return json({ error: 'transcribe-upstream-failed', reason: lastStatus }, 502, origin);
}

/**
 * The keyless Urdu voice — the one that speaks when Gemini's allowance is zero.
 *
 * Measured 2026-12-13: this project's Gemini key answers every TTS model with
 * `429 … limit: 0` — the free tier does not include speech at all, while the text
 * models on the same key still answer `200`. So the speaker cannot be fixed by
 * picking another model or by waiting for a daily reset: the allowance is zero
 * until billing is enabled on that key.
 *
 * A press that cannot be answered still must speak, so this last voice needs no
 * key and no quota. The request is made here, server-side, and the app receives
 * `audio/mpeg` from its own host — the browser blocks this host when a page calls
 * it directly (`ERR_BLOCKED_BY_ORB`), and proxying it is what removes that.
 *
 * It is used strictly after Gemini, never mixed with it, so one press is heard in
 * one accent. MP3 frames concatenate cleanly, so a passage is one buffer.
 */
const KEYLESS_VOICE = 'https://translate.google.com/translate_tts';
const KEYLESS_LIMIT = 170;
const KEYLESS_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

/** The text in parts that reader will take, split on spaces and never mid-word. */
function keylessPieces(text) {
  const pieces = [];
  let current = '';

  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    if (word.length === 0) continue;
    if (current.length + word.length + 1 > KEYLESS_LIMIT) {
      if (current.length > 0) pieces.push(current);
      current = word;
    } else {
      current = current.length > 0 ? `${current} ${word}` : word;
    }
  }

  if (current.length > 0) pieces.push(current);
  return pieces;
}

/** Urdu audio for the whole passage as MP3 bytes, or null when this voice fails too. */
async function keylessAudio(text) {
  const parts = [];

  for (const piece of keylessPieces(text)) {
    let upstream;
    try {
      upstream = await fetch(
        `${KEYLESS_VOICE}?ie=UTF-8&client=tw-ob&tl=ur&q=${encodeURIComponent(piece)}`,
        { headers: { 'User-Agent': KEYLESS_AGENT, Accept: 'audio/mpeg' } },
      );
    } catch {
      return null;
    }

    if (!upstream.ok) return null;
    parts.push(new Uint8Array(await upstream.arrayBuffer()));
  }

  if (parts.length === 0) return null;

  const total = parts.reduce((size, part) => size + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function wav(pcm) {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const byteRate = (SAMPLE_RATE * CHANNELS * BITS) / 8;
  const blockAlign = (CHANNELS * BITS) / 8;

  header.set(new TextEncoder().encode('RIFF'), 0);
  view.setUint32(4, 36 + pcm.length, true);
  header.set(new TextEncoder().encode('WAVE'), 8);
  header.set(new TextEncoder().encode('fmt '), 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, CHANNELS, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BITS, true);
  header.set(new TextEncoder().encode('data'), 36);
  view.setUint32(40, pcm.length, true);

  const out = new Uint8Array(44 + pcm.length);
  out.set(header, 0);
  out.set(pcm, 44);
  return out;
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function json(payload, status, origin) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
    },
  });
}

/**
 * Any origin is allowed because the same build is served from a Vercel
 * deployment, a laptop's dev server and a Capacitor WebView (`https://localhost`).
 * The endpoint is public and unauthenticated by design; the throttle and the
 * length cap are what keep it from being a free text-to-speech service.
 */
function allow(origin) {
  return origin || '*';
}

export default {
  async fetch(request, env) {
    const origin = allow(request.headers.get('Origin'));

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        },
      });
    }

    if (request.method !== 'POST') {
      return json({ error: 'method-not-allowed' }, 405, origin);
    }

    /* One Worker, two directions: `/transcribe` is speech in, the root is speech
       out. The app posts to `/transcribe` for the microphone so both calls share
       one host, one key and one allow-list. */
    if (new URL(request.url).pathname.replace(/\/+$/, '').endsWith('/transcribe')) {
      return handleTranscribe(request, env, origin);
    }

    const address = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (throttled(address)) return json({ error: 'voice-busy' }, 429, origin);

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'text-required' }, 400, origin);
    }

    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > MAX_CHARS) {
      return json({ error: 'text-required', maxChars: MAX_CHARS }, 400, origin);
    }

    const language = typeof body?.language === 'string' ? body.language.toLowerCase() : LANGUAGE.toLowerCase();
    if (!language.startsWith('ur')) return json({ error: 'unsupported-language' }, 400, origin);

    /*
     * Each model in turn. A `429` means this model's quota is spent, not that the
     * voice is broken, so the next one is asked; any other refusal moves on too,
     * since one model's bad request is another model's good one often enough to
     * be worth the second call.
     */
    let inline = null;
    let exhausted = 0;
    let lastStatus = 0;

    for (const model of MODELS) {
      let upstream;
      try {
        upstream = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
            body: JSON.stringify({
              contents: [{ parts: [{ text }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  languageCode: LANGUAGE,
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } },
                },
              },
            }),
          },
        );
      } catch {
        lastStatus = 0;
        continue;
      }

      if (upstream.status === 429) {
        exhausted += 1;
        continue;
      }
      if (!upstream.ok) {
        lastStatus = upstream.status;
        continue;
      }

      const payload = await upstream.json().catch(() => null);
      inline = payload?.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData ?? null;
      /* Audio from this model is the answer; a model that answered without audio
         is a reason to ask the next one, not to give up. */
      if (inline?.data) break;
      lastStatus = 200;
    }

    if (!inline?.data) {
      /*
       * No metered model answered — spent, unconfigured, or refused. Before
       * saying so, the keyless voice reads it: a farmer pressing Listen cares
       * that it speaks, not which model made the sound.
       */
      const spare = await keylessAudio(text);
      if (!spare) {
        if (exhausted === MODELS.length) return json({ error: 'voice-busy' }, 429, origin);
        return json({ error: 'voice-upstream-failed', reason: 'no-audio', status: lastStatus }, 502, origin);
      }
      return new Response(spare, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(spare.length),
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': origin,
          Vary: 'Origin',
        },
      });
    }

    const pcm = base64ToBytes(inline.data);
    const audio = String(inline.mimeType ?? '').includes('wav') ? pcm : wav(pcm);

    return new Response(audio, {
      status: 200,
      headers: {
        'Content-Type': 'audio/wav',
        'Content-Length': String(audio.length),
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': origin,
        Vary: 'Origin',
      },
    });
  },
};
