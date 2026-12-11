/**
 * Whether a build can receive push, decided by Firebase's own client file.
 *
 * A phone can only receive push when its application id has a client entry in
 * `android/app/google-services.json`: that file is what lets Firebase start in the
 * app, and its absence is what crash-looped the staging APK in 2026-11
 * (`Default FirebaseApp is not initialized`, thrown on a plugin thread no
 * JavaScript can catch).
 *
 * `src/services/push.ts` asks the bundle for `VITE_PUSH_ENABLED`. Nothing used to
 * set it, so every build — including the production APK that does have a client —
 * reported "this build cannot push" and never registered a device. The answer was
 * therefore "push silently did nothing", not "push is unconfigured".
 *
 * The one source of truth is the client file, read at build time, per application
 * id. A flavour that gains its own Firebase client later starts pushing with no
 * code change, and a flavour without one stays off instead of crashing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Each flavour's application id, as `android/app/build.gradle` declares it. */
export const APP_IDS = {
  dev: 'pk.agrishop.farmer.dev',
  staging: 'pk.agrishop.farmer.staging',
  production: 'pk.agrishop.farmer',
};

/** The package names Firebase has a client for, or none when the file is unreadable. */
export function firebasePackages(root = process.cwd()) {
  const file = join(root, 'android', 'app', 'google-services.json');
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const clients = Array.isArray(parsed.client) ? parsed.client : [];
    return clients
      .map((client) => client?.client_info?.android_client_info?.package_name)
      .filter((name) => typeof name === 'string');
  } catch {
    return [];
  }
}

/** `'1'` when this environment's install can receive push, `'0'` when it cannot. */
export function pushEnabledFor(environment, root = process.cwd()) {
  const id = APP_IDS[environment];
  if (!id) return '0';
  return firebasePackages(root).includes(id) ? '1' : '0';
}
