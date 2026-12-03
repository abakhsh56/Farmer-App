import { CalendarClock, Check, ChevronLeft, Mic, Minus, Package, Plus, ShieldCheck, Trash2, Wallet } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, LoadingState } from '@/components/States';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatMoney } from '@/i18n/format';
import { useDealerProducts } from '@/services/hooks';
import { useSession } from '@/session/SessionProvider';
import { useOrders } from '@/orders/OrdersProvider';
import { addDaysISO, lineTotal, todayISO, type OrderDraft, type OrderLine } from '@/orders/store';
import { useShopApi } from '@/shop/ShopApiProvider';
import { VoiceComposer, useRecorderFailureText } from '@/chat/VoiceComposer';
import { useVoiceRecorder, type PendingRecording } from '@/chat/useVoiceRecorder';
import { formatDuration, voiceMimeTypeFor, voiceRecordingSupported } from '@/shop/api/media';

/**
 * Buy Product — one shop's shelf, a basket, and the two ways to pay for it.
 *
 * The screen is reached from a shop, from a product and from a completed order
 * (Buy again), and those three doors land on the same form. That is deliberate:
 * the terms a farmer agrees to, the total he is shown and the order the dealer
 * receives must be the same object whichever door he came through.
 *
 * Prices are the listings' own. A listing with no published price is not silently
 * skipped and not given a made-up figure: it is shown, marked as unpriced, and the
 * farmer can still message the shop about it. Credit needs both an upfront amount
 * and a date, because a credit record without a due date is a number nobody can
 * act on.
 */

export type BuyProductTarget = {
  dealerId: string;
  shopName: string;
  /** A product the farmer tapped, preselected in the basket. */
  initialProductId?: string | null;
  /** The basket of a completed order, for Buy again. */
  initialLines?: OrderLine[];
  /** Editing a request the shop has not answered yet. */
  editOrderId?: string | null;
};

export function BuyProductScreen({
  target,
  onBack,
  onDone,
}: {
  target: BuyProductTarget;
  onBack: () => void;
  onDone: (orderId: string) => void;
}) {
  const { t, locale } = useLocale();
  const products = useDealerProducts(target.dealerId);
  const orders = useOrders();
  const shop = useShopApi();
  const { requestIdentity } = useSession();
  const editing = target.editOrderId ? orders.orderById(target.editOrderId) : undefined;

  const [quantity, setQuantity] = useState<Record<string, number>>(() => {
    if (target.initialLines) {
      return Object.fromEntries(target.initialLines.map((line) => [line.productId, line.quantity]));
    }
    if (editing) {
      return Object.fromEntries(editing.lines.map((line) => [line.productId, line.quantity]));
    }
    return target.initialProductId ? { [target.initialProductId]: 1 } : {};
  });
  const [method, setMethod] = useState<'full' | 'credit'>(editing?.terms.method ?? 'full');
  const [paidNow, setPaidNow] = useState(
    editing?.terms.method === 'credit' ? String(editing.terms.paidNow) : '',
  );
  const [dueDate, setDueDate] = useState(editing?.terms.dueDate ?? '');
  const [note, setNote] = useState(editing?.note ?? '');
  const [voice, setVoice] = useState<PendingRecording | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [saving, setSaving] = useState(false);
  const recorder = useVoiceRecorder();
  const recorderError = useRecorderFailureText(recorder.failure);
  const canRecord = voiceRecordingSupported() && shop.mediaSupported;

  /* An edited order keeps lines the shop no longer lists, so the farmer is not
     silently charged for a different basket than the one he opened. */
  const catalogue = useMemo<OrderLine[]>(() => {
    const rows: OrderLine[] = products.data.map((product) => ({
      productId: product.id,
      name: product.name,
      brand: product.brand,
      packSize: product.packSize,
      unitPrice: product.unitPrice ?? 0,
      quantity: 0,
    }));
    for (const line of [...(target.initialLines ?? []), ...(editing?.lines ?? [])]) {
      if (!rows.some((row) => row.productId === line.productId)) rows.push(line);
    }
    return rows;
  }, [editing?.lines, products.data, target.initialLines]);

  const selected = catalogue
    .filter((line) => (quantity[line.productId] ?? 0) > 0)
    .map((line) => ({ ...line, quantity: quantity[line.productId] ?? 0 }));

  const total = selected.reduce((sum, line) => sum + lineTotal(line), 0);
  const upfront = Math.max(0, Math.min(total, Math.round(Number(paidNow) || 0)));
  const remaining = Math.max(0, total - upfront);
  const canPay = (line: OrderLine) => line.unitPrice > 0;

  const toggle = (line: OrderLine) => {
    if (!canPay(line)) return;
    setError(null);
    setQuantity((current) => {
      const next = { ...current };
      if ((next[line.productId] ?? 0) > 0) delete next[line.productId];
      else next[line.productId] = 1;
      return next;
    });
  };

  const step = (line: OrderLine, delta: number) => {
    setQuantity((current) => {
      const value = Math.max(0, (current[line.productId] ?? 0) + delta);
      const next = { ...current };
      if (value === 0) delete next[line.productId];
      else next[line.productId] = value;
      return next;
    });
  };

  const attach = (recording: PendingRecording) => {
    setVoice(recording);
    recorder.take();
  };

  const commit = async () => {
    if (selected.length === 0) {
      setError('orders.error.empty');
      return;
    }
    if (selected.some((line) => line.unitPrice <= 0)) {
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
      shopId: target.dealerId,
      shopName: target.shopName,
      lines: selected,
      method,
      paidNow: method === 'credit' ? upfront : total,
      dueDate: method === 'credit' ? dueDate : null,
      note: note.trim() || null,
    };

    setSaving(true);
    try {
      if (editing) {
        const ok = await orders.edit(editing.id, draft);
        if (!ok) {
          toast.error(t('orders.error.locked'));
          return;
        }
        toast.success(t('orders.updated'));
        onDone(editing.id);
        return;
      }
      const result = await orders.place(draft);
      toast[result.sent ? 'success' : 'info'](
        result.sent ? t('orders.placed') : t('orders.placedLocal'),
      );
      if (voice && result.sent) {
        const opened = await shop.openShopConversation(target.dealerId);
        if (opened) {
          const delivered = await shop.sendMedia({
            kind: 'voice',
            blob: voice.blob,
            mimeType: voiceMimeTypeFor(voice.mimeType),
            durationMs: voice.durationMs,
          });
          if (!delivered) toast.error(t('orders.voiceFailed'));
        }
      }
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
          <h1 className="truncate text-title">{t('orders.buy.title')}</h1>
          <p className="truncate text-caption text-muted-foreground">{target.shopName}</p>
        </div>
      </header>

      <section className="mt-4 px-4">
        <p className="text-overline uppercase text-muted-foreground">{t('orders.buy.products')}</p>

        {products.status === 'loading' ? (
          <LoadingState label={t('rates.loading')} rows={3} />
        ) : products.status === 'error' ? (
          <EmptyState
            icon={Package}
            title={t('orders.buy.unavailable')}
            body={products.error ?? t('otp.network')}
            action={
              <Button variant="outline" className="h-11 rounded-full" onClick={products.retry}>
                {t('common.tryAgain')}
              </Button>
            }
          />
        ) : catalogue.length === 0 ? (
          <EmptyState
            icon={Package}
            title={t('orders.buy.noProducts')}
            body={t('orders.buy.noProductsBody')}
          />
        ) : (
          <ul className="mt-2 space-y-2">
            {catalogue.map((line) => {
              const count = quantity[line.productId] ?? 0;
              const on = count > 0;
              const payable = canPay(line);
              return (
                <li key={line.productId}>
                  <div
                    className={`flex items-center gap-3 rounded-lg border p-2.5 ${
                      on ? 'border-brand bg-brand-soft/40' : 'border-border bg-card'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggle(line)}
                      disabled={!payable}
                      aria-pressed={on}
                      aria-label={t('orders.buy.select', { name: line.name })}
                      className={`grid size-6 shrink-0 place-items-center rounded-full border ${
                        on
                          ? 'border-brand bg-brand text-brand-foreground'
                          : 'border-ink-300 text-transparent'
                      } disabled:opacity-40`}
                    >
                      <Check className="size-3.5" aria-hidden />
                    </button>

                    <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-md bg-brand-soft text-caption font-medium text-brand">
                      {line.name.slice(0, 2).toUpperCase()}
                    </span>

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body-sm font-medium">{line.name}</p>
                      <p className="mt-0.5 truncate text-caption text-muted-foreground">
                        {[line.brand, line.packSize].filter(Boolean).join(' · ') ||
                          t('dealer.products.unknownQty')}
                      </p>
                      <p className="mt-0.5 text-label tabular-nums">
                        {payable
                          ? formatMoney(line.unitPrice, locale, t)
                          : t('orders.buy.unpriced')}
                      </p>
                    </div>

                    {on ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => step(line, -1)}
                          aria-label={t('orders.buy.less', { name: line.name })}
                          className="grid size-7 place-items-center rounded-full bg-background"
                        >
                          <Minus className="size-3.5" aria-hidden />
                        </button>
                        <span className="w-5 text-center text-body-sm tabular-nums">{count}</span>
                        <button
                          type="button"
                          onClick={() => step(line, 1)}
                          aria-label={t('orders.buy.more', { name: line.name })}
                          className="grid size-7 place-items-center rounded-full bg-background"
                        >
                          <Plus className="size-3.5" aria-hidden />
                        </button>
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Payment and the total only exist once there is something to pay for. */}
      {selected.length > 0 ? (
        <>
      <section className="mt-5 px-4">
        <p className="text-overline uppercase text-muted-foreground">{t('orders.buy.payment')}</p>
        <div role="tablist" aria-label={t('orders.buy.payment')} className="mt-2 grid grid-cols-2 gap-2">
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
                <span className="mt-0.5 block text-caption text-muted-foreground">{option.note}</span>
              </button>
            );
          })}
        </div>

        {method === 'credit' ? (
          <div className="mt-3 space-y-3 rounded-lg border border-border bg-card p-3.5">
            <div>
              <label className="block text-caption text-muted-foreground" htmlFor="paid-now">
                {t('orders.buy.paidNow')}
              </label>
              <input
                id="paid-now"
                inputMode="decimal"
                value={paidNow}
                onChange={(event) => setPaidNow(event.target.value)}
                placeholder="0"
                className="mt-1 h-11 w-full rounded-md bg-muted px-3.5 text-body tabular-nums"
              />
            </div>

            <div>
              <label className="block text-caption text-muted-foreground" htmlFor="due-date">
                {t('orders.buy.dueDate')}
              </label>
              <DateField
                id="due-date"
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

        {/* A note is optional, and it is the same field for cash and credit. The
            microphone records a voice note that travels in the shop's chat. */}
        <div className="mt-3">
          <label className="block text-caption text-muted-foreground" htmlFor="order-note">
            {t('orders.note.label')}
          </label>
          <div className="relative mt-1">
            <textarea
              id="order-note"
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={t('orders.note.placeholder')}
              className="min-h-20 w-full resize-none rounded-md bg-muted px-3.5 py-2.5 pb-11 text-body"
            />
            {canRecord && !voice ? (
              <button
                type="button"
                onClick={() => {
                  setVoice(null);
                  void recorder.start();
                }}
                aria-label={t('orders.note.voice')}
                className="absolute bottom-2 end-2 grid size-9 place-items-center rounded-full bg-brand-soft text-brand"
              >
                <Mic className="size-4" aria-hidden />
              </button>
            ) : null}
          </div>

          {recorder.status !== 'idle' ? (
            <div className="mt-2 overflow-hidden rounded-md border border-border">
              <VoiceComposer
                status={recorder.status}
                durationMs={recorder.durationMs}
                recording={recorder.recording}
                onSendNow={() => recorder.stop()}
                onCancel={recorder.cancel}
                onSend={attach}
              />
            </div>
          ) : null}

          {voice ? (
            <div className="mt-2 flex items-center gap-2 rounded-md bg-muted px-3 py-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
                <Mic className="size-4" aria-hidden />
              </span>
              <span className="flex-1 text-body-sm">
                {t('orders.note.voiceReady', { duration: formatDuration(voice.durationMs) })}
              </span>
              <button
                type="button"
                onClick={() => setVoice(null)}
                aria-label={t('chat.voice.cancel')}
                className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </div>
          ) : null}

          {recorderError ? (
            <p role="status" className="mt-1 text-caption text-amber-700 dark:text-amber-100">
              {recorderError}
            </p>
          ) : null}
        </div>
      </section>

      <section className="mt-5 px-4">
        <div className="rounded-lg border border-border bg-card p-3.5">
          <p className="text-caption text-muted-foreground">{t('orders.buy.summary')}</p>
          <ul className="mt-1.5 space-y-1">
            {selected.length === 0 ? (
              <li className="text-body-sm text-muted-foreground">{t('orders.buy.none')}</li>
            ) : (
              selected.map((line) => (
                <li key={line.productId} className="flex items-baseline justify-between gap-2 text-body-sm">
                  <span className="min-w-0 truncate">
                    {line.name} × {line.quantity}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {formatMoney(lineTotal(line), locale, t)}
                  </span>
                </li>
              ))
            )}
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
          <p role="alert" className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-caption text-amber-800 dark:bg-amber-500/20 dark:text-amber-100">
            {t(error)}
          </p>
        ) : null}

        <p className="mt-2 flex items-start gap-1.5 text-caption text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t('orders.buy.consent')}
        </p>

        <Button
          className="mt-3 h-12 w-full rounded-full"
          onClick={submit}
          disabled={saving}
        >
          {saving
            ? t('orders.sending')
            : editing
              ? t('orders.buy.save')
              : t('orders.buy.place')}
        </Button>
      </section>
        </>
      ) : null}
    </div>
  );
}
