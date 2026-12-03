/**
 * The phone's permissions, asked for at the moment they are needed.
 *
 * The rule this module exists to enforce is the one Google and Apple both state:
 * a permission is checked when the farmer presses the control that needs it, and
 * requested then — never on launch, where a dialog with no context is the fastest
 * way to be refused forever. A permission the farmer has already refused is not
 * asked again (the system will not show the dialog anyway); the screen says what
 * is off and where to change it.
 *
 * Three permissions are actually used by this app:
 *
 *   · microphone — voice notes in chat and on an order, and the assistant's mic.
 *   · notifications — a dealer's reply and farm alerts outside the app.
 *   · location — "use my current area", in onboarding and in Profile.
 *
 * Camera is not here on purpose: the scan and attachment pickers use the system
 * photo/camera picker, which runs in another app and needs no permission from us.
 *
 * `unsupported` is not `denied`: a browser tab has no local-notification plugin,
 * and a phone with no microphone cannot be fixed in Settings. The UI treats the
 * two differently.
 */

import { Capacitor } from '@capacitor/core';

export type PermissionName = 'microphone' | 'notifications' | 'location';

export type PermissionStatus = 'granted' | 'prompt' | 'denied' | 'unsupported';

export type PermissionCheck = { name: PermissionName; status: PermissionStatus };

function check(name: PermissionName, status: PermissionStatus): PermissionCheck {
  return { name, status };
}

/**
 * What the browser already knows, without showing a dialog.
 *
 * The Permissions API is not complete in every WebView: an unsupported name or a
 * platform that does not implement `query` throws, and "prompt" is the honest
 * answer there — it means "we have to ask to find out".
 */
async function queryWeb(name: 'microphone' | 'geolocation'): Promise<PermissionStatus> {
  if (typeof navigator === 'undefined' || typeof navigator.permissions?.query !== 'function') {
    return 'prompt';
  }
  try {
    const result = await navigator.permissions.query({
      name,
    } as unknown as PermissionDescriptor);
    if (result.state === 'granted') return 'granted';
    if (result.state === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

/** Whether this build can use the microphone at all. */
export function microphoneSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined'
  );
}

/** The microphone's state, without asking. */
export async function microphoneStatus(): Promise<PermissionStatus> {
  if (!microphoneSupported()) return 'unsupported';
  return queryWeb('microphone');
}

/**
 * The microphone, asked for if it has not been decided.
 *
 * `granted` is returned only when the device has actually been opened: a WebView
 * that reports the permission as granted but has no working capture device is
 * still a phone that cannot record, and a caller that assumed otherwise would
 * show a recording bar that never fills.
 */
export async function ensureMicrophone(): Promise<PermissionCheck> {
  const current = await microphoneStatus();
  if (current !== 'prompt') return check('microphone', current);

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return check('microphone', 'granted');
  } catch (failure) {
    const refused =
      failure instanceof DOMException &&
      (failure.name === 'NotAllowedError' || failure.name === 'SecurityError');
    return check('microphone', refused ? 'denied' : 'unsupported');
  }
}

/** Maps Capacitor's permission words onto this module's three. */
function fromNative(state: string): PermissionStatus {
  if (state === 'granted') return 'granted';
  if (state === 'denied') return 'denied';
  return 'prompt';
}

/** Whether this build can post a phone notification. */
export function notificationsSupported(): boolean {
  return Capacitor.isNativePlatform();
}

async function notificationPlugin() {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    return LocalNotifications;
  } catch {
    return null;
  }
}

/** The notification permission's state, without asking. */
export async function notificationStatus(): Promise<PermissionStatus> {
  const notifications = await notificationPlugin();
  if (!notifications) return 'unsupported';
  try {
    const state = await notifications.checkPermissions();
    return fromNative(state.display);
  } catch {
    return 'unsupported';
  }
}

/**
 * Notifications, asked for when the farmer turns them on.
 *
 * Deliberately not called from launch or from a background poll. The settings
 * screen calls it from its own switch, which is the context the dialog needs.
 */
export async function ensureNotifications(): Promise<PermissionCheck> {
  const notifications = await notificationPlugin();
  if (!notifications) return check('notifications', 'unsupported');
  try {
    const current = await notifications.checkPermissions();
    if (current.display === 'granted') return check('notifications', 'granted');
    if (current.display === 'denied') return check('notifications', 'denied');

    const asked = await notifications.requestPermissions();
    return check('notifications', fromNative(asked.display));
  } catch {
    return check('notifications', 'unsupported');
  }
}

/** Whether this build can use the device's own location. */
export function locationSupported(): boolean {
  return typeof navigator !== 'undefined' && 'geolocation' in navigator;
}

/** The location permission's state, without asking. */
export async function locationStatus(): Promise<PermissionStatus> {
  if (!locationSupported()) return 'unsupported';
  return queryWeb('geolocation');
}

/**
 * Location, asked for when the farmer taps "use my current area".
 *
 * A granted permission is confirmed by reading a position, because the caller is
 * about to do exactly that: a denied prompt and a phone with location switched off
 * at the system level both end here, and both need the same next step — search for
 * the area instead — rather than a spinner that never finishes.
 */
export async function ensureLocation(): Promise<PermissionCheck> {
  if (!locationSupported()) return check('location', 'unsupported');

  const current = await queryWeb('geolocation');
  if (current === 'denied') return check('location', 'denied');
  if (current === 'granted') return check('location', 'granted');

  return new Promise<PermissionCheck>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      () => resolve(check('location', 'granted')),
      (failure) =>
        resolve(check('location', failure.code === failure.PERMISSION_DENIED ? 'denied' : 'prompt')),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 5 * 60 * 1000 },
    );
  });
}

/*
 * Kept exported for callers that only care whether the action may proceed. It
 * reads better at a call site than comparing strings, and it is the one place
 * that decides what "may proceed" means.
 */
export function isAllowed(result: PermissionCheck): boolean {
  return result.status === 'granted';
}
