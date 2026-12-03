import { Capacitor } from '@capacitor/core';
import type { AlertRow } from '@/intelligence/alerts';

/**
 * A notification for every update that arrives, kept until the farmer reads it.
 *
 * The server alerts are the source of truth; this only mirrors a *new* one onto the
 * phone's notification shade, so an update reaches a farmer with the app closed. It
 * deliberately does not delete anything: a notification that is still in the list is
 * still true, and the same alert is never posted twice — the ids seen on this device
 * are kept, not just the ones seen in this session.
 *
 * Best effort, always: a phone that refuses notifications simply reads the app.
 */
const SEEN_KEY = 'agri-shop.alerts-notified';
const MAX_SEEN = 200;

function seenIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SEEN_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function rememberSeen(ids: Set<string>): void {
  try {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify([...ids].slice(-MAX_SEEN)));
  } catch {
    /* A full storage quota costs a duplicate notification, never the alert itself. */
  }
}

/** A stable, positive 31-bit id: the plugin rejects anything else. */
function numericId(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.max(1, Math.abs(hash) % 2_000_000_000);
}

export async function notifyNewAlerts(alerts: AlertRow[]): Promise<void> {
  if (!Capacitor.isNativePlatform() || alerts.length === 0) return;

  const seen = seenIds();
  const fresh = alerts.filter((alert) => !alert.isRead && !seen.has(alert.notificationId));
  if (fresh.length === 0) return;

  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');

    /*
     * Read, never asked here. A notification prompt that appears because a feed
     * refreshed has no context and is how an app gets refused for good; the farmer
     * turns this on themselves in Alert settings, through `ensureNotifications`.
     * Until then the alert is still in the app, which is where they are looking.
     */
    const permission = await LocalNotifications.checkPermissions();
    if (permission.display !== 'granted') return;

    await LocalNotifications.createChannel({
      id: 'farmer-alerts',
      name: 'Farm alerts',
      description: 'Weather, pest and price updates',
      importance: 4,
      vibration: true,
    });

    await LocalNotifications.schedule({
      notifications: fresh.slice(0, 3).map((alert) => ({
        id: numericId(alert.notificationId),
        title: alert.sourceLabel ?? 'Farmer',
        body: alert.title,
        channelId: 'farmer-alerts',
        extra: { notificationId: alert.notificationId },
      })),
    });

    for (const alert of fresh) seen.add(alert.notificationId);
    rememberSeen(seen);
  } catch {
    /* No plugin, no permission, no channel: the in-app list still has it. */
  }
}
