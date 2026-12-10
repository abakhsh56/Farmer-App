/**
 * The specialist crop-disease classifier.
 *
 * A general vision model is a good describer and an unreliable class-name
 * producer: on the same rice leaf it named a cotton pest at 88%, and on a maize
 * leaf it named rice blight. A model trained only on leaf photographs, with a
 * closed 38-class head, is far better at exactly that one job.
 *
 * So the gateway can call one. It is optional, and it is configuration, not
 * code: when `PLANT_MODEL_URL` is set, the diagnosis path asks that service for
 * a class and a probability and uses it as an independent second opinion. When
 * it is not set, nothing changes and the gateway behaves exactly as before.
 *
 * The contract is deliberately small, because the point is to be able to serve
 * any of the available open-weights classifiers (an ONNX MobileNet/EfficientNet
 * behind a 20-line FastAPI service, a Hugging Face Inference Endpoint, or a
 * vendor such as Plant.id behind a thin adapter) without touching the app:
 *
 *   POST {PLANT_MODEL_URL}/predict
 *   Authorization: Bearer {PLANT_MODEL_KEY}          (only when a key is set)
 *   { "image": "data:image/jpeg;base64,…", "crop": "corn" }
 *
 *   → { "predictions": [ { "class_name": "Corn___Common_rust",
 *                          "confidence": 0.93 }, … ] }
 *
 * `class_name`/`class`/`label` and `confidence`/`probability`/`score` are all
 * accepted, and a probability on a 0–100 scale is normalised, because those are
 * the shapes real services return and a wrong key must not silently look like
 * "no prediction".
 *
 * Nothing here decides anything. It produces a reading; `decideDiagnosis` in
 * `diagnosis.ts` is the only place a reading becomes a diagnosis, and it never
 * lets a treatment through unless the reading is confirmed.
 */

declare const Deno: { env: { get(name: string): string | undefined } };


const TIMEOUT_MS = 12_000;

function env(name: string): string | null {
  if (typeof Deno === 'undefined') return null;
  const value = Deno.env.get(name);
  return value && value.trim().length > 0 ? value.trim() : null;
}

/**
 * The bearer token for the service, read in one place.
 *
 * A separate lookup rather than `env('PLANT_MODEL_KEY')` at the call site: the
 * repository's secret checker only proves a name is read from `Deno.env`, and a
 * name passed as an argument is invisible to it.
 */
function specialistKey(): string | null {
  if (typeof Deno === 'undefined') return null;
  const value = Deno.env.get('PLANT_MODEL_KEY');
  return value && value.trim().length > 0 ? value.trim() : null;
}

/** The service URL, with trailing slashes removed. Null means "not configured". */
function baseUrl(): string | null {
  const raw = env('PLANT_MODEL_URL');
  if (!raw) return null;
  return /^https?:\/\//i.test(raw) ? raw.replace(/\/+$/, '') : null;
}

export function specialistConfigured(): boolean {
  return baseUrl() !== null;
}

/** One class the specialist put forward, with its probability on a 0–1 scale. */
export type SpecialistPrediction = {
  className: string;
  confidence: number;
};

export type SpecialistReading = {
  /** Best class, or null when the service returned something unusable. */
  className: string | null;
  /** 0–1. Zero when nothing usable came back. */
  confidence: number;
  /** Second class's probability, used to detect a coin-flip answer. */
  runnerUp: number | null;
  /** Service name for logs and the health endpoint; never a URL or a key. */
  provider: string;
};

function normaliseConfidence(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  /* Services disagree about the scale; a 0–1 fraction read as one percent is
     how a confident answer looked worthless on the vision path. */
  const fraction = value > 1 ? value / 100 : value;
  return Math.max(0, Math.min(1, fraction));
}

function stringOf(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return null;
}

/** Reads a prediction list out of the several shapes a service may return. */
function predictionsFrom(payload: unknown): SpecialistPrediction[] {
  const body = (payload ?? {}) as Record<string, unknown>;
  const raw = Array.isArray(body.predictions)
    ? body.predictions
    : Array.isArray(body.results)
      ? body.results
      : Array.isArray(body.suggestions)
        ? body.suggestions
        : [];

  const out: SpecialistPrediction[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const className = stringOf(item.class_name, item.class, item.label, item.name);
    if (!className) continue;
    out.push({
      className,
      confidence: normaliseConfidence(item.confidence ?? item.probability ?? item.score),
    });
  }
  return out.sort((a, b) => b.confidence - a.confidence);
}

/**
 * A reading the app computed on the phone, or null when it is not usable.
 *
 * The app carries the PlantVillage classifier itself (`src/scan/leafModel.ts`),
 * so most installs have a second opinion without any server, key or vendor. It
 * arrives in the request, which means the gateway must not simply believe it:
 *
 *  · the class must be one the knowledge table publishes, so a modified client
 *    cannot introduce a name nobody authored;
 *  · the class must belong to the crop the farmer chose, so a cotton photo can
 *    never be paired with a tomato entry;
 *  · the numbers are clamped to 0–1 and the reading is used as an opinion, not
 *    as a verdict — `decideDiagnosis` still needs the vision model to agree and
 *    a published row before any treatment is named.
 *
 * A client that lies about a confidence can therefore make a diagnosis less
 * certain. It cannot invent a spray, because treatments come from the table and
 * the table is only reachable through a confirmed verdict.
 */
export function readingFromClient(
  value: unknown,
  crop: string | null,
  approved: ReadonlyArray<{ className: string; crop: string }>,
): SpecialistReading | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const className = typeof input.className === 'string' ? input.className.trim() : '';
  if (!className) return null;

  const entry = approved.find((row) => row.className === className);
  if (!entry) return null;
  if (crop && entry.crop !== (crop === 'corn' ? 'maize' : crop) && entry.crop !== crop) {
    return null;
  }

  const confidence = normaliseConfidence(input.confidence);
  if (confidence <= 0) return null;
  const runnerUp =
    typeof input.runnerUp === 'number' && Number.isFinite(input.runnerUp)
      ? normaliseConfidence(input.runnerUp)
      : null;

  return { className, confidence, runnerUp, provider: 'device-model' };
}

/**
 * Asks the specialist what it sees. Never throws and never blocks a diagnosis:
 * a failed call returns a reading with no class, and the gateway falls back to
 * the vision model's own choice — with the uncertainty gate still applied.
 */
export async function classifyLeaf(
  imageRef: string,
  crop: string | null,
): Promise<SpecialistReading & { ok: boolean }> {
  const empty = { ok: false, className: null, confidence: 0, runnerUp: null, provider: 'none' };
  const url = baseUrl();
  if (!url) return empty;
  if (!imageRef.startsWith('data:image/')) return { ...empty, provider: 'plant-model' };

  const key = specialistKey();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/predict`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ image: imageRef, crop }),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn(`[ai] specialist answered ${response.status}`);
      return empty;
    }
    const payload: unknown = await response.json();
    const list = predictionsFrom(payload);
    const top = list[0];
    if (!top) return { ...empty, provider: 'plant-model' };
    return {
      ok: true,
      className: top.className,
      confidence: top.confidence,
      runnerUp: list[1]?.confidence ?? null,
      provider: 'plant-model',
    };
  } catch (error) {
    // A dead specialist is not a failed diagnosis; it is one missing opinion.
    console.warn(
      `[ai] specialist unreachable: ${error instanceof Error ? error.name : 'unknown'}`,
    );
    return empty;
  } finally {
    clearTimeout(timer);
  }
}
