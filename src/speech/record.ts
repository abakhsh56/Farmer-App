/**
 * The microphone, recorded and transcribed.
 *
 * This replaces the browser's speech recogniser as the way a farmer talks to the
 * app, and the reason is measured rather than theoretical: in this app's own
 * preview, `webkitSpeechRecognition` exists in the packaged Chromium, `start()`
 * succeeds, the control shows "Listening…" — and no transcript ever arrives,
 * because that constructor on desktop has no speech service behind it. A mic that
 * looks alive and never answers is the worst of the three possible states.
 *
 * Recording has none of that: `getUserMedia` + `MediaRecorder` are in every
 * Chromium and every WebView the app ships in, and the words are produced by our
 * own endpoint (`/api/transcribe`), which asks for Urdu script explicitly. It also
 * costs nothing until the farmer presses, and it never keeps the microphone open
 * after the sentence.
 *
 * **Two hosts, tried in order.** `/api/transcribe` is the same-origin serverless
 * function, which answers on a Vercel deployment and on `vite` with the function
 * running. It does *not* exist in the installed APK or on the static site, where
 * `/api/transcribe` is answered by the SPA fallback — and that was the reported
 * bug: the farmer pressed the microphone, the app said it was listening, and the
 * words never came back. So the app's own voice Worker (which already serves the
 * Urdu speech) is asked second, at `/transcribe`, and the first host that answers
 * is remembered for the session. `VITE_TRANSCRIBE_ENDPOINT` still overrides the
 * first one for a deployment that hosts the function elsewhere.
 *
 * The contract is one utterance, like the recogniser it replaces: press to start,
 * press to stop, or let the twelve-second cap stop it. Continuous listening is not
 * offered — a microphone that keeps recording is a microphone that records the
 * field, and the farmer's battery.
 *
 * Failures are three, and the screen says which: the microphone was refused, the
 * recording was silent, or the transcription could not be reached. "Something went
 * wrong" is not an answer a farmer can act on.
 */

export type MicrophoneFailure = 'denied' | 'empty' | 'unavailable';

export type Recording = {
  /** Stops early: the farmer pressed again, or left the screen. */
  stop: () => void;
};

export type StartRecording = {
  onText: (said: string) => void;
  onFailure: (reason: MicrophoneFailure) => void;
  /** Called the moment the recording is handed to the server, so the screen can say what it is doing. */
  onTranscribing?: () => void;
  /** Always called, after the words or the failure — the button's listening state. */
  onEnd: () => void;
  /** Longest one utterance may run. */
  limitMs?: number;
};

/** Where the transcription lives. Overridable, so a deployment can host it elsewhere. */
const PRIMARY = (
  (import.meta.env.VITE_TRANSCRIBE_ENDPOINT as string | undefined) ?? '/api/transcribe'
).trim();

/**
 * The app's own voice Worker. It carries the Urdu speech already, so it is the one
 * host that is reachable from the APK, the static site and the dev server alike.
 * Adding `/transcribe` there is what makes the microphone work everywhere rather
 * than only on a Vercel deployment.
 */
const FALLBACK = 'https://farmer-voice-urdu-tts-d1zqij.freebuff.site/transcribe';

/** The host that last answered, so a dead one is not paid for on every sentence. */
let chosen: string | null = null;

function endpoints(): string[] {
  if (chosen) return [chosen];
  return [...new Set([PRIMARY, FALLBACK].filter((url) => url.length > 0))];
}

/** Containers in the order browsers accept them. Opus in WebM is what Chrome writes. */
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

/** Twelve seconds: long enough for a question about a crop, short enough to be one. */
const LIMIT_MS = 12_000;

/** Below this a recording is a tap on the phone, not speech. */
const MIN_BYTES = 900;

/** How long one transcription host may take before the next one is asked. */
const TRANSCRIBE_TIMEOUT_MS = 25_000;

/** Whether this device can record at all, so the control is only drawn when it can. */
export function recordingSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined'
  );
}

function mimeTypeFor(): string | undefined {
  return MIME_TYPES.find((type) => window.MediaRecorder.isTypeSupported?.(type));
}

/** Base64 through a FileReader: `btoa` on a large array is a stack overflow. */
function asBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The recording could not be read.'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      /* A data URL is `data:audio/webm;base64,<payload>`. */
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * One recording, transcribed by the first host that answers.
 *
 * A host that cannot answer is skipped rather than reported: the SPA fallback
 * answers `/api/transcribe` with the app's own HTML and a `200`, which is why the
 * content type is checked and not just the status. The last failure is what the
 * caller reports, so a genuinely offline phone still says "could not be reached".
 */
async function transcribe(blob: Blob): Promise<string> {
  const audio = await asBase64(blob);
  let lastError: Error | null = null;

  for (const endpoint of endpoints()) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audio,
          mimeType: blob.type || 'audio/webm',
          language: 'ur-PK',
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        lastError = new Error(`The transcription endpoint answered ${response.status}.`);
        continue;
      }

      /* The app's own `index.html` is what a static host returns for a missing
         function. It is not a transcript, so it is not read as one. */
      const type = response.headers.get('content-type') ?? '';
      if (!type.includes('json')) {
        lastError = new Error('That host does not serve transcription.');
        continue;
      }

      const payload = (await response.json().catch(() => null)) as { text?: unknown } | null;
      const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
      chosen = endpoint;
      return text;
    } catch (failure) {
      if (controller.signal.aborted) {
        lastError = new Error('The transcription took too long.');
        continue;
      }
      lastError = failure instanceof Error ? failure : new Error('The transcription failed.');
    } finally {
      window.clearTimeout(timer);
    }
  }

  throw lastError ?? new Error('The transcription could not be reached.');
}

/**
 * Starts one recording.
 *
 * Returns `null` when the device cannot record or the microphone was refused; in
 * both cases `onEnd` has already been called, so a button that shows "listening"
 * cannot be left on.
 */
export function startRecording({
  onText,
  onFailure,
  onTranscribing,
  onEnd,
  limitMs = LIMIT_MS,
}: StartRecording): Recording | null {
  if (!recordingSupported()) {
    onFailure('unavailable');
    onEnd();
    return null;
  }

  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let timer: number | null = null;
  let finished = false;

  const release = () => {
    /* The microphone is handed back the moment recording stops, not after the
       transcript: an upload is seconds of network, and a recording dot that stays
       lit through it reads as a phone that is still listening. */
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    if (timer !== null) window.clearTimeout(timer);
    release();
    onEnd();
  };

  const stop = () => {
    if (finished) return;
    try {
      recorder?.stop();
    } catch {
      finish();
    }
  };

  void navigator.mediaDevices
    .getUserMedia({
      /* Speech in a field: one channel, the phone's own noise handling, and no
         automatic gain fighting a tractor. Defaults were picking up room rumble
         and clipping the voice, which is how "nothing was heard" happened with a
         perfectly good microphone. */
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    .then((granted) => {
      stream = granted;
      const type = mimeTypeFor();
      recorder = new MediaRecorder(granted, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' });
        release();
        if (blob.size < MIN_BYTES) {
          onFailure('empty');
          finish();
          return;
        }

        onTranscribing?.();
        void transcribe(blob)
          .then((said) => {
            if (said.length > 0) onText(said);
            else onFailure('empty');
          })
          .catch(() => onFailure('unavailable'))
          .finally(finish);
      };

      /* A timeslice rather than one buffer at the end: on some Android WebViews the
         final `dataavailable` never fires on stop, and the recording came back
         empty. Chunks every quarter second mean a stop always has audio to send. */
      recorder.start(250);
      timer = window.setTimeout(stop, limitMs);
    })
    .catch((failure: unknown) => {
      /* A refused microphone and a missing device are different sentences for the
         farmer: one is a setting to allow, the other is a phone that cannot. */
      const denied = failure instanceof DOMException && failure.name === 'NotAllowedError';
      onFailure(denied ? 'denied' : 'unavailable');
      finish();
    });

  return { stop };
}
