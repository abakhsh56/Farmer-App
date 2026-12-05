import { CalendarClock, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';

import { DateField } from '@/components/ui/date-field';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatMoney } from '@/i18n/format';
import { addDaysISO, todayISO } from '@/orders/store';

/**
 * The part of an order that is not lines: how it is paid, when, and what the
 * farmer wants to say to the shop.
 *
 * It is one component because it is one promise. Buy Product and the cart both
 * send an order the shop can answer, and when each screen drew its own payment
 * tabs the two could disagree about what "credit" requires. Here the fields, the
 * validation and the amounts live together; a screen only supplies the total and
 * where the state is kept.
 */

export type PayMethod = 'full' | 'credit';

export type OrderTerms = {
  method: PayMethod;
  paidNow: string;
  dueDate: string;
  note: string;
};

export function orderTermsAmounts(total: number, paidNow: string) {
  const upfront = Math.max(0, Math.min(total, Math.round(Number(paidNow) || 0)));
  return { upfront, remaining: Math.max(0, total - upfront) };
}

/** What is still missing before a credit order may be sent, or null. */
export function orderTermsError(
  terms: Pick<OrderTerms, 'method' | 'paidNow' | 'dueDate'>,
  total: number,
): MessageKey | null {
  if (terms.method !== 'credit') return null;
  const { upfront } = orderTermsAmounts(total, terms.paidNow);
  if (upfront <= 0 || upfront >= total) return 'orders.error.upfront';
  if (!terms.dueDate) return 'orders.error.due';
  if (terms.dueDate <= todayISO()) return 'orders.error.duePast';
  return null;
}

export function OrderTermsFields({
  total,
  method,
  paidNow,
  dueDate,
  note,
  onMethod,
  onPaidNow,
  onDueDate,
  onNote,
  noteExtra,
  noteAction,
  idPrefix,
}: {
  total: number;
  method: PayMethod;
  paidNow: string;
  dueDate: string;
  note: string;
  onMethod: (next: PayMethod) => void;
  onPaidNow: (next: string) => void;
  onDueDate: (next: string) => void;
  onNote: (next: string) => void;
  /** The voice note, when the screen offers one, under the words field. */
  noteExtra?: ReactNode;
  /** A control inside the words field, such as the microphone. */
  noteAction?: ReactNode;
  /** Keeps the two screens' field ids distinct. */
  idPrefix: string;
}) {
  const { t, locale } = useLocale();
  const { remaining } = orderTermsAmounts(total, paidNow);

  return (
    <section className="mt-5 px-4">
      <p className="text-overline uppercase text-muted-foreground">{t('orders.buy.payment')}</p>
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
              onClick={() => onMethod(option.id)}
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
              <span className="mt-0.5 block text-caption text-muted-foreground">{option.note}</span>
            </button>
          );
        })}
      </div>

      {method === 'credit' ? (
        <div className="mt-3 space-y-3 rounded-lg border border-border bg-card p-3.5">
          <div>
            <label className="block text-caption text-muted-foreground" htmlFor={`${idPrefix}-paid-now`}>
              {t('orders.buy.paidNow')}
            </label>
            <input
              id={`${idPrefix}-paid-now`}
              inputMode="decimal"
              value={paidNow}
              onChange={(event) => onPaidNow(event.target.value)}
              placeholder="0"
              className="mt-1 h-11 w-full rounded-md bg-muted px-3.5 text-body tabular-nums"
            />
          </div>

          <div>
            <label className="block text-caption text-muted-foreground" htmlFor={`${idPrefix}-due-date`}>
              {t('orders.buy.dueDate')}
            </label>
            <DateField
              id={`${idPrefix}-due-date`}
              value={dueDate}
              min={addDaysISO(1)}
              onChange={onDueDate}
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

      {/* A note is optional, and it is the same field for cash and credit. */}
      <div className="mt-3">
        <label className="block text-caption text-muted-foreground" htmlFor={`${idPrefix}-note`}>
          {t('orders.note.label')}
        </label>
        <div className="relative mt-1">
          <textarea
            id={`${idPrefix}-note`}
            rows={3}
            value={note}
            onChange={(event) => onNote(event.target.value)}
            placeholder={t('orders.note.placeholder')}
            className="min-h-20 w-full resize-none rounded-md bg-muted px-3.5 py-2.5 pb-11 text-body"
          />
          {noteAction}
        </div>
        {noteExtra}
      </div>
    </section>
  );
}
