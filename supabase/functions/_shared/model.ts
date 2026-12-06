/**
 * The model client.
 *
 * One module talks to the model vendor, so the key is read in exactly one place
 * and the gateway's behaviour when the model is unreachable is decided once
 * rather than at each call site.
 *
 * Two vendors are supported because both keys exist, and because the PRD's rule
 * is "do not hard-code the application to the provider". The choice is
 * configuration (`AI_PROVIDER`), and when it is unset the module picks whichever
 * key is actually present — OpenAI first, then Gemini. A build with neither key
 * reports that plainly instead of failing somewhere deeper.
 *
 * The OpenAI path also honours `OPENAI_BASE_URL`, so any OpenAI-compatible
 * gateway (OmniRoute, LiteLLM, an on-prem router) can serve the app by changing
 * one variable and a model name. A local gateway may be keyless, so a configured
 * base URL alone marks the provider as usable; a key is attached when one exists.
 *
 * Keys never leave the server. They are read from the function's environment,
 * where they were placed through the dashboard's Edge Function secrets — not from
 * the client bundle, and not from the request.
 *
 * `providerStatus()` exists so the answer to "is the key working?" is checkable
 * without ever printing the key: it reports *which* providers are configured and
 * which one is active, which is exactly what a health endpoint should say.
 *
 * The Groq (OpenAI-compatible) path has no vision model, so image diagnosis
 * has a separate Gemini branch: `completeVision()` sends the photo to
 * `gemini-3.8-flash` (`GEMINI_VISION_MODEL`) as Gemini `inlineData`. It is
 * inactive until `GEMINI_API_KEY` exists — the same key voice already uses —
 * and it never changes which model answers text chat.
 */

// The Edge runtime supplies the real global. The app's TypeScript project does
// not include Deno's ambient library, so declare the narrow surface this module
// uses; the declaration is erased at runtime.
declare const Deno: { env: { get(name: string): string | undefined } };

const OPENAI_DEFAULT_MODEL = 'gpt-4o-mini';
// Gemini retired 2.0-flash. Keep the default on the supported current model;
// short answers also opt into the lower-latency thinking level explicitly.
const GEMINI_DEFAULT_MODEL = 'gemini-3.8-flash';

/**
 * Models tried, in order, when the primary one is not serving.
 *
 * A hosted model is not always available: `gemini-3.8-flash` answered
 * `503 UNAVAILABLE` ("currently experiencing high demand") for every request
 * while 3.6/3.5/3-flash all answered the same prompt in about a second. One busy
 * model must not turn into "the AI model is unavailable" in the app, so the
 * client walks this chain once the primary reports that it cannot serve.
 *
 * The list is only used for Gemini; `GEMINI_FALLBACK_MODELS` replaces it.
 */
const GEMINI_FALLBACK_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  // Each model carries its own free-tier quota, so a throttled 3.x family does
  // not necessarily mean 2.5 is throttled too. It is the last resort, and it is
  // also fast enough to answer a short grounded question.
  'gemini-2.5-flash',
  // A separate free-tier allowance again. When the daily quota of every model
  // above ran out, this alias was still answering, and "no model could serve"
  // turned every question into a refusal — a lite answer in both languages is
  // worth far more to a farmer than an apology.
  'gemini-flash-lite-latest',
];

/**
 * How long a model that refused to serve is skipped for.
 *
 * `gemini-3.8-flash` spent weeks answering 503 in about six seconds; retrying it
 * on the front of every request cost the request a third of its budget before
 * the fallback was even tried. An isolate remembers which models just failed and
 * starts from the next one, so the second and later questions go straight to a
 * model that is answering. Best effort by design: a fresh isolate simply pays
 * the first failed attempt again.
 */
const MODEL_COOLDOWN_MS = 60_000;
const cooldowns = new Map<string, number>();

/** Clears the cooldown memory. Used by tests so one case cannot leak into the next. */
export function resetModelCooldowns(): void {
  cooldowns.clear();
}

/** The primary model followed by the configured fallbacks, without duplicates. */
function modelChain(): string[] {
  const primary = modelName();
  if (activeProvider() !== 'gemini') return [primary];
  const configured = env('GEMINI_FALLBACK_MODELS');
  const fallbacks = configured
    ? configured.split(',').map((name) => name.trim()).filter((name) => name.length > 0)
    : GEMINI_FALLBACK_MODELS;
  const chain = [primary];
  for (const name of fallbacks) {
    if (!chain.includes(name)) chain.push(name);
  }
  return chain;
}

/**
 * The vision chain: the configured vision model followed by the same Flash
 * fallbacks as the text path. Every model in the chain is a Gemini Flash model
 * and therefore accepts image input. It does not depend on `activeProvider()`:
 * vision is always Gemini, even when text chat runs on the OpenAI-compatible
 * (Groq) path.
 */
function visionChain(): string[] {
  const configured = env('GEMINI_FALLBACK_MODELS');
  const fallbacks = configured
    ? configured.split(',').map((name) => name.trim()).filter((name) => name.length > 0)
    : GEMINI_FALLBACK_MODELS;
  const chain = [visionModelName()];
  for (const name of fallbacks) {
    if (!chain.includes(name)) chain.push(name);
  }
  return chain;
}

export type ProviderName = 'openai' | 'gemini';

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

/**
 * One part of a vision message: plain text, or an image carried as a data URL.
 *
 * The diagnose path builds exactly this shape (`{type:'text'}` plus an
 * optional `{type:'image_url'}`), so the vision branch takes it as-is instead
 * of asking the caller to flatten an image into a string.
 */
export type VisionPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

/** A message for a vision call. System messages are text-only; a user message
 *  may carry image parts alongside text. */
export type VisionMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | VisionPart[];
};

export type ModelReply = {
  ok: true;
  text: string;
  model: string;
  provider: ProviderName;
  /** How many provider calls it took, including the successful one. */
  attempts: number;
} | {
  ok: false;
  reason:
    | 'not_configured'
    | 'unreachable'
    | 'rate_limited'
    | 'refused'
    | 'empty'
    | 'malformed';
  detail: string;
  provider: ProviderName | null;
  model: string | null;
  /** HTTP status when the provider answered; absent for network/timeouts. */
  status?: number;
  /** Provider-requested wait, when a 429 carried Retry-After. */
  retryAfterMs?: number;
  attempts: number;
};

type CallFailure = {
  ok: false;
  reason: 'not_configured' | 'unreachable' | 'rate_limited' | 'refused' | 'empty' | 'malformed';
  detail: string;
  status?: number;
  retryAfterMs?: number;
  /** The attempt was aborted by our own per-attempt cap. */
  timedOut?: boolean;
};

type CallReply = { ok: true; text: string } | CallFailure;

function env(...names: string[]): string | null {
  // `typeof` keeps the module importable in a Node test runner, while the
  // direct `Deno.env.get(name)` call is what the server-secret checker verifies.
  if (typeof Deno === 'undefined') return null;
  for (const name of names) {
    const value = Deno.env.get(name);
    if (value && value.trim().length > 0) return value.trim();
  }
  return null;
}

export function openAiKey(): string | null {
  return env('OPENAI_API_KEY');
}

/**
 * The OpenAI-compatible endpoint when it has been pointed away from the vendor.
 * Null means the official OpenAI API.
 *
 * This is how a self-hosted gateway is used: set `OPENAI_BASE_URL` to e.g.
 * `http://localhost:20128/v1` (OmniRoute) and `OPENAI_MODEL=auto`. No code
 * change, no second provider implementation.
 */
export function openAiGateway(): string | null {
  const base = env('OPENAI_BASE_URL');
  return base ? base.replace(/\/+$/, '') : null;
}

/** Usable when a key exists, a gateway is configured, or both. */
function openAiUsable(): boolean {
  return openAiKey() !== null || openAiGateway() !== null;
}

export function geminiKey(): string | null {
  // Google issues the same key under two names depending on which console page
  // you copied it from, and both appear in the wild.
  return env('GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY');
}

/** Which vendor will be used, resolved from configuration then from what exists. */
export function activeProvider(): ProviderName | null {
  const requested = env('AI_PROVIDER')?.toLowerCase();
  if (requested === 'openai') return openAiUsable() ? 'openai' : null;
  if (requested === 'gemini') return geminiKey() ? 'gemini' : null;
  if (openAiUsable()) return 'openai';
  if (geminiKey()) return 'gemini';
  return null;
}

export function modelName(): string {
  const provider = activeProvider();
  if (provider === 'gemini') {
    return env('GEMINI_MODEL', 'AI_MODEL') ?? GEMINI_DEFAULT_MODEL;
  }
  return env('OPENAI_MODEL', 'AI_MODEL') ?? OPENAI_DEFAULT_MODEL;
}

export function modelConfigured(): boolean {
  return activeProvider() !== null;
}

/**
 * The Gemini model used for image diagnosis.
 *
 * `GEMINI_VISION_MODEL` is the dedicated knob; it falls back to the text
 * model's `GEMINI_MODEL` (a Flash model either way) and then to the
 * `gemini-3.8-flash` default. The same `GEMINI_API_KEY` server secret that
 * authorizes voice authorizes this model — no new secret is needed.
 */
export function visionModelName(): string {
  return env('GEMINI_VISION_MODEL', 'GEMINI_MODEL', 'AI_MODEL') ?? GEMINI_DEFAULT_MODEL;
}

/**
 * True only when a Gemini key exists. The vision branch is inactive without
 * it: `completeVision()` answers `not_configured` and the diagnose handler
 * keeps its existing unavailable behaviour. Nothing here creates a key, and
 * no key is ever read from anywhere but the function environment.
 */
export function geminiVisionConfigured(): boolean {
  return geminiKey() !== null;
}

/**
 * What the health endpoint reports.
 *
 * Booleans only — never the key, not even a prefix. A health endpoint that leaks
 * four characters of a key is a health endpoint that leaks a key.
 */
export function providerStatus(): {
  configured: boolean;
  active: ProviderName | null;
  model: string | null;
  /** Models tried, in order, when the primary one is not serving. */
  fallbacks: string[];
  available: Record<ProviderName, boolean>;
  /** True when an OpenAI-compatible gateway overrides the vendor URL. The URL
   *  itself is not reported, and keys never are. */
  gateway: boolean;
  /** Gemini vision fallback for diagnose: configured only when GEMINI_API_KEY
   *  exists. A model name and a boolean only — never the key. */
  vision: { configured: boolean; model: string | null };
} {
  const active = activeProvider();
  return {
    configured: active !== null,
    active,
    model: active ? modelName() : null,
    fallbacks: active ? modelChain().slice(1) : [],
    available: { openai: openAiUsable(), gemini: geminiKey() !== null },
    gateway: openAiGateway() !== null,
    vision: {
      configured: geminiKey() !== null,
      model: geminiKey() !== null ? visionModelName() : null,
    },
  };
}

function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The provider's own explanation for a failed call.
 *
 * "Gemini answered 503" is true but useless when diagnosing; the body says
 * *which* model and why, which is how the overloaded-model case was found. Only
 * the error message is read — a provider error body never contains the key — and
 * the result is bounded so a verbose payload cannot bloat a log line.
 */
async function providerDetail(response: Response, vendor: string, model: string): Promise<string> {
  const fallback = `${vendor} answered ${response.status} for ${model}.`;
  try {
    const text = await response.text();
    if (!text) return fallback;
    let message = '';
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string; status?: string } };
      message = parsed.error?.message ?? '';
    } catch {
      message = text;
    }
    const cleaned = message.replace(/\s+/g, ' ').trim().slice(0, 200);
    return cleaned
      ? `${fallback} ${cleaned}`
      : fallback;
  } catch {
    return fallback;
  }
}

/* -------------------------------------------------------------------------- */
/* OpenAI                                                                     */
/* -------------------------------------------------------------------------- */

async function callOpenAi(
  messages: ChatMessage[],
  opts: { json?: boolean; temperature?: number; maxTokens?: number; signal: AbortSignal },
  model: string,
): Promise<CallReply> {
  const key = openAiKey();
  const gateway = openAiGateway();
  if (!key && !gateway) {
    return { ok: false, reason: 'not_configured', detail: 'OPENAI_API_KEY is not set.' };
  }

  const base = gateway ?? 'https://api.openai.com/v1';
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // A keyless local gateway is legitimate; send the header only when a key exists.
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: opts.temperature ?? 0.2,
      max_tokens: opts.maxTokens ?? 700,
      ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal: opts.signal,
  });

  if (!response.ok) {
    return {
      ok: false,
      reason: response.status === 429 ? 'rate_limited' : 'unreachable',
      detail: await providerDetail(response, 'OpenAI', model),
      status: response.status,
      retryAfterMs: retryAfterMs(response.headers.get('retry-after')),
    };
  }

  let payload: {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return { ok: false, reason: 'malformed', detail: 'OpenAI returned a malformed response.' };
  }
  const choice = payload.choices?.[0];
  const text = choice?.message?.content?.trim() ?? '';

  if (choice?.finish_reason === 'content_filter') {
    return { ok: false, reason: 'refused', detail: 'The model declined to answer.' };
  }
  /*
   * A capped reply is a half sentence, not an answer. Returning it would put
   * "…according to the Punjab Agriculture Department" in front of a farmer with
   * no English half and no conclusion, so it is treated as an unusable reply and
   * retried — with the same cap that is the honest outcome, not invented text.
   */
  if (choice?.finish_reason === 'length') {
    return { ok: false, reason: 'malformed', detail: 'The model ran out of output tokens before finishing.' };
  }
  if (text.length === 0) return { ok: false, reason: 'empty', detail: 'The model returned an empty answer.' };

  return { ok: true, text };
}

/* -------------------------------------------------------------------------- */
/* Gemini                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Gemini's request shape differs from OpenAI's in three ways that matter:
 * the system prompt is its own field, the assistant role is called `model`, and
 * a JSON reply is asked for through `responseMimeType` rather than
 * `response_format`. The mapping is done here so callers stay vendor-agnostic.
 */
async function callGemini(
  messages: ChatMessage[],
  opts: {
    json?: boolean;
    temperature?: number;
    maxTokens?: number;
    thinkingLevel?: 'low' | 'medium' | 'high';
    signal: AbortSignal;
  },
  model: string,
): Promise<CallReply> {
  const key = geminiKey();
  if (!key) return { ok: false, reason: 'not_configured', detail: 'GEMINI_API_KEY is not set.' };

  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents,
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        generationConfig: {
          temperature: opts.temperature ?? 0.2,
          maxOutputTokens: opts.maxTokens ?? 700,
          /* Gemini 3.8 defaults to medium thinking. A short, grounded answer
             does not need that deliberation, and the default is what pushed
             the request past the gateway's 25s budget. Diagnosis leaves this
             unset so its deeper reasoning is unchanged.
             `thinkingLevel` only exists on the 3.x models; sending it to 2.5
             is a 400, which is how a fallback model would fail for a reason
             that has nothing to do with it being unavailable. */
          ...(opts.thinkingLevel && /^gemini-3/.test(model)
            ? { thinkingConfig: { thinkingLevel: opts.thinkingLevel } }
            : {}),
          ...(opts.json ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal: opts.signal,
    },
  );

  if (!response.ok) {
    return {
      ok: false,
      reason: response.status === 429 ? 'rate_limited' : 'unreachable',
      detail: await providerDetail(response, 'Gemini', model),
      status: response.status,
      retryAfterMs: retryAfterMs(response.headers.get('retry-after')),
    };
  }

  let payload: {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
    promptFeedback?: { blockReason?: string };
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return { ok: false, reason: 'malformed', detail: 'Gemini returned a malformed response.' };
  }

  if (payload.promptFeedback?.blockReason) {
    return { ok: false, reason: 'refused', detail: `Gemini blocked the prompt (${payload.promptFeedback.blockReason}).` };
  }

  const candidate = payload.candidates?.[0];
  const text =
    candidate?.content?.parts?.map((p) => p.text ?? '').join('').trim() ?? '';

  if (candidate?.finishReason === 'SAFETY') {
    return { ok: false, reason: 'refused', detail: 'The model declined to answer.' };
  }
  /* Gemini reports a capped reply as MAX_TOKENS, and the text stops mid-sentence. */
  if (candidate?.finishReason === 'MAX_TOKENS') {
    return { ok: false, reason: 'malformed', detail: 'The model ran out of output tokens before finishing.' };
  }
  if (text.length === 0) return { ok: false, reason: 'empty', detail: 'The model returned an empty answer.' };

  return { ok: true, text };
}

/**
 * Gemini vision call: the same vendor and key as `callGemini`, but message
 * parts are carried through instead of flattened to text.
 *
 * This is the piece the shared text path cannot do: `callGemini` maps every
 * message to `parts: [{text}]`, so an image part would arrive at Google as a
 * JSON array inside a text field and be rejected. Here an `image_url` part
 * becomes Gemini `inlineData` (`{mimeType, data}`), which is how
 * `generateContent` accepts an inline photo.
 *
 * The image must be a `data:image/` URL. Anything else is refused outright
 * (`malformed`) rather than answered from a text-only prompt — a model asked
 * to describe a photo it was never sent will invent one.
 */
async function callGeminiVision(
  messages: VisionMessage[],
  opts: {
    json?: boolean;
    temperature?: number;
    maxTokens?: number;
    thinkingLevel?: 'low' | 'medium' | 'high';
    signal: AbortSignal;
  },
  model: string,
): Promise<CallReply> {
  const key = geminiKey();
  if (!key) return { ok: false, reason: 'not_configured', detail: 'GEMINI_API_KEY is not set.' };

  const textOf = (content: string | VisionPart[]): string =>
    typeof content === 'string'
      ? content
      : content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');

  /** Maps one message's content to Gemini parts; null when an image is not a data URL. */
  const partsFor = (content: string | VisionPart[]): Array<Record<string, unknown>> | null => {
    if (typeof content === 'string') return [{ text: content }];
    const parts: Array<Record<string, unknown>> = [];
    for (const part of content) {
      if (part.type === 'text') {
        parts.push({ text: part.text });
        continue;
      }
      const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(part.image_url.url);
      if (!match) return null;
      parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
    }
    return parts;
  };

  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => textOf(m.content))
    .join('\n\n');

  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const parts = partsFor(m.content);
    if (parts === null) {
      return {
        ok: false,
        reason: 'malformed',
        detail: 'A vision image must be a data:image URL.',
      };
    }
    contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts });
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents,
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        generationConfig: {
          temperature: opts.temperature ?? 0.2,
          maxOutputTokens: opts.maxTokens ?? 700,
          /* Same rule as the text path: `thinkingLevel` only exists on the
             3.x models; sending it to 2.5 is a 400. */
          ...(opts.thinkingLevel && /^gemini-3/.test(model)
            ? { thinkingConfig: { thinkingLevel: opts.thinkingLevel } }
            : {}),
          ...(opts.json ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal: opts.signal,
    },
  );

  if (!response.ok) {
    return {
      ok: false,
      reason: response.status === 429 ? 'rate_limited' : 'unreachable',
      detail: await providerDetail(response, 'Gemini', model),
      status: response.status,
      retryAfterMs: retryAfterMs(response.headers.get('retry-after')),
    };
  }

  let payload: {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
    promptFeedback?: { blockReason?: string };
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return { ok: false, reason: 'malformed', detail: 'Gemini returned a malformed response.' };
  }

  if (payload.promptFeedback?.blockReason) {
    return { ok: false, reason: 'refused', detail: `Gemini blocked the prompt (${payload.promptFeedback.blockReason}).` };
  }

  const candidate = payload.candidates?.[0];
  const text =
    candidate?.content?.parts?.map((p) => p.text ?? '').join('').trim() ?? '';

  if (candidate?.finishReason === 'SAFETY') {
    return { ok: false, reason: 'refused', detail: 'The model declined to answer.' };
  }
  /* Gemini reports a capped reply as MAX_TOKENS, and the text stops mid-sentence. */
  if (candidate?.finishReason === 'MAX_TOKENS') {
    return { ok: false, reason: 'malformed', detail: 'The model ran out of output tokens before finishing.' };
  }
  if (text.length === 0) return { ok: false, reason: 'empty', detail: 'The model returned an empty answer.' };

  return { ok: true, text };
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

/**
 * A single completion, from whichever vendor is configured.
 * `json` asks for a strict JSON object, which is how the diagnosis path gets
 * structured output without a second parsing model.
 *
 * The attempt loop walks a chain of models. Retrying one model that is refusing
 * to serve wastes the request's whole budget, so a definitive "this model cannot
 * serve" answer (503/404/429) moves straight to the next model, while a timeout
 * or an unusable payload retries the same one. The deadline is shared by the
 * whole chain: the worst case stays what it was before the chain existed.
 */
export async function complete(
  messages: ChatMessage[],
  opts: {
    json?: boolean;
    temperature?: number;
    maxTokens?: number;
    /** Total budget across attempts and models. */
    timeoutMs?: number;
    /** Per-attempt cap; the remainder of the total budget is still respected. */
    attemptTimeoutMs?: number;
    maxAttempts?: number;
    /** Base for exponential backoff; jitter is added per attempt. */
    retryBaseMs?: number;
    thinkingLevel?: 'low' | 'medium' | 'high';
  } = {},
): Promise<ModelReply> {
  const provider = activeProvider();
  if (!provider) {
    return {
      ok: false,
      reason: 'not_configured',
      detail: 'No model provider is configured. Set OPENAI_API_KEY, GEMINI_API_KEY or OPENAI_BASE_URL as a function secret.',
      provider: null,
      model: null,
      attempts: 0,
    };
  }

  const call = provider === 'gemini' ? callGemini : callOpenAi;
  const chain = modelChain();
  const now = Date.now();
  const ready = chain.filter((name) => (cooldowns.get(name) ?? 0) <= now);
  // When every model is cooling down, one of them has probably recovered. Try
  // the whole chain rather than trusting a timestamp over reality.
  const models = ready.length > 0 ? ready : chain;
  const maxAttempts = Math.max(1, Math.min(opts.maxAttempts ?? 3, 4));
  const deadline = Date.now() + Math.max(1_000, opts.timeoutMs ?? 25_000);
  let last: CallFailure | null = null;
  let attempts = 0;

  for (const model of models) {
    if (last && !switchable(last)) break;
    let modelAttempts = 0;

    while (modelAttempts < maxAttempts) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;

      modelAttempts += 1;
      attempts += 1;
      const controller = new AbortController();
      const attemptMs = Math.min(opts.attemptTimeoutMs ?? 12_000, remaining);
      const timer = setTimeout(() => controller.abort(), attemptMs);

      try {
        const reply = await call(messages, { ...opts, signal: controller.signal }, model);
        if (reply.ok) {
          cooldowns.delete(model);
          return { ok: true, text: reply.text, model, provider, attempts };
        }
        last = reply;
        // A model that says it cannot serve is skipped, not retried twice, and
        // it is left out of the next request for a while.
        if (switchable(reply)) {
          cooldowns.set(model, Date.now() + MODEL_COOLDOWN_MS);
          break;
        }
        if (!retryable(reply) || modelAttempts >= maxAttempts) break;
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        const message = error instanceof Error ? error.message : 'unknown error';
        const timedOut = name === 'AbortError' || /abort/i.test(message);
        last = {
          ok: false,
          reason: 'unreachable',
          detail: timedOut
            ? 'The model did not answer in time.'
            : 'The model could not be reached.',
          timedOut,
        };
        // A model that runs past its cap is behaving like a model that is not
        // serving; the next one may answer inside the remaining budget.
        if (timedOut || modelAttempts >= maxAttempts) {
          if (timedOut) cooldowns.set(model, Date.now() + MODEL_COOLDOWN_MS);
          break;
        }
      } finally {
        clearTimeout(timer);
      }

      const left = deadline - Date.now();
      if (left <= 0) break;
      const backoff = Math.min(opts.retryBaseMs ?? 250, 2_000) * 2 ** (modelAttempts - 1);
      const wait = last.retryAfterMs !== undefined
        ? Math.min(last.retryAfterMs, left)
        : Math.min(backoff + Math.floor(Math.random() * 100), left);
      if (wait <= 0) continue;
      await sleep(wait);
    }
  }

  const failure = last ?? {
    ok: false as const,
    reason: 'unreachable' as const,
    detail: 'The model did not answer in time.',
  };
  return { ...failure, provider, model: models[0] ?? null, attempts };
}

/**
 * Image diagnosis through Gemini, as a fallback for the Groq (OpenAI-compatible)
 * text path, which has no vision model.
 *
 * Inactive until the key exists: without `GEMINI_API_KEY` it returns
 * `not_configured` and never calls the vendor. The same key already authorizes
 * voice (`api/tts.ts`), so enabling this branch needs no new secret — only the
 * key AB has not created yet.
 *
 * The reply contract is the same as `complete()`: strict JSON when `json` is
 * set, the same `ModelReply` shape, the same retry/cooldown discipline, the
 * same model-chain behaviour. The 70% confidence threshold and the
 * knowledge-base gating are not decided here — they live in `handleDiagnose`
 * and apply identically whichever provider described the image.
 *
 * The caller owns provider selection: this function always uses Gemini. It is
 * wired in by the diagnose handler (or its fallback logic), never by
 * `activeProvider()`, so enabling it cannot change which model answers text
 * chat.
 */
export async function completeVision(
  messages: VisionMessage[],
  opts: {
    json?: boolean;
    temperature?: number;
    maxTokens?: number;
    /** Total budget across attempts and models. */
    timeoutMs?: number;
    /** Per-attempt cap; the remainder of the total budget is still respected. */
    attemptTimeoutMs?: number;
    maxAttempts?: number;
    /** Base for exponential backoff; jitter is added per attempt. */
    retryBaseMs?: number;
    thinkingLevel?: 'low' | 'medium' | 'high';
  } = {},
): Promise<ModelReply> {
  if (!geminiKey()) {
    return {
      ok: false,
      reason: 'not_configured',
      detail: 'Gemini vision is not configured. Set GEMINI_API_KEY as a function secret.',
      provider: 'gemini',
      model: null,
      attempts: 0,
    };
  }

  const chain = visionChain();
  const now = Date.now();
  const ready = chain.filter((name) => (cooldowns.get(name) ?? 0) <= now);
  // When every model is cooling down, one of them has probably recovered.
  const models = ready.length > 0 ? ready : chain;
  const maxAttempts = Math.max(1, Math.min(opts.maxAttempts ?? 3, 4));
  const deadline = Date.now() + Math.max(1_000, opts.timeoutMs ?? 25_000);
  let last: CallFailure | null = null;
  let attempts = 0;

  for (const model of models) {
    if (last && !switchable(last)) break;
    let modelAttempts = 0;

    while (modelAttempts < maxAttempts) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;

      modelAttempts += 1;
      attempts += 1;
      const controller = new AbortController();
      const attemptMs = Math.min(opts.attemptTimeoutMs ?? 12_000, remaining);
      const timer = setTimeout(() => controller.abort(), attemptMs);

      try {
        const reply = await callGeminiVision(messages, { ...opts, signal: controller.signal }, model);
        if (reply.ok) {
          cooldowns.delete(model);
          return { ok: true, text: reply.text, model, provider: 'gemini', attempts };
        }
        last = reply;
        // A model that says it cannot serve is skipped, not retried twice, and
        // it is left out of the next request for a while.
        if (switchable(reply)) {
          cooldowns.set(model, Date.now() + MODEL_COOLDOWN_MS);
          break;
        }
        if (!retryable(reply) || modelAttempts >= maxAttempts) break;
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        const message = error instanceof Error ? error.message : 'unknown error';
        const timedOut = name === 'AbortError' || /abort/i.test(message);
        last = {
          ok: false,
          reason: 'unreachable',
          detail: timedOut
            ? 'The model did not answer in time.'
            : 'The model could not be reached.',
          timedOut,
        };
        // A model that runs past its cap is behaving like a model that is not
        // serving; the next one may answer inside the remaining budget.
        if (timedOut || modelAttempts >= maxAttempts) {
          if (timedOut) cooldowns.set(model, Date.now() + MODEL_COOLDOWN_MS);
          break;
        }
      } finally {
        clearTimeout(timer);
      }

      const left = deadline - Date.now();
      if (left <= 0) break;
      const backoff = Math.min(opts.retryBaseMs ?? 250, 2_000) * 2 ** (modelAttempts - 1);
      const wait = last.retryAfterMs !== undefined
        ? Math.min(last.retryAfterMs, left)
        : Math.min(backoff + Math.floor(Math.random() * 100), left);
      if (wait <= 0) continue;
      await sleep(wait);
    }
  }

  const failure = last ?? {
    ok: false as const,
    reason: 'unreachable' as const,
    detail: 'The model did not answer in time.',
  };
  return { ...failure, provider: 'gemini', model: models[0] ?? null, attempts };
}

/** True when another model in the chain is worth trying instead of retrying this one. */
function switchable(failure: CallFailure): boolean {
  if (failure.reason === 'rate_limited') return true;
  if (failure.timedOut) return true;
  if (failure.reason !== 'unreachable' || failure.status === undefined) return false;
  return failure.status === 404 || failure.status === 429 || failure.status === 503;
}

function retryable(failure: CallFailure): boolean {
  if (failure.reason === 'rate_limited' || failure.reason === 'malformed' || failure.reason === 'empty') {
    return true;
  }
  if (failure.reason !== 'unreachable') return false;
  return failure.status === undefined || failure.status === 429 || failure.status >= 500;
}

/** Parses a JSON reply, tolerating a fenced block. Returns null when unusable. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  try {
    const parsed: unknown = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
