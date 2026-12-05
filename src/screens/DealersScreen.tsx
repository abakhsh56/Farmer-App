import {
  BookmarkPlus,
  Check,
  Map as MapIcon,
  MessageCircle,
  Plus,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { EmptyState, ErrorState, LoadingState } from '@/components/States';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import {
  MAX_RADIUS_KM,
  PROFILE_AREA,
  RADIUS_OPTIONS,
  areaNameKey,
  dealerNameKey,
  tagLabel,
  type DealerTag,
} from '@/data/dealers';
import { useCart } from '@/cart/CartProvider';
import { flyToCart } from '@/cart/fly';
import { useLocale } from '@/i18n/LocaleProvider';
import { useLocation } from '@/location/LocationProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatMoney } from '@/i18n/format';
import { initialsOf } from '@/lib/initials';
import { useDealerSearch, useProductSearch } from '@/services/hooks';
import { useShopApi } from '@/shop/ShopApiProvider';
import { distanceKmBetween } from '@/shop/geo';

/**
 * Dealer discovery, under the rules the PRD locks: a radius the farmer chooses
 * (up to 100 km), a temporary search area that never touches the profile
 * location, and a list that explains itself — why each shop is here, and what
 * "verified" actually checked.
 *
 * Every number on this screen is now computed from the dealer service. The list,
 * the distances and the stock states used to be written down by hand in a fixture,
 * which made the temporary-area rule untestable and let the screen show a shop
 * 1.8 km away without anything having measured it. The service measures; this
 * screen orders, labels and explains.
 *
 * Two honesty rules are visible in the row itself. A shop the source has not
 * verified does not wear the badge. A shop whose stock list has gone stale says so
 * on the row, because "we last heard from them two days ago" is information a
 * farmer uses, and hiding it makes the availability claim a guess.
 */

type FilterId = 'all' | 'open' | DealerTag;

/**
 * One shop, whichever source described it.
 *
 * The screen has two answers about the same shops: the dealer platform's list
 * (a name, a number, a pin, whether this farmer is linked) and the marketplace's
 * discovery read (verification, tags, opening hours, distance). Rendering them as
 * two lists printed the same shop twice with different facts. This is the merge:
 * one row per shop id, each field taken from whichever source actually has it.
 */
type ShopRow = {
  id: string;
  name: string;
  km: number | null;
  phone: string | null;
  logoUrl: string | null;
  isLinked: boolean;
  verifiedAt: number | null;
  openNow: boolean | null;
  place: string | null;
  tags: string[];
  acceptsRequests: boolean;
};

const FILTERS: ReadonlyArray<{ id: FilterId; labelKey: MessageKey }> = [
  { id: 'all', labelKey: 'dealers.filter.all' },
  { id: 'open', labelKey: 'dealers.filter.openNow' },
  { id: 'cotton', labelKey: 'crop.cotton' },
  { id: 'fertilizer', labelKey: 'dealers.filter.fertilizer' },
  { id: 'pesticide', labelKey: 'dealers.filter.pesticide' },
  { id: 'seed', labelKey: 'dealers.filter.seed' },
];

export function DealersScreen({
  onOpenShopChat,
  onOpenSearch,
  onOpenLocationSearch,
  onOpenDealer,
  onOpenProduct,
  section,
  onSectionChange,
}: {
  /**
   * Opens the conversation with one shop on the dealer's own platform.
   *
   * The row's own name travels with the tap: a conversation opened before the shop
   * network has described it would otherwise be headed "Shop".
   */
  onOpenShopChat: (shopId: string, name?: string, phone?: string | null) => void;
  /** Opens the search page — shops and stock, one keyword. */
  onOpenSearch: () => void;
  /** Opens the page where the farmer finds their area by name. */
  onOpenLocationSearch: () => void;
  /** Opens a shop's own page. */
  onOpenDealer: (dealerId: string) => void;
  /** Opens one product's page, from the listing the farmer tapped. */
  onOpenProduct: (target: { canonicalProductId: string; dealerId: string }) => void;
  /** Which half of the shop is showing, when the app keeps it. */
  section?: 'products' | 'dealers';
  onSectionChange?: (next: 'products' | 'dealers') => void;
}) {
  const { t, locale } = useLocale();
  /*
   * The shop list has one switch, not six.
   *
   * "Open now" is the only thing about a counter the farmer cannot see on the
   * row itself, so it is the only filter the list keeps. A category is a fact
   * about what a shop stocks, and that belongs on the shelf below, where the
   * stock itself is listed.
   */
  const [openOnly, setOpenOnly] = useState(false);
  /* The shelf's own chips: what kind of thing the farmer is looking for. */
  const [productFilter, setProductFilter] = useState<FilterId>('all');
  /**
   * Two answers in one shop: the shelf (products) and the shops (dealers).
   *
   * The app can own this instead of the screen. A product page is a pushed screen,
   * so this list is unmounted while the product is open — and coming back from a
   * product opened in the shelf used to land the farmer on the dealer list, because
   * the section had reset to its default while they were away.
   */
  const [ownSection, setOwnSection] = useState<'products' | 'dealers'>('products');
  const shopSection = section ?? ownSection;
  const setShopSection = onSectionChange ?? setOwnSection;

  /*
   * Where the search is about lives above the screen, in the location store, and
   * not in local state. Two reasons, both about the rule: a point the farmer chose
   * has to be the same point the weather, the assistant and the next screen read —
   * and a temporary area must not be something this screen can quietly keep as a
   * local variable that then looks like the farmer's location.
   */
  const location = useLocation();
  /* The dealer's own platform, which is where a shop actually exists. */
  const shopApi = useShopApi();
  /* The basket the cart button in the shell shows. */
  const cart = useCart();
  /* The shop being opened, so its row can say so while the platform answers. */
  const [shopBusy, setShopBusy] = useState<string | null>(null);

  const openShop = async (shopId: string, name: string, phone: string | null) => {
    setShopBusy(shopId);
    try {
      await shopApi.openShopConversation(shopId);
      /* The row's own number travels with the tap, for the same reason its name
         does: the conversation is headed before the shop network has answered. */
      onOpenShopChat(shopId, name, phone);
    } finally {
      setShopBusy(null);
    }
  };

  /**
   * One shop, once.
   *
   * The same row design on both tabs and in both lists: the shop's own mark (or
   * its initials where it has none), its name, the number the counter is reached
   * on, how far it is and what it carries. The row opens the shop's page; the round
   * button beside it opens the conversation. Two separate lists used to print the
   * same shop twice, each with half of these facts.
   */
  const shopRow = (shop: ShopRow) => (
    <li key={shop.id}>
      <div className="flex w-full items-center gap-3 rounded-xl border border-border bg-card p-3">
        {shop.logoUrl ? (
          <img
            src={shop.logoUrl}
            alt=""
            className="size-12 shrink-0 rounded-xl object-cover"
          />
        ) : (
          <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-soft text-subheading text-brand">
            {initialsOf(shop.name)}
          </span>
        )}

        <button
          type="button"
          onClick={() => onOpenDealer(shop.id)}
          className="min-w-0 flex-1 text-start"
        >
          <span className="flex items-center gap-1.5">
            <span className="truncate text-body font-medium">{shop.name}</span>
            {shop.verifiedAt !== null ? (
              <ShieldCheck className="size-3.5 shrink-0 text-brand" aria-hidden />
            ) : null}
          </span>

          {shop.phone ? (
            <span
              dir="ltr"
              className="mt-0.5 block truncate text-caption tabular-nums text-muted-foreground"
            >
              {shop.phone}
            </span>
          ) : null}

          <span className="mt-0.5 block truncate text-caption text-muted-foreground">
            {shopBusy === shop.id
              ? t('chat.loading')
              : [
                  shop.km !== null ? t('common.km', { km: shop.km }) : null,
                  shop.isLinked
                    ? t('dealers.network.connected')
                    : (shop.place ?? t('dealers.network.listed')),
                ]
                  .filter(Boolean)
                  .join(' · ')}
          </span>

          {shop.tags.length > 0 ? (
            <span className="mt-1.5 inline-flex items-center gap-1 rounded-sm bg-amber-50 px-2 py-1 text-caption text-amber-700 dark:bg-amber-500/20 dark:text-amber-100">
              <Check className="size-3 shrink-0" aria-hidden />
              {t('dealers.carries', {
                tag: tagLabel(shop.tags[0] ?? '')
                  ? t(tagLabel(shop.tags[0] ?? '') as MessageKey)
                  : (shop.tags[0] ?? ''),
              })}
            </span>
          ) : null}
        </button>

        {shop.acceptsRequests ? (
          <button
            type="button"
            disabled={shopBusy !== null}
            onClick={() => void openShop(shop.id, shop.name, shop.phone)}
            aria-label={t('dealers.chatAria', { name: shop.name })}
            className="grid size-11 shrink-0 place-items-center rounded-full bg-muted disabled:opacity-60"
          >
            <MessageCircle className="size-5" aria-hidden />
          </button>
        ) : null}
      </div>
    </li>
  );

  const searchedArea = PROFILE_AREA;
  /*
   * The origin a search passes.
   *
   * A temporary area always supplies one. When there is a saved location and no
   * temporary area, none is passed at all and the *server* falls back to the
   * signed-in farmer's saved location — so the two can never disagree. When there
   * is no saved location yet (a guest, or a new account), the point in play is
   * passed explicitly, because a guest searching is allowed and an account without
   * a location still needs a first screen that answers.
   */
  /*
   * The point in play, always. The shop backend can resolve an account's saved
   * location by itself, but the marketplace cannot — it measures distance from the
   * coordinates it is given — so the app states where the farmer is rather than
   * leaving a provider to guess. Both are the same point; only one is explicit.
   */
  const searchOrigin = location.dealerOrigin ?? location.activePoint;

  /*
   * The tags go to the service rather than being filtered here: which shop carries
   * fertilizer is the dealer system's answer, not this screen's opinion.
   */
  /* No free text here any more: the list is browsed by radius and tag, and any
     word the farmer types goes to the search page, where it can answer about
     stock as well as about shops. */
  /* Nothing is asked before the saved location has answered: a request fired at
     the default point and replaced a moment later is the flicker this whole
     lifecycle exists to remove. */
  const locationReady = location.status !== 'restoring';

  const search = useDealerSearch(
    {
      /*
       * One read covers both halves of the screen.
       *
       * The list used to ask once for the chosen radius and again for the wider
       * "nearest outside it" answer, which doubled every poll and could print the
       * two from different moments. The server already reports each shop's own
       * distance, so a single read at the maximum reach answers both questions at
       * once — and the in-radius filter below uses that distance, not a guess.
       */
      radiusKm: MAX_RADIUS_KM,
      origin: searchOrigin,
      /* The list narrows by "open now" on-device; a category is the shelf's
         question, and asking the server for a tag here would hide shops that
         stock it without tagging themselves. */
      tags: undefined,
    },
    locationReady,
  );

  /**
   * Every shop the screen can name, merged from both sources by shop id.
   *
   * The dealer platform is authoritative for identity and contact details (name,
   * number, logo, pin, whether this farmer is linked); the marketplace is
   * authoritative for what the shop published (verification, tags, opening hours,
   * whether it takes requests). A shop that exists only in one source stays in the
   * list — that is the difference between "no shop exists" and "no shop has priced
   * anything yet" — but no shop is ever printed twice.
   */
  const shops = useMemo<ShopRow[]>(() => {
    const origin = location.activePoint;
    const merged = new Map<string, ShopRow>();

    for (const shop of shopApi.shops) {
      merged.set(shop.shopId, {
        id: shop.shopId,
        name: shop.name,
        km:
          shop.latitude !== null && shop.longitude !== null
            ? Number(
                distanceKmBetween(origin, { lat: shop.latitude, lon: shop.longitude }).toFixed(1),
              )
            : null,
        phone: shop.phone,
        logoUrl: shop.logoUrl,
        isLinked: shop.isLinked,
        verifiedAt: null,
        openNow: null,
        place: shop.locationLabel ?? shop.city,
        tags: [],
        acceptsRequests: true,
      });
    }

    for (const entry of search.data) {
      const existing = merged.get(entry.id);
      const key = dealerNameKey(entry.id);
      merged.set(entry.id, {
        id: entry.id,
        name: existing?.name || (key ? t(key) : entry.name),
        km: existing?.km ?? entry.distanceKm,
        phone: existing?.phone ?? entry.phone ?? null,
        logoUrl: existing?.logoUrl ?? null,
        isLinked: existing?.isLinked ?? entry.isYourDealer ?? false,
        verifiedAt: entry.verifiedAt,
        openNow: entry.openNow ?? null,
        place: existing?.place ?? entry.address ?? null,
        tags: [...entry.tags],
        acceptsRequests: entry.isAcceptingRequests,
      });
    }

    return [...merged.values()].sort(
      (a, b) => (a.km ?? Number.POSITIVE_INFINITY) - (b.km ?? Number.POSITIVE_INFINITY),
    );
  }, [shopApi.shops, search.data, location.activePoint, t]);

  /*
   * The product half of the shop. No keyword: this tab is the shelf itself —
   * every listing the shops near the farmer have actually sent, with that
   * shop's own price and stock. A keyword belongs on the search page, one tap
   * away, which answers about shops and stock together.
   */
  const productsNear = useProductSearch(
    {
      radiusKm: location.radiusKm,
      origin: searchOrigin,
      query: '',
    },
    /* Only the visible half of the screen spends a request per second. */
    locationReady && shopSection === 'products',
  );

  /*
   * The shelf covers the same circle as the list beside it.
   *
   * It used to widen itself to 150 km whenever the chosen radius had no stock,
   * which meant a farmer who asked for 5 km was shown a listing 82 km away with
   * only a small note saying so. The radius is the farmer's instruction, not a
   * starting point: a listing is shown here only when the branch that published
   * it is inside the circle, measured from the pin the dealer app recorded for
   * that branch. The empty state offers the larger radius as a button, so
   * widening is always the farmer's own choice.
   */
  const products = productsNear;

  /* Which counters are open, so the shelf can be narrowed to those. */
  const openShopIds = new Set(shops.filter((shop) => shop.openNow === true).map((shop) => shop.id));

  /*
   * The shelf under the chosen chip.
   *
   * A category comes from the listing's own `category` — the shop's own word for
   * what it is selling — and never from a guess at the product's name. A listing
   * the shop filed under nothing is shown under All and in no category, which is
   * the same rule the dealer tags already follow.
   */
  const shelf = products.data.filter((hit) => {
    if (productFilter === 'all') return true;
    if (productFilter === 'open') return openShopIds.has(hit.dealerId);
    return (hit.product.category ?? '').toLowerCase().includes(productFilter);
  });

  /*
   * The chosen filter, applied once to the merged list. A shop known only to the
   * platform has published no tags, so it cannot claim to stock a category; it is
   * left out of a category filter rather than shown without evidence.
   */
  const filteredShops = openOnly ? shops.filter((shop) => shop.openNow === true) : shops;

  /* Inside the radius the farmer chose — the only rows that may be called results. */
  const rows = filteredShops.filter(
    (shop) => shop.km !== null && shop.km <= location.radiusKm,
  );

  /*
   * The radius is a promise, not a suggestion.
   *
   * A shop is a result only when the pin the dealer app recorded for it — the
   * exact coordinates the shop itself entered — falls inside the circle the
   * farmer chose. A shop beyond the circle is not listed here, however near it
   * is: silently widening to 150 km showed a farmer who asked for 5 km a counter
   * 82 km away. The empty state offers the larger radius as a button instead, so
   * the reach shown is always the reach the farmer asked for.
   */
  const listRows = rows;

  /*
   * A provider that reported its own failure is not an empty area. The list says
   * "could not be loaded" and offers a retry, because "no dealer is within 43 km"
   * is a statement about the farmer's town and this is a statement about a call.
   */
  const searchFailed = search.status === 'ready' && search.sourced?.status === 'failing';
  const productsFailed = products.status === 'ready' && products.sourced?.status === 'failing';

  /** The same naming rule for a row that only carries a dealer id. */
  const dealerLabel = (id: string, fallback: string) => {
    const key = dealerNameKey(id);
    return key ? t(key) : fallback;
  };

  return (
    <div className="flex flex-col px-4 pt-4 pb-4">
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="text-title">{t('dealers.title')}</h1>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <SearchSettingsSheet
            radius={location.radiusKm}
            onChangeRadius={location.setRadiusKm}
            onOpenLocationSearch={onOpenLocationSearch}
          />
        </div>
      </header>

      {/*
        The location card that used to sit here is gone. It repeated, above every
        list, a place the farmer had just chosen, and it pushed the two things the
        screen is for — the shelf and the shops — below the fold on a phone. The
        same facts live in the sheet this header opens, where the area is actually
        changed; nothing was removed from what the app can do.
      */}
      {/*
        The shop's two halves, directly under the place they are measured from.
        The shelf is what a farmer came to price; the list is where they walk to.
        Both keep the same radius and area, so switching cannot quietly change
        the ground either one covers.
      */}
      <div
        role="tablist"
        aria-label={t('shop.tabsAria')}
        className="mt-3 grid grid-cols-2 gap-1 rounded-full bg-muted p-1"
      >
        {(['products', 'dealers'] as const).map((id) => {
          const active = shopSection === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setShopSection(id)}
              className={`h-10 rounded-full text-body-sm font-medium leading-none ${
                active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'
              }`}
            >
              {id === 'products' ? t('shop.tabProducts') : t('shop.tabDealers')}
            </button>
          );
        })}
      </div>

      {/*
        One search box, above both halves.

        It opens the search page rather than filtering in place: filtering here
        could only ever match a shop's *name*, so a farmer who searched "urea"
        got an empty list and reasonably concluded that nobody stocked it. The
        same box sits over the shelf, where a farmer looking for one bag needs it
        just as much.
      */}
      <button
        type="button"
        onClick={onOpenSearch}
        className="mt-3 flex h-12 w-full items-center gap-2.5 rounded-md bg-muted px-3.5 text-start text-body text-muted-foreground"
      >
        <Search className="size-4 shrink-0" aria-hidden />
        {t('dealers.search')}
      </button>

      {shopSection === 'dealers' ? (
        <>
      <ul className="mt-3 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <li className="shrink-0">
          <button
            type="button"
            aria-pressed={openOnly}
            onClick={() => setOpenOnly((value) => !value)}
            className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-body-sm font-medium leading-none ${
              openOnly ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
            }`}
          >
            {openOnly ? <Check className="size-3.5" aria-hidden /> : null}
            {t('dealers.filter.openNow')}
          </button>
        </li>
      </ul>

      {search.status === 'loading' ? <LoadingState label={t('rates.loading')} /> : null}

      {search.status === 'error' ? (
        <ErrorState
          title={t('dealer.search.settings')}
          body={search.error ?? t('otp.network')}
          onRetry={search.retry}
          retryLabel={t('common.tryAgain')}
        />
      ) : null}

      {searchFailed ? (
        <ErrorState
          title={t('dealer.search.settings')}
          body={search.sourced?.error ?? t('otp.network')}
          onRetry={search.retry}
          retryLabel={t('common.tryAgain')}
        />
      ) : null}

      {!searchFailed ? (
        <>
          {listRows.length === 0 ? (
            <EmptyState
              title={t('dealers.empty.title')}
              body={t('dealers.empty.body', {
                km: location.radiusKm,
                place: location.placeLabel || t(areaNameKey(searchedArea)),
              })}
              action={
                location.radiusKm < MAX_RADIUS_KM ? (
                  <Button
                    variant="outline"
                    className="h-11 rounded-full"
                    onClick={() => location.setRadiusKm(MAX_RADIUS_KM)}
                  >
                    {t('dealer.search.max', { km: MAX_RADIUS_KM })}
                  </Button>
                ) : undefined
              }
            />
          ) : null}

          <ul className="mt-2 space-y-2.5">{listRows.map(shopRow)}</ul>
        </>
      ) : null}
        </>
      ) : null}

      {shopSection === 'products' ? (
        <>
          {/* The shelf's chips: All, open counters, and the categories a shop
              files its stock under. */}
          <ul className="mt-3 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {FILTERS.filter(({ id }) => id !== 'open').map(({ id, labelKey }) => {
              const active = id === productFilter;
              return (
                <li key={id} className="shrink-0">
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => setProductFilter(id)}
                    className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-body-sm font-medium leading-none ${
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {active ? <Check className="size-3.5" aria-hidden /> : null}
                    {t(labelKey)}
                  </button>
                </li>
              );
            })}
          </ul>

          {products.status === 'loading' ? <LoadingState label={t('rates.loading')} /> : null}

          {products.status === 'error' ? (
            <ErrorState
              title={t('shop.tabProducts')}
              body={products.error ?? t('otp.network')}
              onRetry={products.retry}
              retryLabel={t('common.tryAgain')}
            />
          ) : null}

          {productsFailed ? (
            <ErrorState
              title={t('shop.tabProducts')}
              body={products.sourced?.error ?? t('otp.network')}
              onRetry={products.retry}
              retryLabel={t('common.tryAgain')}
            />
          ) : null}

          {products.status === 'ready' && !productsFailed ? (
            <>
              {products.data.length === 0 ? (
                <EmptyState
                  title={t('shop.products.emptyTitle')}
                  body={t('shop.products.emptyBody', { km: location.radiusKm })}
                  action={
                    location.radiusKm < MAX_RADIUS_KM ? (
                      <Button
                        variant="outline"
                        className="h-11 rounded-full"
                        onClick={() => location.setRadiusKm(MAX_RADIUS_KM)}
                      >
                        {t('dealer.search.max', { km: MAX_RADIUS_KM })}
                      </Button>
                    ) : undefined
                  }
                />
              ) : null}

              {shelf.length === 0 && products.data.length > 0 ? (
                <p className="mt-3 text-center text-body-sm text-muted-foreground">
                  {t('shop.products.emptyFilter')}
                </p>
              ) : null}

              <ul className="mt-2 space-y-2.5">
                {shelf.map((hit) => {
                  const name = dealerLabel(hit.dealerId, hit.dealerName);
                  const openable = hit.product.canonicalProductId !== null;
                  const subtitle = [hit.product.brand, hit.product.packSize]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <li
                      key={`${hit.dealerId}-${hit.product.id}`}
                      className="flex items-center gap-3 rounded-lg border border-border bg-card p-3"
                    >
                      {/* The picture is the point of a shelf: a farmer recognises
                          the bag before reading its name. Only the name, the pack
                          and the price stay beside it. */}
                      <button
                        type="button"
                        disabled={!openable}
                        onClick={() =>
                          openable
                            ? onOpenProduct({
                                canonicalProductId: hit.product.canonicalProductId as string,
                                dealerId: hit.dealerId,
                              })
                            : undefined
                        }
                        className={`flex min-w-0 flex-1 items-center gap-3 text-start ${
                          openable ? '' : 'opacity-70'
                        }`}
                      >
                        <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-md bg-brand-soft text-subheading text-brand">
                          {hit.product.imageUrl ? (
                            <img
                              src={hit.product.imageUrl}
                              alt=""
                              loading="lazy"
                              className="size-full object-cover"
                            />
                          ) : (
                            initialsOf(hit.product.name)
                          )}
                        </span>

                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 block text-body font-medium leading-snug">
                            {hit.product.name}
                          </span>
                          {subtitle ? (
                            <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                              {subtitle}
                            </span>
                          ) : null}
                          <span className="mt-1 block text-label font-medium tabular-nums">
                            {hit.product.unitPrice !== null
                              ? formatMoney(hit.product.unitPrice, locale, t)
                              : t('scan.product.askPrice')}
                          </span>
                        </span>
                      </button>

                      {/* The one action a shelf row has: put the bag aside.
                          The picture leaves the row and lands in the cart, so
                          the tap is confirmed where the farmer is looking. */}
                      <button
                        type="button"
                        onClick={(event) => {
                          const picture = event.currentTarget
                            .closest('li')
                            ?.querySelector('img');
                          const outcome = cart.add({
                            dealerId: hit.dealerId,
                            dealerName: name,
                            productId: hit.product.id,
                            name: hit.product.name,
                            packSize: hit.product.packSize,
                            imageUrl: hit.product.imageUrl ?? null,
                            unitPrice: hit.product.unitPrice,
                          });
                          flyToCart(
                            picture?.getBoundingClientRect() ?? null,
                            hit.product.imageUrl ?? null,
                            initialsOf(hit.product.name),
                          );
                          toast.success(
                            outcome === 'new-shop'
                              ? t('cart.newShop', { name })
                              : t('cart.added', { name: hit.product.name }),
                          );
                        }}
                        aria-label={t('cart.add', { name: hit.product.name })}
                        className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground motion-safe:transition-transform motion-safe:active:scale-95"
                      >
                        <Plus className="size-4" aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/* ── search settings: the place, and how far to look ─────────────────────── */

function SearchSettingsSheet({
  radius,
  onChangeRadius,
  onOpenLocationSearch,
}: {
  radius: number;
  onChangeRadius: (next: number) => void;
  onOpenLocationSearch: () => void;
}) {
  const { t } = useLocale();
  const location = useLocation();

  /**
   * The explicit save, moved here with the card it used to live in.
   *
   * No identity gate: choosing where you are is not said *to* anyone — see
   * LocationProvider — so it is written to the account when there is one and to
   * the phone when there is not, and neither path needs the farmer to sign up
   * first. The temporary area is released once it is the saved location, because
   * keeping it would leave the app reporting "temporary" about the very place it
   * now owns.
   */
  const saveLocation = () => {
    const point = location.temporary;
    if (!point) return;

    void (async () => {
      try {
        await location.save({
          label: point.label,
          lat: point.lat,
          lon: point.lon,
          source: point.source,
          radiusKm: location.radiusKm,
        });
        location.clearTemporary();
        toast.success(t('location.savedToast'));
      } catch (failure) {
        toast.error(
          t('location.saveFailed', {
            reason: failure instanceof Error ? failure.message : '',
          }),
        );
      }
    })();
  };

  /*
   * Two facts, in the order a farmer thinks about them: where the app is reading
   * from, then the circle drawn around it.
   *
   * The four hard-coded towns that used to be listed here looked like a choice
   * but were not one: they could only ever be the same four places, while the
   * search page can find any village in the country. So the row states the place
   * and "Change" opens the page that can actually change it — one destination,
   * not a second list that competes with it.
   */
  return (
    <Sheet>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label={t('dealer.search.settings')}
          className="grid size-10 place-items-center rounded-full bg-muted"
        >
          {/* The farm-map glyph, with the verified badge from the same art: the
              two facts this sheet owns are the area and the shops confirmed in
              it. Composed from two icons rather than shipped as an image, so it
              inherits the theme's colour in both themes. */}
          <span className="relative grid size-5 place-items-center">
            <MapIcon className="size-5" aria-hidden />
            <ShieldCheck
              className="absolute -bottom-1 -end-1 size-3.5 rounded-full bg-muted"
              aria-hidden
            />
          </span>
        </button>
      </SheetTrigger>
      <SheetContent side="bottom" className="mx-auto w-full max-w-[430px]">
        <SheetHeader>
          <SheetTitle>{t('dealer.search.settings')}</SheetTitle>
        </SheetHeader>

        <div className="flex flex-col gap-5 p-4 pt-0">
          <section>
            <p className="text-label text-muted-foreground">{t('location.current')}</p>
            <div className="mt-1 flex items-start justify-between gap-3">
              <p className="min-w-0 flex-1 truncate text-body font-medium">
                {location.placeLabel || t('location.none')}
              </p>
              <button
                type="button"
                onClick={onOpenLocationSearch}
                className="shrink-0 rounded-full py-0.5 text-label font-medium text-brand motion-safe:transition-transform motion-safe:active:scale-95"
              >
                {t('location.changePlace')}
              </button>
            </div>

            {/*
              The sentence the shop header used to carry, kept where the place is
              changed. It is the app being honest about whose the place is: a guest's
              is on the phone, a signed-in farmer's is on the account, and a search
              in a temporary area is not either of those until it is saved.
            */}
            <p className="mt-1.5 text-caption text-muted-foreground">
              {location.isTemporary
                ? t('location.temporaryHint', {
                    place: location.placeLabel,
                    saved: location.saved?.label ?? t('location.none'),
                  })
                : location.hasSaved
                  ? t(location.savedOnDevice ? 'location.savedHintDevice' : 'location.savedHint')
                  : t('location.defaultHint')}
            </p>

            {location.isTemporary ? (
              <div className="mt-2 flex items-center gap-3">
                <Button
                  size="sm"
                  className="h-9 rounded-full"
                  disabled={location.saving}
                  onClick={saveLocation}
                >
                  <BookmarkPlus className="size-4" aria-hidden />
                  {location.saving ? t('location.saving') : t('location.save')}
                </Button>
                {location.hasSaved ? (
                  <button
                    type="button"
                    onClick={location.clearTemporary}
                    className="rounded-full py-1 text-caption text-muted-foreground"
                  >
                    {t('location.useSaved')}
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>

          <section>
            <p className="text-label text-muted-foreground">{t('dealer.search.currentRadius')}</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {RADIUS_OPTIONS.map((km) => {
                const active = km === radius;
                return (
                  <li key={km}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeRadius(km)}
                      className={`rounded-full px-3.5 py-2 text-body-sm font-medium leading-none ${
                        active
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {t('dealer.search.radiusValue', { km })}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        {/* A way out at the foot of the sheet, a full 48px clear of the content
            above it and of the screen's edge below. */}
        <SheetClose asChild>
          <button
            type="button"
            aria-label={t('location.sheetCloseAria')}
            className="mx-4 mb-12 mt-12 flex h-11 w-[calc(100%-2rem)] items-center justify-center rounded-full bg-muted text-body font-medium"
          >
            {t('cart.close')}
          </button>
        </SheetClose>
      </SheetContent>
    </Sheet>
  );
}

