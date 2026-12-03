import { CalendarClock, HandCoins, PackageCheck, ReceiptText, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatDay, formatMoney } from '@/i18n/format';
import { useOrders } from './OrdersProvider';
import type { Order, OrderStatus } from './store';
import { lineTotal, outstandingOf } from './store';

/**
 * An order, and the shop's answer, inside the conversation it belongs to.
 *
 * These are drawn from the farmer's order document rather than from the thread:
 * the conversation has the dealer's messages, and the order is its own record. A
 * request that has been answered therefore keeps its state in the thread even when
 * the shop's reply is a sentence rather than a structured row.
 */

const STATUS_KEY: Record<OrderStatus, MessageKey> = {
  requested: 'orders.status.requested',
  countered: 'orders.status.countered',
  accepted: 'orders.status.accepted',
  rejected: 'orders.status.rejected',
  completed: 'orders.status.completed',
};

const STATUS_TONE: Record<OrderStatus, string> = {
  requested: 'bg-muted text-muted-foreground',
  countered: 'bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-100',
  accepted: 'bg-brand-soft text-brand',
  rejected: 'bg-muted text-muted-foreground',
  completed: 'bg-brand-soft text-brand',
};

export function OrderCards({ shopId }: { shopId: string }) {
  const orders = useOrders();
  const rows = orders.forShop(shopId);
  if (rows.length === 0) return null;

  return (
    <section className="space-y-2 pt-3" aria-label="orders">
      {rows.map((order) => (
        <OrderWidget key={order.id} order={order} />
      ))}
    </section>
  );
}

export function OrderWidget({ order }: { order: Order }) {
  const { t, locale } = useLocale();
  const orders = useOrders();
  const [retrying, setRetrying] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const items = order.lines.slice(0, 3);

  const answer = async (accept: boolean) => {
    setBusy(accept ? 'accept' : 'decline');
    try {
      const done = accept ? await orders.acceptOffer(order.id) : await orders.declineOffer(order.id);
      if (!done) toast.error(t('orders.failed'));
      else toast.success(accept ? t('orders.offer.accepted') : t('orders.offer.declined'));
    } finally {
      setBusy(null);
    }
  };

  const retry = async () => {
    setRetrying(true);
    try {
      const sent = await orders.resend(order.id);
      toast[sent ? 'success' : 'error'](sent ? t('orders.sent') : t('orders.failed'));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <article className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="p-3.5">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
            {order.status === 'completed' ? (
              <PackageCheck className="size-4" aria-hidden />
            ) : (
              <ReceiptText className="size-4" aria-hidden />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <p className="truncate text-body font-medium">{t('orders.widget.title')}</p>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${STATUS_TONE[order.status]}`}
              >
                {t(STATUS_KEY[order.status])}
              </span>
            </div>

            <p className="mt-1 font-serif text-subheading lining-nums tabular-nums">
              {formatMoney(order.terms.total, locale, t)}
            </p>

            <ul className="mt-1 space-y-0.5">
              {items.map((line) => (
                <li key={line.productId} className="flex items-baseline justify-between gap-2 text-caption">
                  <span className="min-w-0 truncate text-muted-foreground">
                    {line.name} × {line.quantity}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatMoney(lineTotal(line), locale, t)}
                  </span>
                </li>
              ))}
              {order.lines.length > items.length ? (
                <li className="text-caption text-muted-foreground">
                  {t('orders.widget.more', { count: order.lines.length - items.length })}
                </li>
              ) : null}
            </ul>

            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-border pt-2 text-caption">
              <div className="flex min-w-0 items-center gap-1.5">
                <HandCoins className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <dt className="text-muted-foreground">
                  {order.terms.method === 'full' ? t('orders.pay.full') : t('orders.pay.credit')}
                </dt>
              </div>
              <div className="flex min-w-0 items-center justify-end gap-1.5">
                <dt className="text-muted-foreground">{t('orders.paidNow')}</dt>
                <dd className="tabular-nums">{formatMoney(order.terms.paidNow, locale, t)}</dd>
              </div>
              {order.terms.method === 'credit' ? (
                <>
                  <div className="flex min-w-0 items-center justify-end gap-1.5">
                    <dt className="text-muted-foreground">{t('orders.credit')}</dt>
                    <dd className="tabular-nums">{formatMoney(order.terms.credit, locale, t)}</dd>
                  </div>
                  {order.terms.dueDate ? (
                    <div className="flex min-w-0 items-center justify-end gap-1.5">
                      <CalendarClock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <dd className="tabular-nums">
                        {formatDay(new Date(`${order.terms.dueDate}T12:00:00`), locale)}
                      </dd>
                    </div>
                  ) : null}
                  {outstandingOf(order) > 0 ? (
                    <div className="col-span-2 flex items-center justify-end gap-1.5 text-amber-700 dark:text-amber-100">
                      <dt>{t('orders.outstanding')}</dt>
                      <dd className="font-medium tabular-nums">
                        {formatMoney(outstandingOf(order), locale, t)}
                      </dd>
                    </div>
                  ) : null}
                </>
              ) : null}
            </dl>

            {order.offer ? (
              <div className="mt-2.5 rounded-md bg-surface-inverted p-2.5 text-cream-50">
                <p className="text-caption font-medium">{t('orders.offer.title')}</p>
                <p className="mt-1 text-body-sm">
                  {t('orders.offer.terms', {
                    now: formatMoney(order.offer.paidNow, locale, t),
                    credit: formatMoney(order.offer.credit, locale, t),
                  })}
                </p>
                {order.offer.dueDate ? (
                  <p className="mt-0.5 text-caption text-cream-50/70">
                    {t('orders.offer.due', {
                      date: formatDay(new Date(`${order.offer.dueDate}T12:00:00`), locale),
                    })}
                  </p>
                ) : null}
                {order.offer.note ? (
                  <p className="mt-1 line-clamp-2 text-caption text-cream-50/80">{order.offer.note}</p>
                ) : null}
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    className="h-8 flex-1 rounded-full"
                    onClick={() => void answer(true)}
                    disabled={busy !== null}
                  >
                    {t('orders.offer.accept')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 flex-1 rounded-full border-cream-50/30 bg-transparent text-cream-50"
                    onClick={() => void answer(false)}
                    disabled={busy !== null}
                  >
                    {t('orders.offer.decline')}
                  </Button>
                </div>
              </div>
            ) : null}

            {!order.sent ? (
              <button
                type="button"
                onClick={() => void retry()}
                disabled={retrying}
                className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-caption font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-100"
              >
                <RotateCcw className="size-3" aria-hidden />
                {retrying ? t('orders.sending') : t('orders.notSent')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}
