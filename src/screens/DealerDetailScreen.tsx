import {
  ChevronLeft,
  Clock,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  Plus,
  ShieldCheck,
  ShoppingBag,
  TriangleAlert,
} from 'lucide-react';
import { useState } from 'react';
import { useCart } from '@/cart/CartProvider';
import { flyToCart } from '@/cart/fly';
import { useImageViewer } from '@/components/ImageViewer';
import { toast } from 'sonner';
import { SectionLabel } from '@/components/SectionLabel';
import { EmptyState, ErrorState, LoadingState } from '@/components/States';
import { Button } from '@/components/ui/button';
import { closingHour, dealerNameKey, tagLabel } from '@/data/dealers';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatDay, formatMoney, formatNumber, formatRelativeTime } from '@/i18n/format';
import { initialsOf } from '@/lib/initials';
import { useLocation } from '@/location/LocationProvider';
import { useDealer, useDealerProducts } from '@/services/hooks';
import { useSession } from '@/session/SessionProvider';
import { useVisits } from '@/visits/VisitProvider';
import { ShopQrCard } from '@/shop/ShopQrCard';
import { useShopApi } from '@/shop/ShopApiProvider';
import { distanceKmBetween } from '@/shop/geo';
import type { ShopSummary } from '@/shop/api/types';
import type { GeoPoint } from '@/services/types';

/** The distance from the farmer to a shop the platform knows, or 0 when it has no pin. */
function connectedShopDistance(shop: ShopSummary, origin: GeoPoint): number {
  if (shop.latitude === null || shop.longitude === null) return 0;
  return Number(
    distanceKmBetween(origin, { lat: shop.latitude, lon: shop.longitude }).toFixed(1),
  );
}

type Props = {
  dealerId: string;
  onBack: () => void;
  onOpenChat: (dealerId: string) => void;
  onOpenProduct: (target: { canonicalProductId: string; dealerId: string }) => void;
  /** Opens the shop's shelf for a purchase request. */
  /** Opens the cart page, where the bag the farmer has filled is waiting. */
  onOpenCart: () => void;
};

/**
 * A dealer's own page.
 *
 * The shop list answers "who is near me"; this answers "who is this, and what do
 * they actually have". Everything on it comes from the dealer projection — the
 * address, the phone, the description of the business, the opening hours and the
 * listings — because the shop-side system owns those facts and the app must not
 * be the place a real business's details are invented.
 *
 * The shape is the one a channel page taught everyone: a cover that is the shop's
 * own picture, the identity sitting on it, the numbers that decide whether to
 * travel, the two actions a farmer came for, and then the shelf as a grid of
 * photographs. Nothing is on the page that a source did not supply — a branch with
 * no photo gets a drawn cover, not a stock image, and a listing with no price says
 * "ask the shop" rather than showing a number.
 *
 * Three honesty rules are carried over from the list rather than re-decided here:
 *
 *  · An unverified shop wears no badge, and the page says plainly that its
 *    business details have not been checked — which is different from saying the
 *    shop is bad.
 *  · Stock is three-state. `0` is confirmed none, `null` is "the shop did not
 *    report", and the page keeps them apart because a farmer deciding whether to
 *    travel is making a decision about the difference.
 *  · A listing whose projection is stale says so once, at the top of the list,
 *    rather than dressing every row as if it were this morning's count.
 */
export function DealerDetailScreen({
  dealerId,
  onBack,
  onOpenChat,
  onOpenProduct,
  onOpenCart,
}: Props) {
  const { t, locale } = useLocale();
  const location = useLocation();
  const openImage = useImageViewer().open;
  /* The area the list was drawn around, so this page resolves the shop from the
     same circle the farmer tapped it in. */
  const dealer = useDealer(dealerId, location.dealerOrigin ?? location.activePoint);
  const products = useDealerProducts(dealerId);
  const visits = useVisits();
  const { requestIdentity } = useSession();
  const [tab, setTab] = useState<'products' | 'about'>('products');
  const cart = useCart();
  /*
   * When this page is the shop the farmer is actually connected to, a visit ask is
   * a row in that shop's own backend, not a request in this phone's local book.
   * One conversation, one record: the owner reads it in the app he already uses.
   */
  const shop = useShopApi();
  /*
   * The same shop as the dealer platform lists it. The marketplace projection is
   * built from listings, so a shop that has published nothing has no row there —
   * and the conversation's header can still name it. This is the record behind
   * that page, and it is what makes the page open instead of saying "not found".
   */
  const connectedShop = shop.shops.find((row) => row.shopId === dealerId) ?? null;

  const back = (
    <header className="flex items-center gap-2 px-4 pt-4">
      <button
        type="button"
        aria-label={t('common.back')}
        onClick={onBack}
        className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full"
      >
        <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
      </button>
      <h1 className="text-title">{t('dealer.detail.title')}</h1>
    </header>
  );

  if (dealer.status === 'loading') {
    return (
      <div className="flex flex-col">
        {back}
        <div className="px-4">
          <LoadingState label={t('rates.loading')} rows={2} />
        </div>
      </div>
    );
  }

  if (dealer.status === 'error') {
    return (
      <div className="flex flex-col">
        {back}
        <ErrorState
          title={t('dealer.detail.title')}
          body={dealer.error ?? t('otp.network')}
          onRetry={dealer.retry}
          retryLabel={t('common.tryAgain')}
        />
      </div>
    );
  }

  /*
   * The shop's page, for every shop.
   *
   * The directory's projection is built from listings, so a branch that has
   * published nothing has no row there — and the conversation's header can still
   * open it. Rather than a second, shorter page for those shops, the platform's
   * own record is shaped into the same entry the directory returns, so the page a
   * farmer sees is the one page this app has: identity, address, number, distance,
   * specialities, listings, a visit request and the way into the conversation.
   */
  const entry =
    dealer.data ??
    (connectedShop
      ? {
          id: connectedShop.shopId,
          name: connectedShop.name,
          distanceKm: connectedShopDistance(connectedShop, location.activePoint),
          verifiedAt: null,
          openingHours: null,
          openNow: null,
          isAcceptingRequests: true,
          isYourDealer: connectedShop.isLinked,
          syncState: 'fresh' as const,
          syncedAt: null,
          tags: [],
          address: connectedShop.locationLabel ?? connectedShop.city ?? null,
          phone: connectedShop.phone,
          imageUrl: connectedShop.logoUrl,
        }
      : null);

  if (!entry) {
    return (
      <div className="flex flex-col">
        {back}
        <EmptyState
          title={t('dealer.detail.missingTitle')}
          body={t('dealer.detail.missingBody')}
        />
      </div>
    );
  }

  const nameKey = dealerNameKey(entry.id);
  const name = nameKey ? t(nameKey) : entry.name;
  const verified = entry.verifiedAt !== null;
  const hour = closingHour(entry.id);
  /* The directory's projection has no number in it, so the shop platform's own
     record fills the line when this page was reached from a conversation. */
  const phone = entry.phone ?? connectedShop?.phone ?? null;

  /* The cover is the shop's own picture; a marketplace branch has none of its own,
     so the first photo of what it sells stands in — and with neither, the page is
     drawn in the app's colours rather than filled with someone else's shop. */
  /* The cover is a picture of what the shop sells, never its logo: the same image
     twice, once stretched behind the header, read as a shop with one photo. */
  const cover = products.data.find((product) => product.imageUrl)?.imageUrl ?? null;
  /* The avatar is the shop's own mark, not a product photo: the connected shop's
     logo wins, and the directory's `imageUrl` is only a fallback for branches we
     have no shop record for. */
  const logo = connectedShop?.logoUrl ?? entry.imageUrl ?? null;

  const openLabel =
    entry.openNow === true && hour !== null
      ? t('dealers.openTill', { time: `${hour}:00` })
      : entry.openNow === false && hour !== null
        ? t('dealers.closedOpens', { time: `${hour}:00` })
        : null;

  const reasons: MessageKey[] = [];
  if (verified) reasons.push('dealer.reason.verified');
  if (entry.tags.length > 0) reasons.push('dealer.reason.stock');
  if (entry.isYourDealer) reasons.push('dealer.reason.relationship');
  if (entry.distanceKm <= 2) reasons.push('dealer.reason.distance');

  const visit = visits.forDealer(entry.id);
  const canAsk = visit === undefined || visit.status === 'rejected';

  const connectedToShop = shop.configured && shop.credential?.shopId === entry.id;

  const askForVisit = () =>
    requestIdentity(() => {
      if (connectedToShop) {
        void shop.askVisit(null, null).then((ok) => {
          if (ok) toast.success(t('shop.request.sent'));
          else toast.error(t('shop.failed'));
        });
        return;
      }

      const result = visits.requestVisit(entry.id);
      if (!result.ok) toast.error(t(result.error));
      else toast.success(t('visit.request.sent'));
    }, 'session.why.visit');

  /*
   * The visit request sits above the tabs.
   *
   * It used to live inside About, so the one action a farmer may have come for
   * was hidden behind a tab he had no reason to open. A field visit is a request
   * to this shop, like a message, so it is offered where the shop’s actions are —
   * and its state stays visible whatever half of the page is showing.
   */
  const visitCard = (
        <div className="rounded-lg border border-border bg-card p-3.5">
          <p className="text-body font-medium">{t('dealer.profile.visit')}</p>
          <p className="mt-1 text-body-sm text-muted-foreground">
            {t('dealer.profile.visitNote')}
          </p>

          {visit ? (
            <div className="mt-2.5">
              <p className="flex items-center gap-2 text-label">
                {visit.status === 'pending' ? (
                  <span className="rounded-full bg-amber-50 px-2.5 py-1 font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-100">
                    {t('visit.status.pending')}
                  </span>
                ) : visit.status === 'accepted' ? (
                  <span className="rounded-full bg-brand-soft px-2.5 py-1 font-medium text-brand">
                    {t('visit.status.accepted')}
                  </span>
                ) : (
                  <span className="rounded-full bg-muted px-2.5 py-1 font-medium text-muted-foreground">
                    {t('visit.status.rejected')}
                  </span>
                )}
              </p>
              {visit.status === 'accepted' ? (
                <p className="mt-1.5 text-body-sm text-muted-foreground">
                  {t('visit.accepted.body')}
                </p>
              ) : null}
              {visit.status === 'rejected' ? (
                <p className="mt-1.5 text-body-sm text-muted-foreground">
                  {t('visit.rejected.body')}
                </p>
              ) : null}
              {canAsk ? (
                <Button
                  variant="outline"
                  className="mt-2.5 h-11 w-full rounded-full"
                  onClick={askForVisit}
                >
                  {t('dealer.profile.visit')}
                </Button>
              ) : null}
            </div>
          ) : (
            <Button className="mt-2.5 h-11 w-full rounded-full" onClick={askForVisit}>
              {t('dealer.profile.visit')}
            </Button>
          )}

          {visit?.status === 'pending' ? (
            <div className="mt-3 rounded-md border border-dashed border-ink-300 p-2.5">
              <p className="text-caption text-muted-foreground">{t('visit.demo.title')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-full"
                  onClick={() => visits.simulate.decide(visit.id, 'accepted')}
                >
                  <span className="text-body-sm">{t('visit.demo.accept')}</span>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-full"
                  onClick={() => visits.simulate.decide(visit.id, 'rejected')}
                >
                  <span className="text-body-sm">{t('visit.demo.reject')}</span>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
  );

  return (
    <div className="flex flex-col pb-8">
      {/* ── the shop's picture, with the identity sitting on it ─────────────── */}
      <section className="relative">
        <div className="relative h-44 w-full overflow-hidden bg-gradient-to-br from-brand-soft via-cream-200 to-cream-300">
          {cover ? (
            <button
              type="button"
              onClick={() => openImage(cover, name)}
              aria-label={t('image.view')}
              className="relative block size-full"
            >
              <img src={cover} alt="" loading="lazy" className="size-full object-cover" />
            </button>
          ) : null}
          {cover ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-ink-950/75 via-ink-950/15 to-transparent"
            />
          ) : null}

          <button
            type="button"
            aria-label={t('common.back')}
            onClick={onBack}
            className={`absolute start-3 top-3 grid size-10 place-items-center rounded-full shadow-sm backdrop-blur ${
              cover ? 'bg-ink-950/45 text-cream-50' : 'bg-background/90 text-foreground'
            }`}
          >
            <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
          </button>

          {phone ? (
            <a
              href={`tel:${phone.replace(/\s/g, '')}`}
              aria-label={t('dealer.page.call')}
              className={`absolute end-3 top-3 grid size-10 place-items-center rounded-full shadow-sm backdrop-blur ${
                cover ? 'bg-ink-950/45 text-cream-50' : 'bg-background/90 text-foreground'
              }`}
            >
              <Phone className="size-5" aria-hidden />
            </a>
          ) : null}
        </div>

        <div className="relative -mt-9 px-4">
          <div className="flex items-center gap-3">
            <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-full bg-card text-subheading text-brand ring-4 ring-background">
              {logo ? (
                <button
                  type="button"
                  onClick={() => openImage(logo, name)}
                  aria-label={t('image.view')}
                  className="block size-full"
                >
                  <img src={logo} alt="" className="size-full object-cover" loading="lazy" />
                </button>
              ) : (
                initialsOf(name)
              )}
            </span>
            <div className="flex min-w-0 flex-1 flex-col justify-center self-stretch">
              {/* The name keeps the width it needs and may run to two lines; the
                  badge never wraps under it. The address used to share this line
                  and collided with the badge, so it now has its own row below. */}
              <div className="flex items-center gap-1.5">
                <h2 className="line-clamp-2 min-w-0 flex-1 text-title leading-tight">
                  {name}
                </h2>
                {verified || connectedShop?.isLinked ? (
                  <ShieldCheck
                    className="size-4 shrink-0 text-brand"
                    aria-label={t('dealers.verified')}
                  />
                ) : null}
              </div>
            </div>
          </div>

          {/* Where it is, on its own lines: a long market address is information,
              not an overflow to be truncated away. */}
          {entry.address ? (
            <p className="mt-2.5 flex items-start gap-1.5 text-caption leading-relaxed text-muted-foreground">
              <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span className="line-clamp-2 min-w-0">{entry.address}</span>
            </p>
          ) : null}

          {/* The numbers a farmer checks before deciding to travel. */}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-label">
            <span className="inline-flex items-center gap-1.5">
              <Package className="size-3.5 text-muted-foreground" aria-hidden />
              {t('dealer.page.listed', { count: products.data.length })}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="size-3.5 text-muted-foreground" aria-hidden />
              {t('common.km', { km: formatNumber(entry.distanceKm, locale) })}
            </span>
            {openLabel ? (
              <span
                className={`inline-flex items-center gap-1.5 ${
                  entry.openNow === true ? 'text-brand' : 'text-muted-foreground'
                }`}
              >
                <Clock className="size-3.5" aria-hidden />
                {openLabel}
              </span>
            ) : null}
          </div>

          {/* The two things a farmer came to do. */}
          <div className="mt-3 flex gap-2">
            <Button className="h-11 flex-1 rounded-full" onClick={onOpenCart}>
              <ShoppingBag className="size-4" aria-hidden />
              {t('cart.title')}
            </Button>
            <Button
              variant="outline"
              className="h-11 flex-1 rounded-full"
              onClick={() => onOpenChat(entry.id)}
            >
              <MessageCircle className="size-4" aria-hidden />
              {t('dealer.page.message')}
            </Button>
          </div>

          <div className="mt-3">{visitCard}</div>

          {/* Two halves, the way a channel page separates its shelf from its about. */}
          <div role="tablist" aria-label={name} className="mt-4 flex gap-2">
            {(
              [
                { id: 'products' as const, label: t('dealer.page.tab.products'), count: products.data.length },
                { id: 'about' as const, label: t('dealer.page.tab.about'), count: null },
              ]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-body-sm font-medium ${
                  tab === item.id
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                {item.label}
                {item.count !== null ? (
                  <span className="text-caption tabular-nums opacity-70">{item.count}</span>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      </section>

      {tab === 'products' ? (
        /* Every listing the shop has sent, as photographs. Each card opens the
           product's own page, where the same price is shown beside the other shops
           that stock it. */
        <section className="mt-4 px-4">
          {products.status === 'loading' ? (
            <LoadingState label={t('rates.loading')} rows={2} />
          ) : null}

          {products.status === 'ready' && products.data.length === 0 ? (
            <EmptyState
              icon={Package}
              title={t('dealer.products.none')}
              body={t('dealer.page.productsEmptyBody')}
              action={
                <Button className="h-11 rounded-full" onClick={() => onOpenChat(entry.id)}>
                  {t('dealer.page.message')}
                </Button>
              }
            />
          ) : null}

          <ul className="grid grid-cols-2 gap-2.5">
            {products.data.map((product) => {
              const openable = product.canonicalProductId !== null;
              return (
                <li
                  key={product.id}
                  className="overflow-hidden rounded-lg border border-border bg-card"
                >
                  <button
                    type="button"
                    disabled={!openable}
                    onClick={() =>
                      openable
                        ? onOpenProduct({
                            canonicalProductId: product.canonicalProductId as string,
                            dealerId: entry.id,
                          })
                        : undefined
                    }
                    className={`w-full text-start ${openable ? '' : 'opacity-70'}`}
                  >
                    <span className="relative block aspect-square w-full overflow-hidden bg-brand-soft">
                      {product.imageUrl ? (
                        <img
                          src={product.imageUrl}
                          alt=""
                          loading="lazy"
                          className="size-full object-cover"
                        />
                      ) : (
                        <span className="grid size-full place-items-center text-heading text-brand">
                          {initialsOf(product.name)}
                        </span>
                      )}
                      {product.inStock === false ? (
                        <span className="absolute inset-x-1.5 top-1.5 rounded-full bg-ink-950/80 px-2 py-0.5 text-center text-caption text-cream-50">
                          {t('dealer.products.outOfStock')}
                        </span>
                      ) : null}
                    </span>

                    <span className="block p-2.5">
                      <span className="line-clamp-2 block text-body-sm font-medium leading-snug">
                        {product.name}
                      </span>
                      <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                        {[product.brand, product.packSize].filter(Boolean).join(' · ') ||
                          t('dealer.products.unknownQty')}
                      </span>
                      <span className="mt-1.5 flex items-baseline justify-between gap-2">
                        <span className="text-label font-medium tabular-nums">
                          {product.unitPrice !== null
                            ? formatMoney(product.unitPrice, locale, t)
                            : t('scan.product.askPrice')}
                        </span>
                        {product.inStock === true ? (
                          <span className="text-caption text-brand">
                            {t('product.detail.inStockShort')}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                  {/* One tap puts this bag in the cart, and the picture leaves
                      the card and lands in the cart button to say so. The old
                      button opened a basket the farmer then had to fill again. */}
                  <div className="px-2.5 pb-2.5">
                    <button
                      type="button"
                      onClick={(event) => {
                        const picture = event.currentTarget
                          .closest('li')
                          ?.querySelector('img');
                        const outcome = cart.add({
                          dealerId: entry.id,
                          dealerName: name,
                          productId: product.id,
                          name: product.name,
                          brand: product.brand,
                          packSize: product.packSize,
                          imageUrl: product.imageUrl ?? null,
                          unitPrice: product.unitPrice,
                        });
                        flyToCart(
                          picture?.getBoundingClientRect() ?? null,
                          product.imageUrl ?? null,
                          initialsOf(product.name),
                        );
                        toast.success(
                          outcome === 'new-shop'
                            ? t('cart.newShop', { name })
                            : t('cart.added', { name: product.name }),
                        );
                      }}
                      aria-label={t('cart.add', { name: product.name })}
                      className="flex h-8 w-full items-center justify-center gap-1 rounded-full bg-brand-soft text-caption font-medium text-brand motion-safe:transition-transform motion-safe:active:scale-95"
                    >
                      <Plus className="size-3.5" aria-hidden />
                      {t('cart.addShort')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          {products.sourced ? (
            <p className="mt-2 flex items-center gap-1.5 text-caption text-muted-foreground">
              {products.sourced.status === 'failing' ? (
                <TriangleAlert className="size-3.5 shrink-0 text-amber-700" aria-hidden />
              ) : null}
              {products.sourced.status === 'failing'
                ? (products.sourced.error ?? t('dealer.sync.unreachable', { age: '—' }))
                : t('dealer.products.updated', {
                    age: formatRelativeTime(products.sourced.observedAt, Date.now(), t),
                  })}
            </p>
          ) : null}
        </section>
      ) : (
        <section className="mt-4 space-y-5 px-4">
          <ShopQrCard dealerId={dealerId} />

          {entry.about ? (
            <div>
              <SectionLabel>{t('dealer.detail.about')}</SectionLabel>
              <p className="mt-2 text-body-sm leading-relaxed">{entry.about}</p>
            </div>
          ) : null}

          {/* Where it is, how to reach it and when it is open. Each line is omitted
              when the source did not supply it. */}
          {entry.address || phone || entry.openingHours ? (
            <div className="divide-y divide-border rounded-lg border border-border bg-card">
              {entry.address ? (
                <p className="flex items-start gap-2.5 px-3.5 py-3 text-body-sm text-muted-foreground">
                  <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>{entry.address}</span>
                </p>
              ) : null}
              {phone ? (
                <a
                  href={`tel:${phone.replace(/\s/g, '')}`}
                  className="flex items-center gap-2.5 px-3.5 py-3 text-body-sm font-medium text-brand"
                >
                  <Phone className="size-4 shrink-0" aria-hidden />
                  <span dir="ltr">{phone}</span>
                </a>
              ) : null}
              {entry.openingHours ? (
                <p className="flex items-center gap-2.5 px-3.5 py-3 text-body-sm text-muted-foreground">
                  <Clock className="size-4 shrink-0" aria-hidden />
                  <span>{t('dealer.detail.hours', { hours: entry.openingHours })}</span>
                </p>
              ) : null}
            </div>
          ) : null}

          {entry.tags.length > 0 ? (
            <div>
              <SectionLabel>{t('dealer.detail.specialities')}</SectionLabel>
              <ul className="mt-2 flex flex-wrap gap-2">
                {entry.tags.map((tag) => {
                  const key = tagLabel(tag);
                  return (
                    <li
                      key={tag}
                      className="rounded-full bg-muted px-2.5 py-1.5 text-caption text-muted-foreground"
                    >
                      {key ? t(key) : tag}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          <div>
            <SectionLabel>{t('dealer.profile.reasons')}</SectionLabel>
            <ul className="mt-2 flex flex-wrap gap-2">
              {reasons.map((key) => (
                <li
                  key={key}
                  className="rounded-full bg-brand-soft px-2.5 py-1.5 text-caption font-medium text-brand"
                >
                  {t(key)}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-caption text-muted-foreground">{t('dealer.profile.rankNote')}</p>
          </div>

          {/* Verification, said once and plainly. An unverified shop is not a bad
              shop — it is a shop whose papers this app has not seen. */}
          {verified && entry.verifiedAt !== null ? (
            <div>
              <p className="flex items-center gap-1.5 text-body-sm font-medium text-brand">
                <ShieldCheck className="size-4" aria-hidden />
                {t('dealers.verified')}
              </p>
              <p className="mt-1 text-caption text-muted-foreground">
                {t('dealer.profile.verifiedOn', {
                  date: formatDay(new Date(entry.verifiedAt), locale),
                })}
              </p>
              {entry.establishedYear ? (
                <p className="mt-1 text-caption text-muted-foreground">
                  {t('dealer.detail.since', { year: entry.establishedYear })}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2.5 text-caption text-amber-800 dark:bg-amber-500/20 dark:text-amber-100">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {t('dealer.profile.unverified')}
            </p>
          )}

          <p className="rounded-md bg-muted px-3.5 py-3 text-body-sm text-muted-foreground">
            {t('dealer.profile.checked')}
          </p>
        </section>
      )}
    </div>
  );
}
