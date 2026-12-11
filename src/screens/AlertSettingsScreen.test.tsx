import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertPreferences, AlertPreferencesInput } from '@/intelligence/alertPreferences';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

const state = vi.hoisted(() => {
  const defaults: AlertPreferences = {
    inApp: true,
    push: false,
    categories: ['weather', 'pest', 'disease', 'crop_stage'],
    consentVersion: 0,
    consentAt: null,
    pushAvailable: false,
  };
  return {
    account: { id: 'account-1', name: 'Farmer' } as { id: string; name: string } | null,
    online: true,
    preferences: defaults,
    status: 'ready' as 'idle' | 'loading' | 'ready' | 'error' | 'offline',
    saving: false,
    saveFailed: false,
    save: vi.fn(async (input: AlertPreferencesInput) => ({
      ...defaults,
      ...input,
      pushAvailable: false,
    })),
    refresh: vi.fn(),
    prompt: vi.fn(),
    /* The phone and the shop this screen reports on. */
    native: true,
    permission: 'granted' as 'granted' | 'denied' | 'prompt' | 'unsupported',
    pushSupported: true,
    credential: { token: 'shop-token', shopId: 'shop-1', shopName: 'Ali Traders' } as {
      token: string;
      shopId: string;
      shopName: string;
    } | null,
    enableShopPush: vi.fn(async (_token: string) => ({
      status: 'registered' as const,
      platform: 'android' as const,
    })),
    registerOk: true,
    registerShopDevice: vi.fn(async (_token: string) => state.registerOk),
  };
});

vi.mock('sonner', () => ({ toast }));
vi.mock('@/session/SessionProvider', () => ({
  useSession: () => ({ account: state.account, prompt: state.prompt }),
}));
vi.mock('@/services/persistence', () => ({ useOnline: () => state.online }));
vi.mock('@/i18n/LocaleProvider', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('@/intelligence/useAlertPreferences', () => ({
  useAlertPreferences: () => ({
    preferences: state.preferences,
    status: state.status,
    saving: state.saving,
    saveFailed: state.saveFailed,
    save: state.save,
    refresh: state.refresh,
  }),
}));
vi.mock('@/shop/ShopApiProvider', () => ({
  useShopApi: () => ({ credential: state.credential }),
}));
vi.mock('@/services/push', () => ({
  pushSupported: () => state.pushSupported,
  enableShopPush: (token: string) => state.enableShopPush(token),
  registerShopDevice: (token: string) => state.registerShopDevice(token),
}));
vi.mock('@/services/permissions', () => ({
  notificationsSupported: () => state.native,
  notificationStatus: async () => state.permission,
  ensureNotifications: async () => ({ name: 'notifications', status: state.permission }),
}));

import { AlertSettingsScreen } from './AlertSettingsScreen';

describe('AlertSettingsScreen', () => {
  beforeEach(() => {
    state.account = { id: 'account-1', name: 'Farmer' };
    state.online = true;
    state.status = 'ready';
    state.saving = false;
    state.saveFailed = false;
    state.preferences = {
      inApp: true,
      push: false,
      categories: ['weather', 'pest', 'disease', 'crop_stage'],
      consentVersion: 0,
      consentAt: null,
      pushAvailable: false,
    };
    state.save = vi.fn(async (input: AlertPreferencesInput) => ({
      ...state.preferences,
      ...input,
      pushAvailable: false,
    }));
    state.refresh = vi.fn();
    state.prompt = vi.fn();
    state.native = true;
    state.permission = 'granted';
    state.pushSupported = true;
    state.credential = { token: 'shop-token', shopId: 'shop-1', shopName: 'Ali Traders' };
    state.enableShopPush = vi.fn(async (_token: string) => ({
      status: 'registered' as const,
      platform: 'android' as const,
    }));
    state.registerOk = true;
    state.registerShopDevice = vi.fn(async (_token: string) => state.registerOk);
    toast.success.mockClear();
    toast.error.mockClear();
  });

  it('shows in-app control and category choices, and no fake push switch', () => {
    render(<AlertSettingsScreen onBack={() => {}} />);

    expect(screen.getByRole('switch', { name: 'alerts.settings.inApp' })).toBeChecked();
    expect(screen.queryByRole('switch', { name: 'alerts.settings.push' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'alerts.settings.weather' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('saves the selected categories with push off', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsScreen onBack={() => {}} />);

    await user.click(screen.getByRole('button', { name: 'alerts.settings.pest' }));
    await user.click(screen.getByRole('button', { name: 'alerts.settings.save' }));

    await waitFor(() =>
      expect(state.save).toHaveBeenCalledWith({
        inApp: true,
        push: false,
        categories: ['weather', 'disease', 'crop_stage'],
        consentVersion: 0,
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('alerts.settings.saved'));
  });

  it('refuses to save an empty category set while in-app alerts are on', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsScreen onBack={() => {}} />);

    for (const category of ['weather', 'pest', 'disease', 'cropStage']) {
      await user.click(screen.getByRole('button', { name: `alerts.settings.${category}` }));
    }
    await user.click(screen.getByRole('button', { name: 'alerts.settings.save' }));

    expect(screen.getByRole('alert')).toHaveTextContent('alerts.settings.emptyCategory');
    expect(state.save).not.toHaveBeenCalled();
  });

  it('shows the offline state and does not offer controls', () => {
    state.online = false;
    state.status = 'offline';
    render(<AlertSettingsScreen onBack={() => {}} />);

    expect(screen.getByText('alerts.offline')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('asks for an account before showing controls', async () => {
    const user = userEvent.setup();
    state.account = null;
    state.status = 'idle';
    render(<AlertSettingsScreen onBack={() => {}} />);

    expect(screen.getByText('alerts.settings.signIn')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'profile.account.signIn' }));
    expect(state.prompt).toHaveBeenCalledWith('session.why.alerts');
  });

  describe('shop messages', () => {
    it('says the build cannot show them, rather than that push is unconfigured', () => {
      state.pushSupported = false;
      render(<AlertSettingsScreen onBack={() => {}} />);

      expect(screen.getByText('alerts.settings.shopPush')).toBeInTheDocument();
      expect(screen.getByText('alerts.settings.shopPushUnavailable')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'alerts.settings.shopPushEnable' }),
      ).not.toBeInTheDocument();
    });

    it('asks the farmer to connect a shop first', () => {
      state.credential = null;
      render(<AlertSettingsScreen onBack={() => {}} />);

      expect(screen.getByText('alerts.settings.shopPushNoShop')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'alerts.settings.shopPushEnable' }),
      ).not.toBeInTheDocument();
    });

    it('turns them on for the connected shop when the farmer presses the button', async () => {
      const user = userEvent.setup();
      state.permission = 'prompt';
      render(<AlertSettingsScreen onBack={() => {}} />);

      await user.click(
        await screen.findByRole('button', { name: 'alerts.settings.shopPushEnable' }),
      );

      await waitFor(() => expect(state.enableShopPush).toHaveBeenCalledWith('shop-token'));
      expect(await screen.findByText('alerts.settings.shopPushOn')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'alerts.settings.shopPushEnable' }),
      ).not.toBeInTheDocument();
    });

    it('reports them as on only after the shop accepted this phone', async () => {
      render(<AlertSettingsScreen onBack={() => {}} />);

      expect(await screen.findByText('alerts.settings.shopPushOn')).toBeInTheDocument();
      expect(state.registerShopDevice).toHaveBeenCalledWith('shop-token');
    });

    it('does not say on when the registration failed, and offers a retry', async () => {
      const user = userEvent.setup();
      state.registerOk = false;
      render(<AlertSettingsScreen onBack={() => {}} />);

      expect(await screen.findByText('alerts.settings.shopPushFailed')).toBeInTheDocument();
      expect(screen.queryByText('alerts.settings.shopPushOn')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'alerts.settings.shopPushRetry' }));

      await waitFor(() => expect(state.enableShopPush).toHaveBeenCalledWith('shop-token'));
      expect(await screen.findByText('alerts.settings.shopPushOn')).toBeInTheDocument();
    });

    it('sends the farmer to the phone settings when notifications are blocked', async () => {
      state.permission = 'denied';
      render(<AlertSettingsScreen onBack={() => {}} />);

      expect(await screen.findByText('alerts.settings.shopPushBlocked')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'alerts.settings.shopPushEnable' }),
      ).not.toBeInTheDocument();
    });
  });
});
