import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Push, against a fake platform.
 *
 * The two bugs this covers are both invisible in a browser: a build that never set
 * `VITE_PUSH_ENABLED` therefore never registered a device, and a push that arrived
 * with the app open was never drawn. Neither throws, so only a test can hold them.
 */

const native = vi.hoisted(() => ({ platform: 'android' as 'android' | 'ios' | null }));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => native.platform !== null,
    getPlatform: () => native.platform ?? 'web',
  },
}));

const push = vi.hoisted(() => ({
  permission: { receive: 'granted' as string },
  token: 'fcm-token-1' as string | null,
  registerError: false,
  listeners: new Map<string, (payload: unknown) => void>(),
  removed: 0,
  channels: [] as Array<{ id: string }>,
}));

vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    checkPermissions: async () => push.permission,
    /* The system dialog, answered with Allow — which is what the press is for. */
    requestPermissions: async () => {
      push.permission = { receive: 'granted' };
      return push.permission;
    },
    createChannel: async (channel: { id: string }) => {
      push.channels.push(channel);
    },
    addListener: async (event: string, handler: (payload: unknown) => void) => {
      push.listeners.set(event, handler);
      return {
        remove: async () => {
          push.listeners.delete(event);
          push.removed += 1;
        },
      };
    },
    register: async () => {
      const event = push.registerError ? 'registrationError' : 'registration';
      const handler = push.listeners.get(event);
      setTimeout(() => handler?.(push.registerError ? undefined : { value: push.token }), 0);
    },
  },
}));

const local = vi.hoisted(() => ({
  permission: { display: 'granted' as string },
  scheduled: [] as Array<{ title: string; body: string; channelId: string }>,
}));

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: async () => local.permission,
    schedule: async ({ notifications }: { notifications: typeof local.scheduled }) => {
      local.scheduled.push(...notifications);
    },
  },
}));

const shop = vi.hoisted(() => ({ calls: [] as unknown[][], ok: true }));

vi.mock('@/shop/api/client', () => ({
  farmerRegisterDevice: (...args: unknown[]) => {
    shop.calls.push(args);
    return Promise.resolve({ ok: shop.ok, value: null });
  },
}));

vi.mock('./config', () => ({ serviceConfig: { supabase: { configured: false } } }));
vi.mock('./supabaseClient', () => ({ getSupabaseClient: async () => null }));

import {
  enableShopPush,
  onPushReceived,
  pushSupported,
  registerShopDevice,
  showShopNotification,
} from './push';

beforeEach(() => {
  native.platform = 'android';
  push.permission = { receive: 'granted' };
  push.token = 'fcm-token-1';
  push.registerError = false;
  push.listeners.clear();
  push.removed = 0;
  push.channels = [];
  local.permission = { display: 'granted' };
  local.scheduled = [];
  shop.calls = [];
  shop.ok = true;
  vi.stubEnv('VITE_PUSH_ENABLED', '1');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('whether this install can push', () => {
  it('is off in a browser tab, which has no native notification path', () => {
    native.platform = null;
    expect(pushSupported()).toBe(false);
  });

  it('is off when the build carries no Firebase client', () => {
    vi.stubEnv('VITE_PUSH_ENABLED', '0');
    expect(pushSupported()).toBe(false);
  });

  it('is on for the install the build enabled', () => {
    expect(pushSupported()).toBe(true);
  });
});

describe('registering the phone with the shop', () => {
  it('sends the token and the platform once permission is granted', async () => {
    await expect(registerShopDevice('shop-token')).resolves.toBe(true);

    expect(shop.calls).toEqual([['shop-token', 'fcm-token-1', 'android']]);
    expect(push.channels.map((channel) => channel.id)).toContain('agrishop');
  });

  it('sends nothing while the permission is still a prompt', async () => {
    push.permission = { receive: 'prompt' };

    await expect(registerShopDevice('shop-token')).resolves.toBe(false);
    expect(shop.calls).toEqual([]);
  });

  it('sends nothing when the platform gives no token', async () => {
    push.registerError = true;

    await expect(registerShopDevice('shop-token')).resolves.toBe(false);
    expect(shop.calls).toEqual([]);
  });

  it('sends nothing for a phone with no shop connection', async () => {
    await expect(registerShopDevice('')).resolves.toBe(false);
    expect(shop.calls).toEqual([]);
  });

  it('leaves no registration listener behind for the next token', async () => {
    await registerShopDevice('shop-token');

    expect(push.removed).toBe(2);
    expect(push.listeners.size).toBe(0);
  });
});

describe('turning shop messages on from the settings screen', () => {
  it('asks for the permission at the press, then registers the phone', async () => {
    push.permission = { receive: 'prompt' };

    await expect(enableShopPush('shop-token')).resolves.toEqual({
      status: 'registered',
      platform: 'android',
    });
    expect(shop.calls).toEqual([['shop-token', 'fcm-token-1', 'android']]);
  });

  it('reports a refusal instead of pretending it worked', async () => {
    push.permission = { receive: 'denied' };

    await expect(enableShopPush('shop-token')).resolves.toEqual({ status: 'denied' });
    expect(shop.calls).toEqual([]);
  });

  it('does nothing for a phone with no shop connection', async () => {
    await expect(enableShopPush('')).resolves.toEqual({ status: 'unavailable' });
    expect(shop.calls).toEqual([]);
  });
});

describe('a push that arrives with the app open', () => {
  it('is drawn on the shop channel', async () => {
    await expect(showShopNotification('New message', 'The shop replied')).resolves.toBe(true);

    expect(local.scheduled).toHaveLength(1);
    expect(local.scheduled[0]).toMatchObject({
      title: 'New message',
      body: 'The shop replied',
      channelId: 'agrishop',
    });
  });

  it('is not drawn when the farmer blocked notifications', async () => {
    local.permission = { display: 'denied' };

    await expect(showShopNotification('New message', 'The shop replied')).resolves.toBe(false);
    expect(local.scheduled).toEqual([]);
  });

  it('is forwarded to the app so it can react to it', async () => {
    const seen: Array<{ title: string; body: string; data: Record<string, unknown> }> = [];
    const detach = await onPushReceived((message) => seen.push(message));

    push.listeners.get('pushNotificationReceived')?.({
      title: 'New message',
      body: 'The shop replied',
      data: { route: '/' },
    });

    expect(seen).toEqual([{ title: 'New message', body: 'The shop replied', data: { route: '/' } }]);
    detach();
    expect(push.listeners.size).toBe(0);
  });
});
