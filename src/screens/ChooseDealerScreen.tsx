import { ChevronLeft, ChevronRight, MapPin, Store } from 'lucide-react';
import { useMemo, useState } from 'react';
import { EmptyState, LoadingState } from '@/components/States';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import { formatNumber } from '@/i18n/format';
import { useLocation } from '@/location/LocationProvider';
import { useShopApi } from '@/shop/ShopApiProvider';
import { distanceKmBetween } from '@/shop/geo';

/**
 * The first step of buying: which shop, from the ones near the farmer.
 *
 * A purchase happens at one counter, at that counter's prices and delivery. The
 * list is therefore the shops inside the area and radius the farmer saved — not
 * every shop the platform has ever listed. A shop with no pin cannot be proven to
 * be near him, so it is left out rather than shown with a guessed distance.
 *
 * With no saved area the screen asks for one first. Setting it comes back here,
 * already filtered, so the farmer does not have to find this door again.
 */
export function ChooseDealerScreen({
  onBack,
  onSelect,
  onSetLocation,
}: {
  onBack: () => void;
  onSelect: (dealerId: string, shopName: string) => void;
  onSetLocation: () => void;
}) {
  const { t, locale } = useLocale();
  const location = useLocation();
  const shop = useShopApi();
  const saved = location.saved;
  const radius = saved?.radiusKm ?? location.radiusKm;

  const rows = useMemo(() => {
    if (!saved) return [];
    const origin = { lat: saved.lat, lon: saved.lon };
    return shop.shops
      .map((row) => ({
        ...row,
        km:
          row.latitude !== null && row.longitude !== null
            ? distanceKmBetween(origin, { lat: row.latitude, lon: row.longitude })
            : null,
      }))
      .filter(
        (row): row is typeof row & { km: number } => row.km !== null && row.km <= radius,
      )
      .sort((a, b) => a.km - b.km);
  }, [saved, radius, shop.shops]);

  return (
    <div className="flex flex-col pb-8">
      <header className="flex items-center gap-2 px-4 pt-4">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={onBack}
          className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-title">{t('orders.choose.title')}</h1>
          <p className="truncate text-caption text-muted-foreground">
            {saved
              ? t('orders.choose.within', {
                  km: formatNumber(radius, locale),
                  place: saved.label,
                })
              : t('orders.choose.hint')}
          </p>
        </div>
        {saved ? (
          <button
            type="button"
            onClick={onSetLocation}
            className="shrink-0 rounded-full px-2 py-1 text-caption font-medium text-brand"
          >
            {t('orders.choose.change')}
          </button>
        ) : null}
      </header>

      <section className="mt-4 px-4">
        {location.status === 'restoring' ? (
          <LoadingState label={t('orders.choose.loading')} rows={4} />
        ) : !saved ? (
          <div className="rounded-lg border border-border bg-card p-4">
            <span className="grid size-11 place-items-center rounded-full bg-brand-soft text-brand">
              <MapPin className="size-5" aria-hidden />
            </span>
            <p className="mt-2 text-subheading">{t('orders.choose.setTitle')}</p>
            <p className="mt-1 text-body-sm text-muted-foreground">
              {t('orders.choose.setBody')}
            </p>
            <Button className="mt-3 h-11 w-full rounded-full" onClick={onSetLocation}>
              {t('orders.choose.setLocation')}
            </Button>
          </div>
        ) : shop.status === 'loading' && rows.length === 0 ? (
          <LoadingState label={t('orders.choose.loading')} rows={4} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Store}
            title={t('orders.choose.noneNear')}
            body={t('orders.choose.noneNearBody', {
              km: formatNumber(radius, locale),
              place: saved.label,
            })}
            action={
              <Button variant="outline" className="h-11 rounded-full" onClick={onSetLocation}>
                {t('orders.choose.change')}
              </Button>
            }
          />
        ) : (
          <ul className="space-y-2">
            {rows.map((row) => (
              <li key={row.shopId}>
                <button
                  type="button"
                  onClick={() => onSelect(row.shopId, row.name)}
                  aria-label={t('orders.choose.open', { name: row.name })}
                  className="flex w-full items-center gap-3 rounded-lg border border-border bg-card p-3 text-start"
                >
                  <ShopLogo url={row.logoUrl} name={row.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{row.name}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-caption text-muted-foreground">
                      <span className="truncate">
                        {row.city || row.locationLabel || t('orders.choose.nearby')}
                      </span>
                      <span aria-hidden>·</span>
                      <span className="shrink-0 tabular-nums">
                        {t('common.km', { km: row.km.toFixed(1) })}
                      </span>
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** The shop's own picture; initials when it has none or the file will not load. */
function ShopLogo({ url, name }: { url: string | null; name: string }) {
  const [failed, setFailed] = useState(false);

  if (!url || failed) {
    return (
      <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-soft text-subheading text-brand">
        {name.slice(0, 2).toUpperCase()}
      </span>
    );
  }

  return (
    <img
      src={url}
      alt=""
      onError={() => setFailed(true)}
      className="size-12 shrink-0 rounded-xl object-cover"
    />
  );
}
