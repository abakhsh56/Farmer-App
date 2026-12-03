import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DealersScreen } from '@/screens/DealersScreen';

/**
 * The radius is the farmer's instruction.
 *
 * A branch is shown only when the pin the dealer app recorded for it falls inside
 * the circle the farmer chose — and the shelf beside it asks for that same circle
 * rather than widening itself. The two branches here are real dev records: the DG
 * Khan branch shares the farmer's own coordinates (0.0 km) and Auto Shop Staging
 * sits 82 km away.
 */

const state = vi.hoisted(() => ({
  dealerArgs: [] as Array<{ radiusKm: number }>,
  productArgs: [] as Array<{ radiusKm: number }>,
}));

const setRadiusKm = vi.fn();

vi.mock('@/i18n/LocaleProvider', () => ({
  useLocale: () => ({
    locale: 'en',
    t: (key: string) => key,
  }),
}));

vi.mock('@/location/LocationProvider', () => ({
  useLocation: () => ({
    status: 'ready',
    activePoint: { lat: 30.0321374, lon: 70.6401114 },
    dealerOrigin: null,
    radiusKm: 5,
    setRadiusKm,
    placeLabel: 'Dera Ghazi Khan',
    saved: {
      label: 'Dera Ghazi Khan',
      lat: 30.0321374,
      lon: 70.6401114,
      source: 'profile_entry',
      setAt: null,
      radiusKm: 5,
    },
    saving: false,
    save: vi.fn(),
    temporary: null,
    clearTemporary: vi.fn(),
    isTemporary: false,
    hasSaved: true,
    savedOnDevice: false,
  }),
}));

vi.mock('@/shop/ShopApiProvider', () => ({
  useShopApi: () => ({
    shops: [
      {
        shopId: 'dghkhan',
        name: 'DG Khan branch',
        city: 'Dera Ghazi Khan',
        locationLabel: null,
        phone: null,
        logoUrl: null,
        latitude: 30.0321374,
        longitude: 70.6401114,
        isLinked: true,
      },
      {
        shopId: 'autoshop',
        name: 'Auto Shop Staging',
        city: 'Alipur',
        locationLabel: null,
        phone: null,
        logoUrl: null,
        latitude: 30.1978,
        longitude: 71.472,
        isLinked: false,
      },
    ],
    openShopConversation: vi.fn(async () => true),
  }),
}));

vi.mock('@/services/hooks', () => ({
  useDealerSearch: (args: { radiusKm: number }) => {
    state.dealerArgs.push(args);
    return { status: 'ready', data: [], sourced: { status: 'ok' }, error: null, retry: vi.fn() };
  },
  useProductSearch: (args: { radiusKm: number }) => {
    state.productArgs.push(args);
    return { status: 'ready', data: [], sourced: { status: 'ok' }, error: null, retry: vi.fn() };
  },
}));

const screenProps = {
  onOpenChat: vi.fn(),
  onOpenShopChat: vi.fn(),
  onOpenSearch: vi.fn(),
  onOpenLocationSearch: vi.fn(),
  onOpenDealer: vi.fn(),
  onOpenProduct: vi.fn(),
};

describe('DealersScreen — the chosen radius', () => {
  it('lists the branch whose dealer pin is inside the radius, and not the one outside it', async () => {
    render(<DealersScreen {...screenProps} section="dealers" onSectionChange={vi.fn()} />);

    expect(await screen.findByText('DG Khan branch')).toBeTruthy();
    expect(screen.queryByText('Auto Shop Staging')).toBeNull();
  });

  it('asks the shelf for the farmer’s own radius, never a wider one', () => {
    render(<DealersScreen {...screenProps} section="products" onSectionChange={vi.fn()} />);

    expect(state.productArgs.length).toBeGreaterThan(0);
    expect(state.productArgs.every((args) => args.radiusKm === 5)).toBe(true);
  });
});
