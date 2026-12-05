import {
  CalendarClock,
  ChevronRight,
  HandCoins,
  PackageCheck,
  Pencil,
  ReceiptText,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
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

export function OrderCards({
  shopId,
  onEdit,
}: {
  shopId: string;
  /** Opens the order form for a request the shop has not answered yet. */
  onEdit?: (order: Order) => void;
}) {
  const orders = useOrders();
  const rows = orders.forShop(shopId);
  if (rows.length === 0) return null;

  return (
    <section className="space-y-2 pt-3" aria-label="orders">
      {rows.map((order) => (
        <OrderWidget key={order.id} order={order} onEdit={onEdit} />
      ))}
    </section>
  );
}

/** The payment, credit and outstanding rows shared by the card and its sheet. */
function PaymentRows({ order }: { order: Order }) {
  const { t, locale } = useLocale();
  return (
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
  );
}

export function OrderWidget({
  order,
  onEdit,
}: {
  order: Order;
  onEdit?: (order: Order) => void;
}) {
  const { t, locale } = useLocale();
  const orders = useOrders();
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'decline' | 'cancel' | null>(null);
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

  /*
   * Cancelling is the same removal the order page offers: the row is the farmer's
   * own request until the shop answers, so it can be withdrawn here too. The sheet
   * closes on success; a shop that has already answered leaves the order in place
   * and the toast says why.
   */
  const cancel = async () => {
    setBusy('cancel');
    try {
      const ok = await orders.remove(order.id);
      if (ok) {
        toast.success(t('orders.deleted'));
        setOpen(false);
      } else {
        toast.error(t('orders.error.locked'));
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <article className="overflow-hidden rounded-lg border border-border bg-card">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`${t('orders.widget.title')}. ${t('orders.detailHint')}`}
          className="block w-full p-3.5 text-start"
        >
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
                  <li
                    key={line.productId}
                    className="flex items-baseline justify-between gap-2 text-caption"
                  >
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

              <PaymentRows order={order} />

              <p className="mt-2 inline-flex items-center gap-1 text-caption text-brand">
                {t('orders.widget.open')}
                <ChevronRight className="size-3.5" aria-hidden />
              </p>
            </div>
          </div>
        </button>

        {order.offer || !order.sent ? (
          <div className="px-3.5 pb-3.5">
            {order.offer ? (
              <div className="rounded-md bg-surface-inverted p-2.5 text-cream-50">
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
        ) : null}
      </article>

      {/*
       * The order itself, one tap away, with the same two actions the order page
       * has. It is a Radix sheet, so a tap on the dimmed area outside it closes it
       * as well as the close button does.
       */}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          /*
           * A bottom sheet, not a page: the header stays put, the middle scrolls
           * on a short screen, and the actions stay reachable at the bottom with
           * the same 16px side padding everywhere. The close cross is reserved
           * for with `pe-12` on the header so it never sits on the status pill.
           */
          className="mx-auto flex max-h-[92dvh] w-full max-w-[430px] flex-col gap-0 overflow-hidden rounded-t-2xl p-0"
        >
          <div className="shrink-0 border-b border-border px-4 pb-4 pt-5 pe-12">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <SheetTitle className="truncate text-subheading">
                  {t('orders.widget.title')}
                </SheetTitle>
                <SheetDescription className="mt-0.5 truncate text-caption">
                  {order.shopName}
                </SheetDescription>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${STATUS_TONE[order.status]}`}
              >
                {t(STATUS_KEY[order.status])}
              </span>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
          <p className="font-serif text-heading lining-nums tabular-nums">
            {formatMoney(order.terms.total, locale, t)}
          </p>
          <p className="mt-1 text-caption text-muted-foreground">
            {formatDay(new Date(order.createdAt), locale)}
          </p>

          <ul className="mt-4 space-y-3 border-t border-border pt-4">
            {order.lines.map((line) => (
              <li key={line.productId} className="flex items-baseline justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-body-sm">{line.name}</p>
                  <p className="text-caption text-muted-foreground">
                    {[line.brand, line.packSize, `× ${line.quantity}`].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span className="shrink-0 text-body-sm tabular-nums">
                  {formatMoney(lineTotal(line), locale, t)}
                </span>
              </li>
            ))}
          </ul>

          {order.note ? (
            <div className="mt-3">
              <p className="text-caption text-muted-foreground">{t('chat.request.yourWords')}</p>
              <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-body-sm leading-relaxed">
                {order.note}
              </p>
            </div>
          ) : null}

          {order.offer ? (
            <div className="mt-3 rounded-md bg-surface-inverted p-3 text-cream-50">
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
              {/* The counteroffer is answered here too: the sheet replaced the
                  card that used to be the only place its buttons lived. */}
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

          <PaymentRows order={order} />

          {/*
           * The actions own a column, not a row: two labels this long clipped
           * against each other on a phone. Each is full width, with 32px of air
           * above and below the group, and a plain Close is always the last way
           * out — the same as the sheet's own close button.
           */}
          </div>

          <div className="shrink-0 border-t border-border bg-card px-4 pb-[calc(env(safe-area-inset-bottom)+2rem)] pt-8 dark:bg-ink-800">
          <div className="flex flex-col gap-3">
            {order.status === 'requested' ? (
              <>
                <Button
                  variant="outline"
                  className="h-11 w-full rounded-full"
                  onClick={() => {
                    setOpen(false);
                    onEdit?.(order);
                  }}
                  disabled={!onEdit}
                >
                  <Pencil className="size-4" aria-hidden />
                  {t('orders.edit')}
                </Button>
                <Button
                  variant="outline"
                  className="h-11 w-full rounded-full border-destructive text-destructive"
                  onClick={() => void cancel()}
                  disabled={busy !== null}
                >
                  <Trash2 className="size-4" aria-hidden />
                  {busy === 'cancel' ? t('orders.sending') : t('orders.cancel')}
                </Button>
              </>
            ) : null}
            <Button
              variant="ghost"
              className="h-11 w-full rounded-full text-brand"
              onClick={() => setOpen(false)}
            >
              {t('common.close')}
            </Button>
          </div>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
