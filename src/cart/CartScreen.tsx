import { CalendarClock, ChevronLeft, Minus, Package, Plus, ShieldCheck, Trash2, Wallet } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { useCart } from '@/cart/CartProvider';
import { EmptyState } from '@/components/States';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatMoney } from '@/i18n/format';
import { initialsOf } from '@/lib/initials';
import { useOrders } from '@/orders/OrdersProvider';
import { addDaysISO, lineTotal, todayISO, type OrderDraft, type OrderLine } from '@/orders/store';
import { useSession } from '@/session/SessionProvider';

/**
 * The cart, as a page.
 *
 * It is the Buy Product screen with one half missing: the shelf is not shown,
 * because the farmer has already picked. What is left is what that screen asks
 * at the end — how to pay, a note, the lines, the total and the one button that
 * sends the order — so the terms are the same object the shop receives.
 *
 * A cart belongs to one shop; the request goes there. A line without a price is
 * shown as unknown and stops the send, rather than being quietly dropped or
 * given a figure this app made up.
 */
export function CartScreen({
  onBack,
  onDone,
}: {
  onBack: () => void;
  onDone: (orderId: string) => void;
}) {
  const { t, locale } = useLocale();
  const cart = useCart();
  const orders = useOrders();
  const { requestIdentity } = useSession();

  const [method, setMethod] = useState<'full' | 'credit'>('full');
  const [paidNow, setPaidNow] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  const [saving, setSaving] = useState(false);

  const shopName = cart.items[0]?.dealerName ?? '';
  const lines: OrderLine[] = cart.items.map((entry) => ({
    productId: entry.productId,
    name: entry.name,
    brand: entry.brand ?? null,
    packSize: entry.packSize,
    unitPrice: entry.unitPrice ?? 0,
    quantity: entry.qty,
  }));
  const total = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  const upfront = Math.max(0, Math.min(total, Math.round(Number(paidNow) || 0)));
  const remaining = Math.max(0, total - upfront);

  const commit = async () => {
    if (lines.length === 0) {
      setError('orders.error.empty');
      return;
    }
    if (lines.some((line) => line.unitPrice <= 0)) {
      setError('orders.error.unpriced');
      return;
    }
    if (method === 'credit') {
      if (upfront <= 0 || upfront >= total) {
        setError('orders.error.upfront');
        return;
      }
      if (!dueDate) {
        setError('orders.error.due');
        return;
      }
      if (dueDate <= todayISO()) {
        setError('orders.error.duePast');
        return;
      }
    }

    const draft: OrderDraft = {
      shopId: cart.shopId as string,
      shopName,
      lines,
      method,
      paidNow: method === 'credit' ? upfront : total,
      dueDate: method === 'credit' ? dueDate : null,
      note: note.trim() || null,
    };

    setSaving(true);
    try {
      const result = await orders.place(draft);
      toast[result.sent ? 'success' : 'info'](
        result.sent ? t('orders.placed') : t('orders.placedLocal'),
      );
      cart.clear();
      onDone(result.orderId);
    } finally {
      setSaving(false);
    }
  };

  const submit = () => {
    setError(null);
    requestIdentity(() => {
      void commit();
    }, 'session.why.credit');
  };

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
        <div className="min-w-0">
          <h1 className="truncate text-title">{t('cart.title')}</h1>
          {shopName ? <p className="truncate text-caption text-muted-foreground">{shopName}</p> : null}
        </div>
      </header>

      {lines.length === 0 ? (
        <div className="px-4 pt-6">
          <EmptyState
            icon={Package}
            title={t('cart.emptyTitle')}
            body={t('cart.empty')}
            action={
              <Button variant="outline" className="h-11 rounded-full" onClick={onBack}>
                {t('cart.keepShopping')}
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <section className="mt-4 px-4">
            <ul className="space-y-2">
              {cart.items.map((entry) => (
                <li
                  key={entry.key}
                  className="flex items-center gap-3 rounded-lg border border-border bg-card p-2.5"
                >
                  <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-md bg-brand-soft text-caption font-medium text-brand">
                    {entry.imageUrl ? (
                      <img src={entry.imageUrl} alt="" className="size-full object-cover" />
                    ) : (
                      initialsOf(entry.name)
                    )}
                  </span>

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body-sm font-medium">{entry.name}</p>
                    <p className="mt-0.5 truncate text-caption text-muted-foreground">
                      {[entry.brand, entry.packSize].filter(Boolean).join(' · ') ||
                        t('dealer.products.unknownQty')}
                    </p>
                    <p className="mt-0.5 text-label tabular-nums">
                      {entry.unitPrice !== null
                        ? formatMoney(entry.unitPrice, locale, t)
                        : t('orders.buy.unpriced')}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => cart.setQty(entry.key, entry.qty - 1)}
                      aria-label={
                        entry.qty > 1 ? t('cart.less') : t('cart.remove')
                      }
                      className="grid size-7 place-items-center rounded-full bg-muted"
                    >
                      {entry.qty > 1 ? (
                        <Minus className="size-3.5" aria-hidden />
                      ) : (
                        <Trash2 className="size-3.5" aria-hidden />
                      )}
                    </button>
                    <span className="w-5 text-center text-body-sm tabular-nums">{entry.qty}</span>
                    <button
                      type="button"
                      onClick={() => cart.setQty(entry.key, entry.qty + 1)}
                      aria-label={t('cart.more')}
                      className="grid size-7 place-items-center rounded-full bg-muted"
                    >
                      <Plus className="size-3.5" aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section className="mt-5 px-4">
            <p className="text-overline uppercase text-muted-foreground">
              {t('orders.buy.payment')}
            </p>
            <div
              role="tablist"
              aria-label={t('orders.buy.payment')}
              className="mt-2 grid grid-cols-2 gap-2"
            >
              {(
                [
                  { id: 'full' as const, label: t('orders.pay.full'), note: t('orders.pay.fullNote') },
                  { id: 'credit' as const, label: t('orders.pay.credit'), note: t('orders.pay.creditNote') },
                ]
              ).map((option) => {
                const active = method === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setMethod(option.id);
                      setError(null);
                    }}
                    className={`rounded-lg border p-3 text-start ${
                      active ? 'border-brand bg-brand-soft' : 'border-border bg-card'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-body-sm font-medium">
                      {option.id === 'full' ? (
                        <Wallet className="size-3.5 text-brand" aria-hidden />
                      ) : (
                        <CalendarClock className="size-3.5 text-brand" aria-hidden />
                      )}
                      {option.label}
                    </span>
                    <span className="mt-0.5 block text-caption text-muted-foreground">
                      {option.note}
                    </span>
                  </button>
                );
              })}
            </div>

            {method === 'credit' ? (
              <div className="mt-3 space-y-3 rounded-lg border border-border bg-card p-3.5">
                <div>
                  <label className="block text-caption text-muted-foreground" htmlFor="cart-paid-now">
                    {t('orders.buy.paidNow')}
                  </label>
                  <input
                    id="cart-paid-now"
                    inputMode="decimal"
                    value={paidNow}
                    onChange={(event) => setPaidNow(event.target.value)}
                    placeholder="0"
                    className="mt-1 h-11 w-full rounded-md bg-muted px-3.5 text-body tabular-nums"
                  />
                </div>

                <div>
                  <label className="block text-caption text-muted-foreground" htmlFor="cart-due-date">
                    {t('orders.buy.dueDate')}
                  </label>
                  <DateField
                    id="cart-due-date"
                    value={dueDate}
                    min={addDaysISO(1)}
                    onChange={(next) => {
                      setDueDate(next);
                      setError(null);
                    }}
                    ariaLabel={t('orders.buy.dueDate')}
                  />
                </div>

                <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2.5">
                  <span className="text-caption text-muted-foreground">{t('orders.credit')}</span>
                  <span className="text-body font-medium tabular-nums">
                    {formatMoney(remaining, locale, t)}
                  </span>
                </div>
              </div>
            ) : null}

            <div className="mt-3">
              <label className="block text-caption text-muted-foreground" htmlFor="cart-note">
                {t('orders.note.label')}
              </label>
              <textarea
                id="cart-note"
                rows={3}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder={t('orders.note.placeholder')}
                className="mt-1 min-h-20 w-full resize-none rounded-md bg-muted px-3.5 py-2.5 text-body"
              />
            </div>
          </section>

          <section className="mt-5 px-4">
            <div className="rounded-lg border border-border bg-card p-3.5">
              <p className="text-caption text-muted-foreground">{t('orders.buy.summary')}</p>
              <ul className="mt-1.5 space-y-1">
                {lines.map((line) => (
                  <li
                    key={line.productId}
                    className="flex items-baseline justify-between gap-2 text-body-sm"
                  >
                    <span className="min-w-0 truncate">
                      {line.name} × {line.quantity}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {formatMoney(lineTotal(line), locale, t)}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-2.5 flex items-baseline justify-between border-t border-border pt-2.5">
                <span className="text-body font-medium">{t('orders.total')}</span>
                <span className="text-heading tabular-nums">{formatMoney(total, locale, t)}</span>
              </div>
              {method === 'credit' && total > 0 ? (
                <div className="mt-1 flex items-baseline justify-between text-caption">
                  <span className="text-muted-foreground">
                    {t('orders.buy.payNowOf', { amount: formatMoney(upfront, locale, t) })}
                  </span>
                  <span className="tabular-nums text-amber-700 dark:text-amber-100">
                    {t('orders.credit')} {formatMoney(remaining, locale, t)}
                  </span>
                </div>
              ) : null}
            </div>

            {error ? (
              <p
                role="alert"
                className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-caption text-amber-800 dark:bg-amber-500/20 dark:text-amber-100"
              >
                {t(error)}
              </p>
            ) : null}

            <p className="mt-2 flex items-start gap-1.5 text-caption text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {t('orders.buy.consent')}
            </p>

            <Button className="mt-3 h-12 w-full rounded-full" onClick={submit} disabled={saving}>
              {saving ? t('orders.sending') : t('orders.buy.place')}
            </Button>
          </section>
        </>
      )}
    </div>
  );
}
