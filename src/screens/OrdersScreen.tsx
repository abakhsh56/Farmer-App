import {
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  Package,
  Pencil,
  ReceiptText,
  RotateCcw,
  Trash2,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { EmptyState } from '@/components/States';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatDay, formatMoney } from '@/i18n/format';
import { useOrders } from '@/orders/OrdersProvider';
import type { CreditScore, Order, OrderStatus } from '@/orders/store';
import { lineTotal, outstandingOf, paidOf } from '@/orders/store';

/**
 * Every request the farmer has placed, in the four states that matter to him.
 *
 * `Pending` is the shop's inbox, `In progress` is an answer that still needs a
 * delivery or a payment, `Completed` is settled, and `Closed` is a request that
 * did not go ahead. The order is not a chat message: it has its own detail, its
 * own terms and its own lock, which is why the row opens a sheet rather than a
 * bubble.
 */

type Tab = 'pending' | 'progress' | 'completed' | 'closed';

const TABS: ReadonlyArray<{ id: Tab; label: MessageKey }> = [
  { id: 'pending', label: 'orders.tab.pending' },
  { id: 'progress', label: 'orders.tab.progress' },
  { id: 'completed', label: 'orders.tab.completed' },
  { id: 'closed', label: 'orders.tab.closed' },
];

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

const BAND_KEY: Record<CreditScore['band'], MessageKey> = {
  building: 'orders.score.building',
  fair: 'orders.score.fair',
  good: 'orders.score.good',
  veryGood: 'orders.score.veryGood',
  excellent: 'orders.score.excellent',
};

function inTab(order: Order, tab: Tab): boolean {
  if (tab === 'pending') return order.status === 'requested';
  if (tab === 'progress') return order.status === 'accepted' || order.status === 'countered';
  if (tab === 'completed') return order.status === 'completed';
  return order.status === 'rejected';
}

export function OrdersScreen({
  onBack,
  onOpenScore,
  onBuyAgain,
  onEdit,
}: {
  onBack: () => void;
  onOpenScore: () => void;
  onBuyAgain: (order: Order) => void;
  onEdit: (order: Order) => void;
}) {
  const { t, locale } = useLocale();
  const orders = useOrders();
  const [tab, setTab] = useState<Tab>('pending');
  const [openId, setOpenId] = useState<string | null>(null);
  const open = openId ? orders.orderById(openId) : undefined;

  const counts = useMemo(
    () => ({
      pending: orders.data.orders.filter((order) => inTab(order, 'pending')).length,
      progress: orders.data.orders.filter((order) => inTab(order, 'progress')).length,
      completed: orders.data.orders.filter((order) => inTab(order, 'completed')).length,
      closed: orders.data.orders.filter((order) => inTab(order, 'closed')).length,
    }),
    [orders.data.orders],
  );

  const list = orders.data.orders.filter((order) => inTab(order, tab));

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
        <h1 className="min-w-0 flex-1 truncate text-title">{t('orders.title')}</h1>
      </header>

      <button
        type="button"
        onClick={onOpenScore}
        className="mx-4 mt-3 flex items-center gap-3 rounded-lg bg-surface-inverted p-3.5 text-start text-cream-50"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-white/10">
          <TrendingUp className="size-5 text-brand" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-caption text-cream-50/70">{t('orders.score.title')}</span>
          <span className="mt-0.5 flex items-baseline gap-2">
            <span className="text-heading tabular-nums">
              {orders.score.value === null ? '—' : orders.score.value}
            </span>
            <span className="text-caption text-cream-50/70">{t(BAND_KEY[orders.score.band])}</span>
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-cream-50/60 rtl:rotate-180" aria-hidden />
      </button>

      <div
        role="tablist"
        aria-label={t('orders.title')}
        className="mx-4 mt-4 flex gap-1.5 overflow-x-auto pb-1"
      >
        {TABS.map((entry) => {
          const active = tab === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(entry.id)}
              className={`shrink-0 rounded-full px-3.5 py-2 text-body-sm font-medium ${
                active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
              }`}
            >
              {t(entry.label)}
              <span className="ms-1.5 text-caption tabular-nums opacity-70">{counts[entry.id]}</span>
            </button>
          );
        })}
      </div>

      <section className="mt-3 px-4">
        {list.length === 0 ? (
          <EmptyState
            icon={ReceiptText}
            title={t(`orders.empty.${tab}` as MessageKey)}
            body={t('orders.empty.body')}
          />
        ) : (
          <ul className="space-y-2">
            {list.map((order) => (
              <li key={order.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(order.id)}
                  className="w-full rounded-lg border border-border bg-card p-3.5 text-start"
                >
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
                      <ReceiptText className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate text-body font-medium">{order.shopName}</p>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${STATUS_TONE[order.status]}`}
                        >
                          {t(STATUS_KEY[order.status])}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-caption text-muted-foreground">
                        {order.lines.map((line) => `${line.name} × ${line.quantity}`).join(' · ')}
                      </p>
                      <p className="mt-1 flex items-baseline justify-between gap-2">
                        <span className="text-body font-medium tabular-nums">
                          {formatMoney(order.terms.total, locale, t)}
                        </span>
                        <span className="text-caption text-muted-foreground">
                          {formatDay(new Date(order.createdAt), locale)}
                        </span>
                      </p>
                      {order.terms.method === 'credit' ? (
                        <p className="mt-0.5 text-caption text-amber-700 dark:text-amber-100">
                          {t('orders.credit')} {formatMoney(order.terms.credit, locale, t)}
                          {order.terms.dueDate
                            ? ` · ${formatDay(new Date(`${order.terms.dueDate}T12:00:00`), locale)}`
                            : ''}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Sheet open={open !== undefined} onOpenChange={(next) => (next ? undefined : setOpenId(null))}>
        <SheetContent side="bottom" className="mx-auto max-h-[92dvh] w-full max-w-[430px] overflow-y-auto">
          {open ? (
            <OrderDetail
              order={open}
              onClose={() => setOpenId(null)}
              onBuyAgain={() => {
                setOpenId(null);
                onBuyAgain(open);
              }}
              onEdit={() => {
                setOpenId(null);
                onEdit(open);
              }}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function OrderDetail({
  order,
  onClose,
  onBuyAgain,
  onEdit,
}: {
  order: Order;
  onClose: () => void;
  onBuyAgain: () => void;
  onEdit: () => void;
}) {
  const { t, locale } = useLocale();
  const orders = useOrders();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [payment, setPayment] = useState('');
  const [busy, setBusy] = useState(false);
  const outstanding = outstandingOf(order);

  const accept = async () => {
    setBusy(true);
    try {
      const ok = await orders.acceptOffer(order.id);
      if (ok) toast.success(t('orders.offer.accepted'));
      else toast.error(t('orders.failed'));
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    setBusy(true);
    try {
      const ok = await orders.declineOffer(order.id);
      if (ok) toast.success(t('orders.offer.declined'));
      else toast.error(t('orders.failed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      const ok = await orders.remove(order.id);
      if (ok) {
        toast.success(t('orders.deleted'));
        onClose();
      } else toast.error(t('orders.error.locked'));
    } finally {
      setBusy(false);
    }
  };

  const pay = async () => {
    const amount = Number(payment.replace(/[^0-9.]/g, ''));
    setBusy(true);
    try {
      const paid = await orders.pay(order.id, amount);
      if (paid > 0) {
        toast.success(t('orders.payment.recorded'));
        setPayment('');
      } else {
        toast.error(t('orders.payment.invalid'));
      }
    } finally {
      setBusy(false);
    }
  };

  const complete = async () => {
    setBusy(true);
    try {
      const ok = await orders.complete(order.id);
      if (ok) toast.success(t('orders.completed'));
      else toast.error(t('orders.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <SheetHeader>
        <SheetTitle className="text-start">{order.shopName}</SheetTitle>
      </SheetHeader>

      <div className="space-y-4 px-4 pb-6">
        <div className="flex items-center justify-between gap-2">
          <span className={`rounded-full px-2.5 py-1 text-caption font-medium ${STATUS_TONE[order.status]}`}>
            {t(STATUS_KEY[order.status])}
          </span>
          <span className="text-caption text-muted-foreground">
            {formatDay(new Date(order.createdAt), locale)}
          </span>
        </div>

        <div>
          <p className="text-caption text-muted-foreground">{t('orders.buy.products')}</p>
          <ul className="mt-1.5 divide-y divide-border rounded-lg border border-border bg-card">
            {order.lines.map((line) => (
              <li key={line.productId} className="flex items-center gap-3 px-3 py-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
                  <Package className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body-sm font-medium">{line.name}</span>
                  <span className="mt-0.5 block text-caption text-muted-foreground">
                    {[line.brand, line.packSize].filter(Boolean).join(' · ')} · × {line.quantity}
                  </span>
                </span>
                <span className="shrink-0 text-label tabular-nums">
                  {formatMoney(lineTotal(line), locale, t)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <dl className="space-y-1.5 rounded-lg border border-border bg-card p-3.5">
          <div className="flex items-baseline justify-between">
            <dt className="text-body-sm text-muted-foreground">{t('orders.total')}</dt>
            <dd className="text-body font-medium tabular-nums">
              {formatMoney(order.terms.total, locale, t)}
            </dd>
          </div>
          <div className="flex items-baseline justify-between">
            <dt className="text-body-sm text-muted-foreground">
              {order.terms.method === 'full' ? t('orders.pay.full') : t('orders.paidNow')}
            </dt>
            <dd className="text-body-sm tabular-nums">
              {formatMoney(order.terms.paidNow, locale, t)}
            </dd>
          </div>
          {order.terms.method === 'credit' ? (
            <>
              <div className="flex items-baseline justify-between">
                <dt className="text-body-sm text-muted-foreground">{t('orders.credit')}</dt>
                <dd className="text-body-sm tabular-nums">
                  {formatMoney(order.terms.credit, locale, t)}
                </dd>
              </div>
              {order.terms.dueDate ? (
                <div className="flex items-baseline justify-between">
                  <dt className="inline-flex items-center gap-1.5 text-body-sm text-muted-foreground">
                    <CalendarClock className="size-3.5" aria-hidden />
                    {t('orders.buy.dueDate')}
                  </dt>
                  <dd className="text-body-sm tabular-nums">
                    {formatDay(new Date(`${order.terms.dueDate}T12:00:00`), locale)}
                  </dd>
                </div>
              ) : null}
              {paidOf(order) > 0 ? (
                <div className="flex items-baseline justify-between">
                  <dt className="text-body-sm text-muted-foreground">{t('orders.payment.paid')}</dt>
                  <dd className="text-body-sm tabular-nums">
                    {formatMoney(paidOf(order), locale, t)}
                  </dd>
                </div>
              ) : null}
              {outstanding > 0 ? (
                <div className="flex items-baseline justify-between border-t border-border pt-1.5">
                  <dt className="text-body-sm font-medium">{t('orders.outstanding')}</dt>
                  <dd className="text-body font-medium tabular-nums text-amber-700 dark:text-amber-100">
                    {formatMoney(outstanding, locale, t)}
                  </dd>
                </div>
              ) : null}
            </>
          ) : null}
        </dl>

        {order.note ? (
          <div className="rounded-lg border border-border bg-card p-3.5">
            <p className="text-caption text-muted-foreground">{t('orders.note.title')}</p>
            <p className="mt-1 whitespace-pre-line text-body-sm">{order.note}</p>
          </div>
        ) : null}

        {order.offer ? (
          <div className="rounded-lg bg-surface-inverted p-3.5 text-cream-50">
            <p className="text-body font-medium">{t('orders.offer.title')}</p>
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
              <p className="mt-1 text-caption text-cream-50/80">{order.offer.note}</p>
            ) : null}
            <div className="mt-2.5 flex gap-2">
              <Button size="sm" className="h-9 flex-1 rounded-full" onClick={() => void accept()} disabled={busy}>
                {t('orders.offer.accept')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-9 flex-1 rounded-full border-cream-50/30 bg-transparent text-cream-50"
                onClick={() => void decline()}
                disabled={busy}
              >
                {t('orders.offer.decline')}
              </Button>
            </div>
          </div>
        ) : null}

        {order.status === 'accepted' && order.terms.method === 'credit' && outstanding > 0 ? (
          <div className="rounded-lg border border-border bg-card p-3.5">
            <p className="text-body font-medium">{t('orders.payment.title')}</p>
            <p className="mt-0.5 text-caption text-muted-foreground">{t('orders.payment.body')}</p>
            <div className="mt-2 flex gap-2">
              <input
                inputMode="decimal"
                value={payment}
                onChange={(event) => setPayment(event.target.value)}
                placeholder={String(outstanding)}
                aria-label={t('orders.payment.amount')}
                className="h-10 min-w-0 flex-1 rounded-md bg-muted px-3 text-body tabular-nums"
              />
              <Button className="h-10 shrink-0 rounded-full" onClick={() => void pay()} disabled={busy}>
                <Wallet className="size-4" aria-hidden />
                {t('orders.payment.record')}
              </Button>
            </div>
          </div>
        ) : null}

        {order.status === 'accepted' && order.terms.method === 'full' ? (
          <Button className="h-11 w-full rounded-full" onClick={() => void complete()} disabled={busy}>
            <CheckCircle2 className="size-4" aria-hidden />
            {t('orders.complete')}
          </Button>
        ) : null}

        {!order.sent ? (
          <button
            type="button"
            onClick={() => {
              void orders.resend(order.id).then((sent) => {
                toast[sent ? 'success' : 'error'](sent ? t('orders.sent') : t('orders.failed'));
              });
            }}
            className="flex w-full items-center gap-2 rounded-md bg-amber-50 px-3 py-2.5 text-start text-caption text-amber-800 dark:bg-amber-500/20 dark:text-amber-100"
          >
            <RotateCcw className="size-3.5 shrink-0" aria-hidden />
            {t('orders.notSentBody')}
          </button>
        ) : null}

        <div>
          <p className="text-caption text-muted-foreground">{t('orders.timeline')}</p>
          <ul className="mt-1.5 space-y-1.5">
            {order.events.map((event, index) => (
              <li key={`${event.type}-${event.at}-${index}`} className="flex items-center gap-2 text-body-sm">
                {event.type === 'accepted' || event.type === 'payment' || event.type === 'completed' ? (
                  <CheckCircle2 className="size-3.5 shrink-0 text-brand" aria-hidden />
                ) : event.type === 'rejected' || event.type === 'countered' ? (
                  <CircleAlert className="size-3.5 shrink-0 text-amber-600" aria-hidden />
                ) : (
                  <Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="flex-1">{t(`orders.event.${event.type}` as MessageKey)}</span>
                <span className="shrink-0 text-caption text-muted-foreground">
                  {formatDay(new Date(event.at), locale)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-wrap gap-2">
          {order.status === 'completed' ? (
            <Button className="h-11 flex-1 rounded-full" onClick={onBuyAgain}>
              <RotateCcw className="size-4" aria-hidden />
              {t('orders.buyAgain')}
            </Button>
          ) : null}
          {order.status === 'requested' ? (
            <>
              <Button variant="outline" className="h-11 flex-1 rounded-full" onClick={onEdit}>
                <Pencil className="size-4" aria-hidden />
                {t('orders.edit')}
              </Button>
              {confirmDelete ? (
                <Button
                  variant="outline"
                  className="h-11 flex-1 rounded-full border-destructive text-destructive"
                  onClick={() => void remove()}
                  disabled={busy}
                >
                  <Trash2 className="size-4" aria-hidden />
                  {t('orders.deleteConfirm')}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="h-11 rounded-full"
                  onClick={() => setConfirmDelete(true)}
                  aria-label={t('orders.delete')}
                >
                  <Trash2 className="size-4 text-destructive" aria-hidden />
                </Button>
              )}
            </>
          ) : null}
        </div>

        {order.status !== 'requested' ? (
          <p className="text-caption text-muted-foreground">{t('orders.lockedNote')}</p>
        ) : null}
      </div>
    </div>
  );
}
