import { describe, expect, it } from 'vitest';

import {
  clearWorkerState,
  shouldPromoteWaiting,
  shouldReloadOnControllerChange,
  shouldUseServiceWorker,
} from './serviceWorker';

/**
 * The rule these pin: the installed app must never be able to serve a bundle
 * older than the one it was shipped with, and a browser must keep its offline
 * shell. The first is what broke on staging — a new APK kept serving the old
 * bundle because a worker from the previous build answered first.
 */
describe('the service worker and the installed app', () => {
  it('runs no worker in the native shell and keeps one in a built browser', () => {
    expect(shouldUseServiceWorker(true, false)).toBe(false);
    expect(shouldUseServiceWorker(false, false)).toBe(true);
    // A dev server has no `/sw.js` to register; asking for one logs a MIME error.
    expect(shouldUseServiceWorker(false, true)).toBe(false);
  });

  it('reloads only when the page was already controlled', () => {
    // A worker taking over an uncontrolled page is ordinary startup.
    expect(shouldReloadOnControllerChange(false)).toBe(false);
    // A worker replacing one the page was already using is a new deployment.
    expect(shouldReloadOnControllerChange(true)).toBe(true);
  });

  it('promotes an installed worker only when a page was already controlled', () => {
    // A new deployment finishing its install behind a page it controls: take over,
    // which fires the one reload onto the shipped build.
    expect(shouldPromoteWaiting('installed', true)).toBe(true);
    // The first worker of a visit is ordinary startup — promoting it would reload
    // a page that is already correct.
    expect(shouldPromoteWaiting('installed', false)).toBe(false);
    // Anything still downloading is not ready to take anything over.
    expect(shouldPromoteWaiting('installing', true)).toBe(false);
    expect(shouldPromoteWaiting('redundant', true)).toBe(false);
  });

  it('reports nothing to clear when the platform has no worker or caches', async () => {
    await expect(clearWorkerState()).resolves.toEqual({ unregistered: 0, caches: [] });
  });
});
