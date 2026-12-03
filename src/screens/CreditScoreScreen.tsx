import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  ReceiptText,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatMoney } from '@/i18n/format';
import { useOrders } from '@/orders/OrdersProvider';
import type { CreditScore } from '@/orders/store';

/**
 * The farmer's credit score, with the ledger that produced it.
 *
 * A score on its own is a number a farmer cannot argue with. This screen shows the
 * same four inputs the formula uses — completed orders, on-time settlements, late
 * credit and outstanding credit — so a farmer can see what moved it and what the
 * next sensible action is. The number is shared with the dealer on every order
 * request, which is why it is here in Profile as well as beside Orders.
 */

const BAND_KEY: Record<CreditScore['band'], MessageKey> = {
  building: 'orders.score.building',
  fair: 'orders.score.fair',
  good: 'orders.score.good',
  veryGood: 'orders.score.veryGood',
  excellent: 'orders.score.excellent',
};

export function CreditScoreScreen({
  onBack,
  onOpenOrders,
}: {
  onBack: () => void;
  onOpenOrders: () => void;
}) {
  const { t, locale } = useLocale();
  const orders = useOrders();
  const score = orders.score;
  const position =
    score.value === null ? 0 : Math.max(0, Math.min(1, (score.value - score.min) / (score.max - score.min)));

  return (
    <div className="flex flex-col pb-8">
      <header className="flex items-center gap-2 px-4 pt-4">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={onBack}
          className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-title">{t('orders.score.title')}</h1>
      </header>

      <section className="mx-4 mt-4 overflow-hidden rounded-xl bg-surface-inverted p-4 text-cream-50">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="flex items-center gap-1.5 text-caption text-cream-50/70">
              <TrendingUp className="size-3.5 text-brand" aria-hidden />
              {t('orders.score.yourScore')}
            </p>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="font-serif text-figure lining-nums tabular-nums">
                {score.value === null ? '—' : score.value}
              </span>
              <span className="text-caption text-cream-50/60">/ {score.max}</span>
            </p>
            <p className="mt-1 text-body-sm font-medium text-brand">{t(BAND_KEY[score.band])}</p>
          </div>
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-white/10">
            <ShieldCheck className="size-5 text-brand" aria-hidden />
          </span>
        </div>

        <div className="mt-4">
          <div className="relative h-2 rounded-full bg-white/15">
            <span
              className="absolute inset-y-0 start-0 rounded-full bg-brand"
              style={{ width: `${Math.max(2, position * 100)}%` }}
            />
            {score.value !== null ? (
              <span
                className="absolute top-1/2 size-3.5 -translate-y-1/2 rounded-full border-2 border-surface-inverted bg-cream-50"
                style={{ insetInlineStart: `calc(${position * 100}% - 0.4375rem)` }}
              />
            ) : null}
          </div>
          <div className="mt-1 flex justify-between text-caption text-cream-50/60">
            <span>{score.min}</span>
            <span>{score.max}</span>
          </div>
        </div>
      </section>

      <section className="mt-4 px-4">
        <p className="text-body-sm text-muted-foreground">
          {score.value === null
            ? t('orders.score.buildingBody')
            : t('orders.score.body')}
        </p>
      </section>

      <section className="mt-4 px-4">
        <p className="text-overline uppercase text-muted-foreground">{t('orders.score.factors')}</p>
        <dl className="mt-2 grid grid-cols-2 gap-2">
          {[
            {
              icon: CheckCircle2,
              label: t('orders.score.completed'),
              value: String(score.completed),
              tone: 'text-brand',
            },
            {
              icon: Clock,
              label: t('orders.score.onTime'),
              value: String(score.onTime),
              tone: 'text-brand',
            },
            {
              icon: CircleAlert,
              label: t('orders.score.late'),
              value: String(score.late),
              tone: score.late > 0 ? 'text-amber-700 dark:text-amber-100' : 'text-muted-foreground',
            },
            {
              icon: ReceiptText,
              label: t('orders.score.rejected'),
              value: String(score.rejected),
              tone: 'text-muted-foreground',
            },
          ].map((factor) => (
            <div key={factor.label} className="rounded-lg border border-border bg-card p-3">
              <factor.icon className={`size-4 ${factor.tone}`} aria-hidden />
              <dt className="mt-1.5 text-caption text-muted-foreground">{factor.label}</dt>
              <dd className="text-heading tabular-nums">{factor.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="mt-4 px-4">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-3.5">
          <div className="min-w-0">
            <p className="text-caption text-muted-foreground">{t('orders.score.outstanding')}</p>
            <p className="mt-0.5 text-heading tabular-nums">
              {formatMoney(score.outstanding, locale, t)}
            </p>
          </div>
          <Button variant="outline" size="sm" className="h-9 shrink-0 rounded-full" onClick={onOpenOrders}>
            {t('orders.title')}
            <ChevronRight className="size-3.5 rtl:rotate-180" aria-hidden />
          </Button>
        </div>
      </section>
    </div>
  );
}
