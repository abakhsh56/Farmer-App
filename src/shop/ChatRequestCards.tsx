import { HandCoins, MapPin, Package } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatDay, formatMoney, intlLocale } from '@/i18n/format';
import { useShopApi } from './ShopApiProvider';
import type { ShopCreditRequest, ShopVisit } from './api/types';

/**
 * What the farmer asked the shop for, inside the conversation it was asked in —
 * and what the shop answered, on the shop's own side of the thread.
 *
 * These are rows with a state, not messages, so two things had to be true for the
 * thread to read honestly:
 *
 *  · **The request is the farmer's line.** It sits at the moment it was made, on
 *    the right, and it can be opened: the amount, the products, the farmer's own
 *    words and the time are all one tap away instead of two truncated lines.
 *
 *  · **The answer is the shop's line.** An accepted visit used to change the
 *    farmer's own card and nothing else, so the thread showed a request that had
 *    silently altered. Now the decision is its own card on the left, with who was
 *    assigned and when they are coming, at the moment the shop answered.
 *
 * The states are the shop's, mapped and named, never invented:
 *
 *   credit  asked → under review → offer sent → agreed / declined / withdrawn
 *   visit   asked → accepted (with a person and a time) / declined
 *
 * A farmer changes his mind by sending the shop a new request. There is no update
 * call in the shop's contract and no idempotency key on create, so "change" means
 * exactly what the sheet says it means: a new row with the new details, and the
 * old one still there for the shop to read.
 */

type CreditState = 'requested' | 'reviewing' | 'offered' | 'accepted' | 'rejected' | 'cancelled';

const CREDIT_STATE: Record<string, CreditState> = {
  requested: 'requested',
  pending: 'requested',
  submitted: 'requested',
  reviewing: 'reviewing',
  under_review: 'reviewing',
  in_review: 'reviewing',
  offered: 'offered',
  accepted: 'accepted',
  approved: 'accepted',
  agreed: 'accepted',
  active: 'accepted',
  disbursed: 'accepted',
  rejected: 'rejected',
  declined: 'rejected',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  withdrawn: 'cancelled',
  expired: 'cancelled',
};

type VisitState = 'pending' | 'accepted' | 'rejected';

const VISIT_STATE: Record<string, VisitState> = {
  pending: 'pending',
  requested: 'pending',
  offered: 'pending',
  accepted: 'accepted',
  approved: 'accepted',
  scheduled: 'accepted',
  completed: 'accepted',
  rejected: 'rejected',
  declined: 'rejected',
  cancelled: 'rejected',
  canceled: 'rejected',
};

const TONE: Record<CreditState | VisitState, string> = {
  requested: 'bg-muted text-muted-foreground',
  reviewing: 'bg-muted text-muted-foreground',
  offered: 'bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-100',
  pending: 'bg-muted text-muted-foreground',
  accepted: 'bg-brand-soft text-brand',
  rejected: 'bg-muted text-muted-foreground',
  cancelled: 'bg-muted text-muted-foreground',
};

const CREDIT_LABEL: Record<CreditState, MessageKey> = {
  requested: 'credit.status.requested',
  reviewing: 'credit.status.reviewing',
  offered: 'shop.credit.offered',
  accepted: 'credit.status.accepted',
  rejected: 'credit.status.rejected',
  cancelled: 'credit.status.cancelled',
};

const VISIT_LABEL: Record<VisitState, MessageKey> = {
  pending: 'visit.status.pending',
  accepted: 'visit.status.accepted',
  rejected: 'visit.status.rejected',
};

/*
 * The pill, not the sentence.
 *
 * `visit.status.pending` is "Field visit requested · waiting for an answer", and
 * beside a title inside a card that is narrower than the thread it ran off the
 * rounded edge and clipped. The title already names the request, so the pill only
 * has to name the state.
 */
const CREDIT_CHIP: Record<CreditState, MessageKey> = {
  requested: 'request.chip.waiting',
  reviewing: 'request.chip.reviewing',
  offered: 'request.chip.offered',
  accepted: 'request.chip.accepted',
  rejected: 'request.chip.rejected',
  cancelled: 'request.chip.cancelled',
};

const VISIT_CHIP: Record<VisitState, MessageKey> = {
  pending: 'request.chip.waiting',
  accepted: 'request.chip.accepted',
  rejected: 'request.chip.rejected',
};

/** One row of the conversation: a request, or the shop's answer to one. */
export type RequestItem = {
  key: string;
  /** Milliseconds, so the thread can place it among the messages. */
  at: number;
  /**
   * `product` is an order that travels on a credit row: the shop keeps one row per
   * request and the row's note carries the basket. It is drawn as the thing the
   * farmer asked for — products and a total — instead of as a bare credit request.
   */
  kind: 'credit' | 'visit' | 'product';
  side: 'farmer' | 'shop';
  state: CreditState | VisitState;
  request?: ShopCreditRequest;
  visit?: ShopVisit;
  /** The order this row carries, when it carries one. */
  orderId?: string;
};

function millis(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : Number.NaN;
}

/**
 * Every request on a thread, split into the two sides of the conversation.
 *
 * Each answer is placed at the moment the shop decided (`decided_at`), falling
 * back to the request's own time when the backend does not send one — never at
 * "now", which would make an old decision jump to the bottom every refresh.
 */
/** The order a credit row carries, from the note the shop itself wrote. */
export function orderIdOf(note: string | null | undefined): string | null {
  const match = /\border (ord_[A-Za-z0-9_]+)/i.exec(note ?? '');
  return match?.[1] ?? null;
}

export function requestTimeline(
  thread: {
    creditRequests: ShopCreditRequest[];
    visits: ShopVisit[];
  },
  /**
   * Orders this phone already draws from its own order document. The row is the
   * same request seen from the shop's side; drawing both would put two cards with
   * two accept buttons against one basket.
   */
  localOrders: ReadonlySet<string> = new Set(),
): RequestItem[] {
  const items: RequestItem[] = [];

  for (const request of thread.creditRequests) {
    const orderId = orderIdOf(request.note);
    /* A product request is its own widget: products, total, and the shop's
       answer. The credit card would tell a farmer who ordered two bags of DAP
       only that he "asked for credit". */
    const kind: RequestItem['kind'] = orderId ? 'product' : 'credit';
    if (orderId && localOrders.has(orderId)) continue;

    const state = CREDIT_STATE[request.status] ?? 'requested';
    const at = millis(request.createdAt);
    items.push({
      key: `${kind}-${request.id}`,
      at: Number.isFinite(at) ? at : Date.now(),
      kind,
      side: 'farmer',
      state,
      request,
      ...(orderId ? { orderId } : {}),
    });

    /* Only a decision gets a shop line. "Under review" is the shop reading, not
       the shop answering, and a line saying so would be noise on its side. */
    if (state === 'accepted' || state === 'rejected' || state === 'cancelled') {
      const decided = millis(request.createdAt);
      items.push({
        key: `${kind}-answer-${request.id}`,
        at: Number.isFinite(decided) ? decided : Date.now(),
        kind,
        side: 'shop',
        state,
        request,
        ...(orderId ? { orderId } : {}),
      });
    }
  }

  for (const visit of thread.visits) {
    const state = VISIT_STATE[visit.status] ?? 'pending';
    const at = millis(visit.createdAt);
    items.push({
      key: `visit-${visit.id}`,
      at: Number.isFinite(at) ? at : Date.now(),
      kind: 'visit',
      side: 'farmer',
      state,
      visit,
    });

    if (state !== 'pending') {
      const decided = millis(visit.decidedAt) || millis(visit.createdAt);
      items.push({
        key: `visit-answer-${visit.id}`,
        at: Number.isFinite(decided) ? decided : Date.now(),
        kind: 'visit',
        side: 'shop',
        state,
        visit,
      });
    }
  }

  /* Stable within a millisecond: a request typed in the same second as its answer
     still reads request-then-answer. */
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.at - b.item.at || a.index - b.index)
    .map(({ item }) => item);
}

function clockOf(iso: string, locale: Parameters<typeof formatDay>[1]): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** The farmer's own request, as a card he can open. */
export function RequestCard({ item }: { item: RequestItem }) {
  const { t, locale } = useLocale();
  const [open, setOpen] = useState(false);
  const { request, visit, state, kind } = item;
  const title =
    kind === 'product'
      ? t('chat.product.title')
      : kind === 'credit'
        ? t('shop.credit.title')
        : t('shop.visit.title');
  const note = request?.note ?? visit?.purpose ?? null;
  const amount = request?.offerAmount ?? request?.requestedAmount ?? null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${title}. ${t('chat.request.tapHint')}`}
        className="w-full rounded-lg border border-border bg-card p-3.5 text-start"
      >
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
            {kind === 'product' ? (
              <Package className="size-4" aria-hidden />
            ) : kind === 'credit' ? (
              <HandCoins className="size-4" aria-hidden />
            ) : (
              <MapPin className="size-4" aria-hidden />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <p className="truncate text-body font-medium">{title}</p>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${TONE[state]}`}
              >
                {t(kind === 'visit' ? VISIT_CHIP[state as VisitState] : CREDIT_CHIP[state as CreditState])}
              </span>
            </div>

            {kind === 'visit' && visit?.assignedTo ? (
              <p className="mt-1 text-caption text-muted-foreground">
                {t('visit.assigned', { name: visit.assignedTo })}
              </p>
            ) : null}

            {kind !== 'visit' && amount !== null ? (
              <p className="mt-1 font-serif text-subheading lining-nums tabular-nums">
                {formatMoney(amount, locale, t)}
              </p>
            ) : null}

            {note ? (
              <p className="mt-1 line-clamp-2 text-caption text-muted-foreground">{note}</p>
            ) : null}

            <p className="mt-1 text-caption text-muted-foreground">
              {[
                visit?.window,
                request?.createdAt ? formatDay(new Date(request.createdAt), locale) : null,
                visit?.createdAt ? formatDay(new Date(visit.createdAt), locale) : null,
              ]
                .filter((part): part is string => Boolean(part))
                .join(' · ')}
            </p>
          </div>
        </div>
      </button>

      {open ? <RequestDetail item={item} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/**
 * The shop's answer, as the shop's own line.
 *
 * It is deliberately not a bubble: a decision carries a person and a time, and a
 * bubble would have to choose between the two sentences and the two facts. The
 * card keeps them, on the left, where the shop's messages already are.
 */
export function ShopDecisionCard({ item }: { item: RequestItem }) {
  const { t, locale } = useLocale();
  const { request, visit, state, kind } = item;
  const label =
    kind === 'visit'
      ? t(VISIT_LABEL[state as VisitState])
      : t(CREDIT_LABEL[state as CreditState]);
  const chip =
    kind === 'visit'
      ? t(VISIT_CHIP[state as VisitState])
      : t(CREDIT_CHIP[state as CreditState]);

  return (
    <article className="rounded-lg border border-border bg-muted/60 p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-caption font-medium text-muted-foreground">{t('chat.request.shopAnswer')}</p>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${TONE[state]}`}>
          {chip}
        </span>
      </div>

      <p className="mt-1 text-body-sm">
        {kind !== 'visit'
          ? (request?.offerAmount ?? request?.requestedAmount) !== null
            ? formatMoney((request?.offerAmount ?? request?.requestedAmount) as number, locale, t)
            : label
          : (visit?.purpose ?? label)}
      </p>

      {kind === 'visit' && visit?.assignedTo ? (
        <p className="mt-1 text-caption text-muted-foreground">
          {t('visit.assigned', { name: visit.assignedTo })}
        </p>
      ) : null}

      {kind === 'visit' && visit?.scheduledFor ? (
        <p className="mt-0.5 text-caption text-muted-foreground">
          {t('visit.scheduled', {
            when: `${formatDay(new Date(visit.scheduledFor), locale)} ${clockOf(visit.scheduledFor, locale)}`,
          })}
        </p>
      ) : null}

      {request?.note && kind !== 'visit' ? (
        <p className="mt-1 line-clamp-2 text-caption text-muted-foreground">{request.note}</p>
      ) : null}
    </article>
  );
}

/** Everything about one request, and the way to change it. */
function RequestDetail({ item, onClose }: { item: RequestItem; onClose: () => void }) {
  const { t, locale } = useLocale();
  const shop = useShopApi();
  const { request, visit, state, kind } = item;

  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(String(request?.requestedAmount ?? ''));
  const [note, setNote] = useState(request?.note ?? '');
  const [purpose, setPurpose] = useState(visit?.purpose ?? '');
  const [window, setWindow] = useState(visit?.window ?? '');
  const [sending, setSending] = useState(false);

  const at = request?.createdAt ?? visit?.createdAt ?? null;
  /* An order is changed by placing another one, so its card is a record, not a
     form: offering "change and resend" here would duplicate the order flow. */
  const pending =
    kind === 'product'
      ? false
      : kind === 'credit'
        ? state === 'requested' || state === 'reviewing'
        : state === 'pending';

  const send = async () => {
    setSending(true);
    try {
      const ok =
        kind === 'credit'
          ? Number(amount) > 0 && (await shop.askCredit(Number(amount), note.trim() || null))
          : (purpose.trim().length > 0 || note.trim().length > 0) &&
            (await shop.askVisit((purpose.trim() || note.trim()) || null, window.trim() || null));

      if (ok) {
        toast.success(t('chat.request.changed'));
        onClose();
      } else {
        toast.error(t('chat.request.failed'));
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/40 px-4 pb-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('chat.request.details')}
        className="max-h-[88dvh] w-full max-w-[430px] overflow-y-auto rounded-xl bg-card p-4 shadow-lg"
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-subheading">
            {kind === 'product'
              ? t('chat.product.title')
              : kind === 'credit'
                ? t('shop.credit.title')
                : t('shop.visit.title')}
          </p>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${TONE[state]}`}>
            {t(kind === 'visit' ? VISIT_CHIP[state as VisitState] : CREDIT_CHIP[state as CreditState])}
          </span>
        </div>

        {kind !== 'visit' ? (
          <dl className="mt-3 space-y-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-caption text-muted-foreground">{t('chat.request.amountLabel')}</dt>
              <dd className="font-serif text-subheading lining-nums tabular-nums">
                {formatMoney(
                  request?.offerAmount ?? request?.requestedAmount ?? 0,
                  locale,
                  t,
                )}
              </dd>
            </div>
          </dl>
        ) : null}

        {at ? (
          <p className="mt-2 text-caption text-muted-foreground">
            {formatDay(new Date(at), locale)} · {clockOf(at, locale)}
          </p>
        ) : null}

        {visit?.assignedTo ? (
          <p className="mt-2 text-body-sm">{t('visit.assigned', { name: visit.assignedTo })}</p>
        ) : null}
        {visit?.scheduledFor ? (
          <p className="mt-0.5 text-body-sm">
            {t('visit.scheduled', {
              when: `${formatDay(new Date(visit.scheduledFor), locale)} ${clockOf(visit.scheduledFor, locale)}`,
            })}
          </p>
        ) : null}

        {!editing ? (
          <>
            {request?.note || visit?.purpose ? (
              <div className="mt-3">
                <p className="text-caption text-muted-foreground">{t('chat.request.yourWords')}</p>
                <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-body-sm leading-relaxed">
                  {request?.note ?? visit?.purpose}
                </p>
              </div>
            ) : null}

            {pending ? (
              <Button
                variant="outline"
                className="mt-4 h-11 w-full rounded-full"
                onClick={() => setEditing(true)}
              >
                {t('chat.request.change')}
              </Button>
            ) : null}
            <Button variant="outline" className="mt-2 h-11 w-full rounded-full" onClick={onClose}>
              {t('common.close')}
            </Button>
          </>
        ) : (
          <div className="mt-3 space-y-3">
            <p className="text-caption leading-relaxed text-muted-foreground">
              {t('chat.request.changeHint')}
            </p>

            {kind !== 'visit' ? (
              <>
                <label className="block text-caption text-muted-foreground" htmlFor="change-amount">
                  {t('chat.request.amountLabel')}
                </label>
                <input
                  id="change-amount"
                  inputMode="numeric"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value.replace(/[^0-9]/g, ''))}
                  className="h-11 w-full rounded-md bg-muted px-3.5 text-body"
                />
                <label className="block text-caption text-muted-foreground" htmlFor="change-note">
                  {t('shop.request.note')}
                </label>
                <textarea
                  id="change-note"
                  rows={3}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  className="min-h-20 w-full resize-none rounded-md bg-muted px-3.5 py-2.5 text-body"
                />
              </>
            ) : (
              <>
                <label className="block text-caption text-muted-foreground" htmlFor="change-purpose">
                  {t('chat.request.purposeLabel')}
                </label>
                <textarea
                  id="change-purpose"
                  rows={3}
                  value={purpose}
                  onChange={(event) => setPurpose(event.target.value)}
                  className="min-h-20 w-full resize-none rounded-md bg-muted px-3.5 py-2.5 text-body"
                />
                <label className="block text-caption text-muted-foreground" htmlFor="change-window">
                  {t('chat.request.windowLabel')}
                </label>
                <input
                  id="change-window"
                  value={window}
                  onChange={(event) => setWindow(event.target.value)}
                  className="h-11 w-full rounded-md bg-muted px-3.5 text-body"
                />
              </>
            )}

            <div className="flex gap-2">
              <Button
                variant="outline"
                className="h-11 flex-1 rounded-full"
                onClick={() => setEditing(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button className="h-11 flex-1 rounded-full" onClick={() => void send()} disabled={sending}>
                {t('chat.request.sendChange')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
