import { HandCoins, MapPin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { formatDay, formatMoney } from '@/i18n/format';
import { useShopApi } from './ShopApiProvider';
import type { ShopCreditRequest, ShopVisit } from './api/types';

/**
 * What the farmer asked the shop for, inside the conversation it was asked in.
 *
 * Credit and a field visit are not messages on this side — the shop keeps them as
 * rows with a state — and they used to be shown as a block of controls above the
 * composer plus a bare "offer" strip. That told the farmer an amount and nothing
 * else: not what he had asked for, not whether the shop had answered, and not what
 * a visit request had come to. These two cards are the same rows, drawn as the
 * things they are: a request, its state, and its money.
 *
 * The states are the shop's, mapped and named, never invented:
 *
 *   credit  asked → under review → offer sent → agreed / declined / withdrawn
 *   visit   asked → accepted / declined
 *
 * An offer is the only state with an action, and it is the farmer's own: accepting
 * it is his consent, so the buttons sit here rather than in a separate sheet.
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

export function ChatRequestCards({ shopId }: { shopId: string }) {
  const { t } = useLocale();
  const shop = useShopApi();
  const thread = shop.threads[shopId];
  if (!thread) return null;

  /*
   * An order travels on the shop's credit-request row, and its note carries the
   * order marker. That row is already drawn — with products, terms and its own
   * accept/decline — by the order card, so drawing it again here would put two
   * answers to the same offer in one thread.
   */
  const credits = thread.creditRequests.filter(
    (request) => !/\bOrder ord_[a-z0-9_]+/i.test(request.note ?? ''),
  );
  const visits = thread.visits;
  if (credits.length === 0 && visits.length === 0) return null;

  return (
    <section aria-label={t('shop.request.title')} className="space-y-2 pt-3">
      {credits.map((request) => (
        <CreditCard
          key={request.id}
          request={request}
          onAnswer={(accept) => void shop.answerOffer(request.id, accept, null)}
        />
      ))}
      {visits.map((visit) => (
        <VisitCard key={visit.id} visit={visit} />
      ))}
    </section>
  );
}

function CreditCard({
  request,
  onAnswer,
}: {
  request: ShopCreditRequest;
  onAnswer: (accept: boolean) => void;
}) {
  const { t, locale } = useLocale();
  const state = CREDIT_STATE[request.status] ?? 'requested';
  const asked = request.requestedAmount;
  const offered = request.offerAmount;

  return (
    <article className="rounded-lg border border-border bg-card p-3.5">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
          <HandCoins className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="truncate text-body font-medium">{t('shop.credit.title')}</p>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${TONE[state]}`}>
              {t(CREDIT_LABEL[state])}
            </span>
          </div>

          {/* The figure the farmer cares about: what the shop has put on the table,
              or — before any answer — what he asked for. */}
          <p className="mt-1 font-serif text-subheading lining-nums tabular-nums">
            {formatMoney(offered ?? asked ?? 0, locale, t)}
          </p>

          {offered !== null && asked !== null && offered !== asked ? (
            <p className="mt-0.5 text-caption text-muted-foreground">
              {t('shop.credit.asked', { amount: formatMoney(asked, locale, t) })}
            </p>
          ) : null}

          {request.note ? (
            <p className="mt-1 line-clamp-2 text-caption text-muted-foreground">{request.note}</p>
          ) : null}

          {request.createdAt ? (
            <p className="mt-1 text-caption text-muted-foreground">
              {formatDay(new Date(request.createdAt), locale)}
            </p>
          ) : null}

          {state === 'offered' ? (
            <div className="mt-2.5 flex gap-2">
              <Button size="sm" className="h-9 flex-1 rounded-full" onClick={() => onAnswer(true)}>
                {t('shop.offer.accept')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-9 flex-1 rounded-full"
                onClick={() => onAnswer(false)}
              >
                {t('shop.offer.decline')}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function VisitCard({ visit }: { visit: ShopVisit }) {
  const { t, locale } = useLocale();
  const state = VISIT_STATE[visit.status] ?? 'pending';

  return (
    <article className="rounded-lg border border-border bg-card p-3.5">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-md bg-brand-soft text-brand">
          <MapPin className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="truncate text-body font-medium">{t('shop.visit.title')}</p>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${TONE[state]}`}>
              {t(VISIT_LABEL[state])}
            </span>
          </div>

          {visit.purpose ? (
            <p className="mt-1 line-clamp-2 text-body-sm">{visit.purpose}</p>
          ) : null}

          <p className="mt-0.5 text-caption text-muted-foreground">
            {[
              visit.window,
              visit.createdAt ? formatDay(new Date(visit.createdAt), locale) : null,
            ]
              .filter((part): part is string => Boolean(part))
              .join(' · ')}
          </p>
        </div>
      </div>
    </article>
  );
}
