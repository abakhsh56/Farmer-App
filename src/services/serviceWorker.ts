/**
 * The service worker — and the one rule an installed app must never break.
 *
 * In a browser the worker is what makes the app open with no signal, so it
 * caches the shell and the assets. In the installed Android app it is a hazard:
 * the web assets ship *inside the APK* (or arrive as an OTA bundle), so a worker
 * left over from a previous build keeps answering with the previous build's
 * `index.html` and asset names. Installing a newer APK then looks like a no-op
 * until somebody clears site data by hand — which is exactly what happened on
 * staging: a fresh `1.0-staging` APK served the old bundle until the worker was
 * unregistered.
 *
 * So the native shell does not get a worker at all. It has nothing to gain from
 * one (its files are local and complete) and everything to lose. A worker found
 * there — from an older build of this same app — is removed along with its
 * caches, once, on startup.
 *
 * In the browser the worker stays, registered directly rather than by the
 * generated `registerSW.js`, with `updateViaCache: 'none'` so a new deployment's
 * `sw.js` is always re-read. A worker that takes over a page that was already
 * controlled means the page is running one build behind the deployment, and the
 * page is reloaded once to the build that was actually shipped.
 */

import { Capacitor } from '@capacitor/core';

/**
 * Whether this platform should run a service worker at all.
 *
 * The native shell is excluded for the reason above. A dev server is excluded
 * too, and for a smaller but louder one: Workbox writes `sw.js` at build time, so
 * `vite dev` has no such file and answers the request with `index.html`. The
 * browser then refuses the worker with "The script has an unsupported MIME type
 * ('text/html')" on every load. Dev takes the "not wanted" branch instead, which
 * also clears a worker a built site left on the same origin.
 */
export function shouldUseServiceWorker(native: boolean, dev = import.meta.env.DEV): boolean {
  return !native && !dev;
}

/**
 * Whether a controller change should reload the page.
 *
 * Only when the page was *already* controlled: the first worker claiming an
 * uncontrolled page is normal startup, and reloading there would double every
 * first visit.
 */
export function shouldReloadOnControllerChange(hadController: boolean): boolean {
  return hadController;
}

/** Removes every worker and cache this origin has. Returns what it removed. */
/**
 * Whether a newly installed worker should take over now.
 *
 * A worker that reaches `installed` while an older one controls the page is a new
 * deployment waiting to be used. Left alone it waits until every tab of the app is
 * closed — which, for an app a farmer keeps open all day, means never: the old
 * worker keeps answering with the old cached `index.html` and the old bundle, and
 * the deployment looks like it never happened. That was measured on staging on
 * 2026-12-04: the site served `index-CFgv6L_z.js` (this release) while the page ran
 * `index-CRLD7kVF.js` (a previous build) from the worker's precache, with a
 * `waiting` worker sitting behind it. So the installed worker is asked to activate.
 */
export function shouldPromoteWaiting(
  state: ServiceWorkerState | undefined,
  hadController: boolean,
): boolean {
  return state === 'installed' && hadController;
}

/**
 * Ask a waiting worker to activate.
 *
 * The generated worker listens for exactly this message (`self.skipWaiting`); with
 * `skipWaiting` also set in the Workbox config a fresh deployment activates on its
 * own, and this covers the browsers still holding a worker built before that.
 */
function promoteWaiting(registration: ServiceWorkerRegistration): void {
  registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
}

export async function clearWorkerState(): Promise<{ unregistered: number; caches: string[] }> {
  let unregistered = 0;
  const cleared: string[] = [];

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    for (const registration of registrations) {
      if (await registration.unregister()) unregistered += 1;
    }
  }

  if (typeof caches !== 'undefined') {
    for (const key of await caches.keys()) {
      if (await caches.delete(key)) cleared.push(key);
    }
  }

  return { unregistered, caches: cleared };
}

/**
 * Called once at startup, before the first render completes.
 *
 * Never throws and never blocks: a failure here leaves the app with whatever the
 * previous build had, which is worse than a clean worker but better than no app.
 */
export async function startServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

  const native = Capacitor.isNativePlatform();

  try {
    if (!shouldUseServiceWorker(native, import.meta.env.DEV)) {
      await clearWorkerState();
      return;
    }

    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (shouldReloadOnControllerChange(hadController)) window.location.reload();
    });

    const registration = await navigator.serviceWorker.register('/sw.js', {
      updateViaCache: 'none',
    });

    /* A worker that finishes installing while this page is controlled is a new
       deployment: promote it, which fires `controllerchange` and reloads once. */
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (shouldPromoteWaiting(installing.state, hadController)) promoteWaiting(registration);
      });
    });

    // Ask now rather than waiting for the browser's own timer: an app opened once a
    // day should not discover a week-old deployment.
    await registration.update();

    /* And promote one that was already installed and waiting before this page
       loaded — the state a phone is left in by a deployment it has not navigated
       past yet. */
    if (hadController) promoteWaiting(registration);
  } catch {
    /* Offline, or a worker the platform refused: the app still runs. */
  }
}
