import {
  BadgeCheck,
  ChevronLeft,
  FlaskConical,
  Layers,
  MessageCircle,
  Package,
  ShieldAlert,
  ShieldCheck,
  Sprout,
  Store,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useImageViewer } from '@/components/ImageViewer';
import { EmptyState, ErrorState, LoadingState } from '@/components/States';
import { SectionLabel } from '@/components/SectionLabel';
import { Button } from '@/components/ui/button';
import { dealerNameKey } from '@/data/dealers';
import { catalogueEntry } from '@/data/products';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatMoney, formatNumber, formatRelativeTime } from '@/i18n/format';
import { initialsOf } from '@/lib/initials';
import { useLocation } from '@/location/LocationProvider';
import { useDealer, useDealerProducts, useStockists } from '@/services/hooks';
import { useShopApi } from '@/shop/ShopApiProvider';

type Props = {
  canonicalProductId: string;
  /** The listing the farmer came from, when they arrived through a shop. */
  dealerId: string | null;
  onBack: () => void;
  onOpenDealer: (dealerId: string) => void;
  onOpenChat: (dealerId: string) => void;
  /** Opens this shop's shelf with the product already in the basket. */
  onBuyProduct: (target: { dealerId: string; shopName: string; productId?: string | null }) => void;
};

/**
 * One product, in full.
 *
 * The page is split along the line the PRD draws through every agricultural input:
 *
 *   the *knowledge* half — what this product is, what it is registered for, the
 *   safety line that must not be separated from it — comes from the canonical
 *   catalogue, and is the same for every shop;
 *
 *   the *inventory* half — who has it, at what price, confirmed when — comes from
 *   the dealer projection, and is different per shop.
 *
 * They are shown together because a farmer needs both to decide, and kept apart
 * in the layout because they have different owners. That is also why the price
 * quoted here is the listing's own price: the page never averages shops into a
 * single number, which would be a figure no shop is offering.
 *
 * The shape is the one a person already knows from a recipe or a shopping app: a
 * photograph that fills the top of the screen, the name and the price directly
 * under it, three facts in a row, and then the detail as a list of labelled rows
 * rather than a wall of prose. It is the same information the page always carried,
 * arranged so it can be read while standing at a counter.
 *
 * When the catalogue has no entry for a product a shop is selling, the page still
 * works — pack, registration, price and stock are all real — and says that the
 * approved-use description is not available rather than filling the gap with
 * something plausible. That is the same rule as an unsupported crop.
 */
export function ProductDetailScreen({
  canonicalProductId,
  dealerId,
  onBack,
  onOpenDealer,
  onOpenChat,
  onBuyProduct,
}: Props) {
  const { t, locale } = useLocale();
  const location = useLocation();
  const openImage = useImageViewer().open;
  const entry = catalogueEntry(canonicalProductId);
  /* The dealer platform's own record, for the number a stockist row shows. */
  const shopApi = useShopApi();
  const phoneFor = (id: string) => shopApi.shops.find((shop) => shop.shopId === id)?.phone ?? null;

  const listing = useDealerProducts(dealerId);
  const mine = listing.data.find((product) => product.canonicalProductId === canonicalProductId);
  /*
   * The shop this listing came from, read from the same projection as every other
   * shop read. The stockist rows cannot supply the name on their own: when no
   * *other* shop in range carries the product those rows are empty, and the page
   * was printing "you opened this from" above nothing.
   */
  const openedFrom = useDealer(
    dealerId ?? '',
    location.dealerOrigin ?? location.activePoint,
  );
  /*
   * The same origin as every other shop read. Without it a guest's product page
   * asked the database where they were, was told nothing, and showed no shops at
   * all — including the shop whose listing the farmer had just tapped.
   */
  const stockists = useStockists(
    canonicalProductId,
    location.radiusKm,
    location.dealerOrigin ?? location.activePoint,
  );

  const name = entry
    ? t(entry.nameKey)
    : (mine?.name ?? t('product.detail.unnamed'));
  const dealerName = (id: string, fallback: string) => {
    const key = dealerNameKey(id);
    return key ? t(key) : fallback;
  };

  const photo = mine?.imageUrl ?? null;
  const category = entry ? t(entry.categoryKey) : (mine?.category ?? null);

  const others = stockists.data.filter((row) => row.dealerId !== dealerId);

  /*
   * The facts, as rows with an icon each — the shape a recipe's ingredient list
   * uses, because it is scanned rather than read. Only facts a source supplied are
   * in it; a missing registration is not rendered as an empty row.
   */
  const facts = (
    [
      {
        key: 'product.detail.registration' as MessageKey,
        value: mine?.registrationNo ?? entry?.registration ?? null,
        icon: BadgeCheck,
      },
      {
        key: 'product.detail.manufacturer' as MessageKey,
        value: mine?.brand ?? entry?.manufacturer ?? null,
        icon: Store,
      },
      {
        key: 'product.detail.ingredient' as MessageKey,
        value: entry?.activeIngredient ?? null,
        icon: FlaskConical,
      },
      {
        key: 'product.detail.category' as MessageKey,
        value: category,
        icon: Layers,
      },
      {
        key: 'product.detail.pack' as MessageKey,
        value: mine?.packSize ?? entry?.packSizes?.[0] ?? null,
        icon: Package,
      },
    ] as ReadonlyArray<{ key: MessageKey; value: string | null; icon: LucideIcon }>
  ).filter((row) => row.value !== null && row.value !== '');

  const stockLabel =
    mine === undefined
      ? t('product.detail.noListing')
      : mine.inStock === true && mine.availableQty !== null
        ? t('dealer.products.inStock', { qty: mine.availableQty })
        : mine.inStock === false
          ? t('dealer.products.outOfStock')
          : t('dealer.products.unknownQty');

  return (
    <div className="flex flex-col pb-8">
      {/* ── the photograph, and the two things a finger reaches for over it ── */}
      <section className="relative">
        <div className="relative aspect-[4/3] w-full overflow-hidden bg-brand-soft">
          {photo ? (
            <button
              type="button"
              onClick={() => openImage(photo, name)}
              aria-label={t('image.view')}
              className="block size-full"
            >
              <img
                src={photo}
                alt={name}
                loading="lazy"
                className="size-full object-cover"
              />
            </button>
          ) : (
            /*
             * A listing with no picture still fills the frame.
             *
             * It used to be a small circle floating in the middle of a large empty
             * panel, which read as a broken or half-loaded image rather than as "the
             * shop published no photo". The frame keeps its size and its colour, and
             * the mark sits where a picture would.
             */
            <div className="flex size-full items-center justify-center bg-gradient-to-br from-brand-soft to-cream-300">
              <Package className="size-16 text-brand/60" aria-hidden />
              <span className="sr-only">{t('dealer.page.noPhoto')}</span>
            </div>
          )}

          <button
            type="button"
            aria-label={t('common.back')}
            onClick={onBack}
            className="absolute start-3 top-3 grid size-10 place-items-center rounded-full bg-background/90 text-foreground shadow-sm backdrop-blur"
          >
            <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
          </button>

          {dealerId ? (
            <button
              type="button"
              aria-label={t('product.detail.message')}
              onClick={() => onOpenChat(dealerId)}
              className="absolute end-3 top-3 grid size-10 place-items-center rounded-full bg-background/90 text-foreground shadow-sm backdrop-blur"
            >
              <MessageCircle className="size-5" aria-hidden />
            </button>
          ) : null}
        </div>
      </section>

      {/* ── identity and price, on a sheet that overlaps the photo ─────────── */}
      <section className="relative -mt-5 rounded-t-2xl bg-background px-4 pt-4">
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 flex-1 text-title leading-tight">{name}</h2>
          {mine?.unitPrice !== null && mine?.unitPrice !== undefined ? (
            <p className="shrink-0 text-figure tabular-nums">
              {formatMoney(mine.unitPrice, locale, t)}
            </p>
          ) : null}
        </div>

        <p className="mt-1 text-label text-muted-foreground">
          {[mine?.brand ?? entry?.manufacturer, mine?.packSize, category]
            .filter(Boolean)
            .join(' · ')}
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-caption font-medium ${
              mine?.inStock === false
                ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/20 dark:text-amber-100'
                : 'bg-brand-soft text-brand'
            }`}
          >
            <Sprout className="size-3" aria-hidden />
            {stockLabel}
          </span>
          {dealerId ? (
            <button
              type="button"
              onClick={() => onOpenDealer(dealerId)}
              className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-caption text-muted-foreground"
            >
              <Store className="size-3" aria-hidden />
              {dealerName(
                dealerId,
                openedFrom.data?.name ??
                  stockists.data.find((row) => row.dealerId === dealerId)?.name ??
                  '',
              )}
            </button>
          ) : null}
        </div>

        {mine?.unitPrice === null || mine?.unitPrice === undefined ? (
          <p className="mt-2 text-body-sm text-muted-foreground">{t('scan.product.askPrice')}</p>
        ) : (
          <p className="mt-2 text-caption text-muted-foreground">{t('product.page.priceNote')}</p>
        )}

        {/* Three facts in a row — the recipe card's cooking time, serving size and
            cuisine, in this product's own terms. */}
        <dl className="mt-4 grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-card py-3">
          {[
            { icon: Package, label: t('product.detail.pack'), value: mine?.packSize ?? entry?.packSizes?.[0] ?? '—' },
            { icon: Layers, label: t('product.detail.category'), value: category ?? '—' },
            {
              icon: BadgeCheck,
              label: t('product.detail.registration'),
              value: mine?.registrationNo ?? entry?.registration ?? '—',
            },
          ].map((tile) => (
            <div key={tile.label} className="flex flex-col items-center gap-1 px-1.5 text-center">
              <tile.icon className="size-4 text-brand" aria-hidden />
              <dt className="text-caption text-muted-foreground">{tile.label}</dt>
              <dd className="line-clamp-1 text-caption font-medium">{tile.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {/* ── what it is. Knowledge half. ─────────────────────────────────────── */}
      <section className="mt-5 px-4">
        <SectionLabel>{t('product.detail.about')}</SectionLabel>
        {entry ? (
          <>
            <p className="mt-2 text-body-sm leading-relaxed">{t(entry.descriptionKey)}</p>
            <p className="mt-2 text-body-sm leading-relaxed text-muted-foreground">
              {t(entry.useKey)}
            </p>
          </>
        ) : (
          <p className="mt-2 text-body-sm text-muted-foreground">{t('product.detail.noKnowledge')}</p>
        )}
      </section>

      {entry ? (
        <section className="mt-4 px-4">
          <div className="rounded-lg border border-amber-700/30 bg-amber-50 p-3.5 dark:bg-amber-500/15">
            <p className="flex items-center gap-2 text-body-sm font-medium text-amber-900 dark:text-amber-100">
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              {t('product.detail.safety')}
            </p>
            <p className="mt-1 text-body-sm leading-relaxed text-amber-900/85 dark:text-amber-100/85">
              {t(entry.safetyKey)}
            </p>
          </div>
        </section>
      ) : null}

      {/* ── the facts, as a list of labelled rows ──────────────────────────── */}
      {facts.length > 0 ? (
        <section className="mt-5 px-4">
          <SectionLabel>{t('product.detail.facts')}</SectionLabel>
          <ul className="mt-2 space-y-1.5">
            {facts.map((row) => (
              <li
                key={row.key}
                className="flex items-center gap-3 rounded-lg bg-card px-3 py-2.5"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
                  <row.icon className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{row.value}</span>
                  <span className="mt-0.5 block text-caption text-muted-foreground">
                    {t(row.key)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-caption text-muted-foreground">
            {t('product.detail.registrationNote')}
          </p>
        </section>
      ) : null}

      {/* ── who has it. Inventory half — every row is one shop's own listing. ── */}
      <section className="mt-5 px-4">
        <SectionLabel>{t('product.detail.shops')}</SectionLabel>

        {stockists.status === 'loading' && others.length === 0 ? (
          <LoadingState label={t('rates.loading')} rows={2} />
        ) : null}

        {stockists.status === 'error' ? (
          <ErrorState
            title={t('product.detail.shops')}
            body={stockists.error ?? t('otp.network')}
            onRetry={stockists.retry}
            retryLabel={t('common.tryAgain')}
          />
        ) : null}

        {mine !== undefined && dealerId !== null ? (
          <div className="mt-2 rounded-lg border border-border bg-card p-3">
            <p className="flex items-center gap-1.5 text-caption text-muted-foreground">
              <Store className="size-3.5" aria-hidden />
              {t('product.detail.youOpened')}
            </p>
            <p className="mt-1 text-body font-medium">
              {dealerName(
                dealerId,
                openedFrom.data?.name ??
                  stockists.data.find((row) => row.dealerId === dealerId)?.name ??
                  '',
              )}
            </p>
            <Button
              className="mt-2 h-10 w-full rounded-full"
              onClick={() =>
                onBuyProduct({
                  dealerId,
                  shopName: dealerName(
                    dealerId,
                    openedFrom.data?.name ??
                      stockists.data.find((row) => row.dealerId === dealerId)?.name ??
                      '',
                  ),
                  productId: mine.id,
                })
              }
            >
              <Package className="size-4" aria-hidden />
              {t('orders.buy.title')}
            </Button>
            <div className="mt-2 flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-9 flex-1 rounded-full"
                onClick={() => onOpenChat(dealerId)}
              >
                <MessageCircle className="size-3.5" aria-hidden />
                {t('product.detail.message')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-9 flex-1 rounded-full"
                onClick={() => onOpenDealer(dealerId)}
              >
                {t('product.detail.viewShop')}
              </Button>
            </div>
          </div>
        ) : null}

        {others.length > 0 ? (
          <>
            <p className="mt-3 text-caption text-muted-foreground">
              {t('product.detail.otherShops', {
                km: formatNumber(location.radiusKm, locale),
              })}
            </p>
            <ul className="mt-1.5 space-y-2">
              {others.map((row) => (
                <li key={row.dealerId}>
                  <button
                    type="button"
                    onClick={() => onOpenDealer(row.dealerId)}
                    className="flex w-full items-center gap-3 rounded-lg border border-border bg-card p-3 text-start"
                  >
                    <span className="grid size-11 shrink-0 place-items-center rounded-md bg-brand-soft text-subheading text-brand">
                      {initialsOf(dealerName(row.dealerId, row.name))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">
                        {dealerName(row.dealerId, row.name)}
                      </span>
                      {phoneFor(row.dealerId) ? (
                        <span
                          dir="ltr"
                          className="mt-0.5 block truncate text-caption tabular-nums text-muted-foreground"
                        >
                          {phoneFor(row.dealerId)}
                        </span>
                      ) : null}
                      <span className="mt-0.5 block text-caption text-muted-foreground">
                        {t('common.km', { km: formatNumber(row.distanceKm, locale) })}
                        {' · '}
                        {row.inStock === false
                          ? t('dealer.products.outOfStock')
                          : row.inStock === null
                            ? t('dealer.products.unknownQty')
                            : t('product.detail.inStockShort')}
                      </span>
                      {row.observedAt !== null ? (
                        <span className="mt-0.5 block text-caption text-muted-foreground">
                          {t('dealer.products.updated', {
                            age: formatRelativeTime(row.observedAt, Date.now(), t),
                          })}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-label tabular-nums">
                      {row.unitPrice === null
                        ? t('scan.product.askPrice')
                        : formatMoney(row.unitPrice, locale, t)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {stockists.status === 'ready' && others.length === 0 && mine === undefined ? (
          <EmptyState
            title={t('product.detail.noShopsTitle')}
            body={t('product.detail.noShopsBody', {
              km: formatNumber(location.radiusKm, locale),
            })}
          />
        ) : null}

        <p className="mt-2 flex items-start gap-1.5 text-caption text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('product.detail.disclaimer')}
        </p>

        {entry ? (
          <p className="mt-2 flex items-start gap-1.5 text-caption text-muted-foreground">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t(entry.sourceKey)}
          </p>
        ) : null}
      </section>
    </div>
  );
}
