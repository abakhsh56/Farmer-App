/**
 * Server-side telemetry for the admin dashboard.
 *
 * Why this exists next to `analytics.ts` rather than inside it: that module makes
 * a promise the product keeps — PostHog events are anonymous, no person profile
 * is built, and a farmer cannot be traced across devices. The owner's dashboard
 * needs the opposite shape: "which farmer, which screen, which failure". Both
 * cannot be true of one stream, so this is a second, deliberately small one.
 *
 * It is still not surveillance. The payload is an event name, a screen name, a
 * version string and a few numerics. There is no question text, no chat message,
 * no phone number, no name and no coordinate — and the database function that
 * receives it drops those keys again, so a modified client cannot widen the
 * shape. What a farmer asked the assistant stays in their own document and is
 * only visible to an administrator.
 *
 * Every function is a no-op when no backend is configured, and every call
 * swallows its own failure: telemetry must never break a screen, and an offline
 * phone must not accumulate retries for analytics.
 */

import { serviceConfig } from './config';
import { getSupabaseClient, type SupabaseLike } from './supabaseClient';

declare const __APP_VERSION__: string;

const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0';

type PropertyValue = string | number | boolean | null | undefined;
export type TelemetryProperties = Record<string, PropertyValue>;

let client: SupabaseLike | null = null;
let started = false;
let timer: ReturnType<typeof setInterval> | null = null;
let screen = 'startup';
let sessionId = newSessionId();
/** The last time each error signature was sent, so a render loop cannot flood. */
const recentErrors = new Map<string, number>();

function newSessionId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
      return crypto.randomUUID().replace(/-/g, '').slice(0, 24);
    }
  } catch {
    /* Fall through to a random string. */
  }
  return Math.random().toString(36).slice(2, 18);
}

/** Coarse, honest platform label. The dashboard does not need a device fingerprint. */
function platform(): string {
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const ua = nav?.userAgent ?? '';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  return 'web';
}

function locale(): string {
  try {
    return (document.documentElement.lang || navigator.language || 'en').slice(0, 12);
  } catch {
    return 'en';
  }
}

function online(): boolean {
  try {
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

/**
 * Redact anything that looks like an identifier before it leaves the device.
 *
 * The properties deny-list is on the server; this is the second half for values,
 * because an error message is free text written by a runtime and can contain a
 * number that was typed into a field.
 */
export function redact(value: string): string {
  return value
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/\+?\d[\d\s-]{7,}/g, '[number]')
    .slice(0, 300);
}

function sanitise(properties: TelemetryProperties | undefined): Record<string, string | number | boolean> {
  const safe: Record<string, string | number | boolean> = {};
  if (!properties) return safe;

  for (const [key, value] of Object.entries(properties)) {
    if (value === null || value === undefined) continue;
    if (!/^[a-z][a-z0-9_]{0,39}$/i.test(key)) continue;
    if (/(phone|mobile|otp|password|token|secret|email|name|address|lat|lon|location)/i.test(key)) continue;
    safe[key] = typeof value === 'string' ? redact(value) : value;
  }

  return safe;
}

/** Record one event. Fire and forget; never awaited by a caller. */
export function trackServer(
  event: string,
  properties?: TelemetryProperties,
  level: 'info' | 'warn' | 'error' = 'info',
): void {
  if (!client) return;
  if (!/^[a-z][a-z0-9._-]{1,60}$/.test(event)) return;

  void client
    .rpc('app_track_event', {
      p_event: event,
      p_level: level,
      p_properties: sanitise(properties),
      p_screen: screen,
      p_session_id: sessionId,
      p_platform: platform(),
      p_app_version: APP_VERSION,
      p_locale: locale(),
    })
    .then(() => undefined)
    .catch(() => undefined);
}

/** Tell the server what the farmer is looking at. Cheap: a local assignment plus one event. */
export function setScreen(name: string): void {
  const next = /^[a-z0-9._-]{1,80}$/i.test(name) ? name : 'unknown';
  if (next === screen) return;
  screen = next;
  trackServer('screen.view', { name: next });
  heartbeat();
}

/**
 * Report a failure, with the scope that produced it.
 *
 * `scope` is a short label from our own code (`sync`, `screen`, `voice`), not a
 * user-supplied string, and the message is redacted. The same signature is sent
 * at most once a minute per session: a failing render would otherwise turn one
 * bug into a thousand rows.
 */
export function reportError(scope: string, error: unknown, extra?: TelemetryProperties): void {
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  const signature = `${scope}:${message.slice(0, 120)}`;
  const now = Date.now();
  const previous = recentErrors.get(signature) ?? 0;
  if (now - previous < 60_000) return;
  recentErrors.set(signature, now);

  trackServer(
    'app.error',
    {
      scope,
      message,
      error_code: error instanceof Error ? error.name : 'Error',
      ...extra,
    },
    'error',
  );
}

/** Presence: one call, throttled by the database to one event per five minutes. */
export function heartbeat(): void {
  if (!client) return;
  void client
    .rpc('app_heartbeat', {
      p_platform: platform(),
      p_app_version: APP_VERSION,
      p_locale: locale(),
      p_online: online(),
      p_screen: screen,
    })
    .then(() => undefined)
    .catch(() => undefined);
}

function installErrorListeners(): void {
  if (typeof window === 'undefined') return;

  window.addEventListener('error', (event) => {
    const target = event.target as HTMLElement | null;
    // A failed image or font is a resource error, not a product failure.
    if (target && target !== (window as unknown as HTMLElement) && target.tagName) return;
    reportError('window', event.error ?? event.message, {
      source: event.filename ? event.filename.split('/').pop() ?? '' : '',
      line: event.lineno ?? 0,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    reportError('promise', event.reason);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') heartbeat();
  });

  window.addEventListener('online', () => {
    trackServer('app.connectivity', { online: true });
    heartbeat();
  });

  window.addEventListener('offline', () => {
    trackServer('app.connectivity', { online: false }, 'warn');
  });
}

/**
 * Start telemetry. Safe to call unconditionally and more than once.
 *
 * The Supabase client is the same one the app uses, so this adds no second
 * session, no second token and no second refresh clock.
 */
export async function startTelemetry(): Promise<void> {
  if (started) return;
  started = true;

  try {
    client = await getSupabaseClient(serviceConfig.supabase);
  } catch {
    client = null;
  }

  if (!client) return;

  sessionId = newSessionId();
  installErrorListeners();
  trackServer('app.opened', {
    app_env: import.meta.env.VITE_APP_ENV ?? 'unknown',
    online: online(),
  });
  heartbeat();

  // Five minutes: often enough that "online now" means something on a phone left
  // open, rare enough that presence is not the largest table in the project.
  timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    heartbeat();
  }, 5 * 60_000);
}

/** For tests and for a hard sign-out. */
export function stopTelemetry(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  started = false;
  client = null;
  recentErrors.clear();
}
