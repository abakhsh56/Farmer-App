/**
 * Orders and the farmer's credit record, as one state machine.
 *
 * The controller (the dealer app) decides whether an order is accepted, countered
 * or refused; the farmer decides whether to take a counteroffer and when a credit
 * instalment was paid. This file holds only those rules, with no React and no
 * network, so the same rules can be asserted without a screen or a backend.
 *
 * Two design rules matter here:
 *
 *  · **The farmer never edits an order the shop has answered.** `editOrder` and
 *    `deleteOrder` refuse unless the order is still `requested`, which is the
 *    requirement behind the whole offer/counteroffer flow. A change after that
 *    point goes through `acceptOffer` / `declineOffer`, never by rewriting the
 *    original request.
 *  · **Nothing is invented.** A product's price is the listing's own price, a
 *    dealer's terms are the terms the dealer sent, and the credit score is
 *    `null` until there is real order history to score. A missing date, amount
 *    or price stays missing.
 */

export type PaymentMethod = 'full' | 'credit';

export type OrderStatus =
  | 'requested'
  | 'countered'
  | 'accepted'
  | 'rejected'
  | 'completed';

export type OrderLine = {
  /** The dealer listing's own id, so two products with one name stay apart. */
  productId: string;
  name: string;
  brand: string | null;
  packSize: string | null;
  /** The listing's price when the order was placed. Never averaged. */
  unitPrice: number;
  quantity: number;
};

export type OrderTerms = {
  method: PaymentMethod;
  total: number;
  paidNow: number;
  credit: number;
  /** `YYYY-MM-DD`. Required for credit, absent for full payment. */
  dueDate: string | null;
};

/** What the shop put on the table, in the farmer's own terms. */
export type OrderOffer = {
  /** The credit amount the shop offered. Zero for a full-payment order. */
  amount: number;
  paidNow: number;
  credit: number;
  dueDate: string | null;
  note: string | null;
  at: number;
};

export type OrderPayment = { amount: number; at: number };

export type OrderEventType =
  | 'created'
  | 'edited'
  | 'countered'
  | 'accepted'
  | 'rejected'
  | 'payment'
  | 'completed';

export type OrderEvent = { type: OrderEventType; at: number; note?: string | null };

export type Order = {
  id: string;
  shopId: string;
  shopName: string;
  lines: OrderLine[];
  terms: OrderTerms;
  /** What the farmer asked for in his own words, if he wrote anything. */
  note: string | null;
  status: OrderStatus;
  createdAt: number;
  updatedAt: number;
  respondedAt: number | null;
  /** The shop's credit-request row that carries this order, once it is known. */
  requestRef: string | null;
  /** False when the shop backend could not be reached; the order is kept here. */
  sent: boolean;
  offer: OrderOffer | null;
  payments: OrderPayment[];
  events: OrderEvent[];
};

export type OrdersData = { orders: Order[] };

export type OrderDraft = {
  shopId: string;
  shopName: string;
  lines: OrderLine[];
  method: PaymentMethod;
  /** How much the farmer pays now. Ignored for a full-payment order. */
  paidNow: number;
  dueDate: string | null;
  /** Optional words for the shop; the voice note travels in the chat. */
  note?: string | null;
};

export type Result = { ok: true } | { ok: false; error: 'missing' | 'locked' };

export type CreditScoreBand = 'building' | 'fair' | 'good' | 'veryGood' | 'excellent';

export type CreditScore = {
  /** `null` until at least one order has been answered by a shop. */
  value: number | null;
  band: CreditScoreBand;
  completed: number;
  onTime: number;
  late: number;
  rejected: number;
  outstanding: number;
  /** 300–900, the range every Pakistani bureau-style score uses. */
  min: 300;
  max: 900;
};

export const ORDER_MIN = 300;
export const ORDER_MAX = 900;

export function createState(): OrdersData {
  return { orders: [] };
}

export function serialise(data: OrdersData): string {
  return JSON.stringify(data);
}

export function hydrate(raw: string | null): OrdersData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as OrdersData;
    if (!Array.isArray(parsed.orders)) return null;
    return {
      orders: parsed.orders
        .filter(
        (order): order is Order =>
          Boolean(order) &&
          typeof order.id === 'string' &&
          typeof order.shopId === 'string' &&
          Array.isArray(order.lines) &&
          Boolean(order.terms),
        )
        .map((order) => ({ ...order, note: typeof order.note === 'string' ? order.note : null })),
    };
  } catch {
    return null;
  }
}

/** The total of one line, in whole rupees. */
export function lineTotal(line: OrderLine): number {
  return Math.round(line.unitPrice * line.quantity);
}

export function totalOf(lines: readonly OrderLine[]): number {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function termsFor(draft: OrderDraft): OrderTerms {
  const total = totalOf(draft.lines);
  if (draft.method === 'full') {
    return { method: 'full', total, paidNow: total, credit: 0, dueDate: null };
  }
  const paidNow = clamp(Math.round(draft.paidNow), 0, total);
  return {
    method: 'credit',
    total,
    paidNow,
    credit: Math.max(0, total - paidNow),
    dueDate: draft.dueDate,
  };
}

export function createOrder(id: string, draft: OrderDraft, now: number): Order {
  return {
    id,
    shopId: draft.shopId,
    shopName: draft.shopName,
    lines: draft.lines.map((line) => ({ ...line })),
    terms: termsFor(draft),
    note: draft.note?.trim() || null,
    status: 'requested',
    createdAt: now,
    updatedAt: now,
    respondedAt: null,
    requestRef: null,
    sent: false,
    offer: null,
    payments: [],
    events: [{ type: 'created', at: now }],
  };
}

export function addOrder(data: OrdersData, order: Order): OrdersData {
  return { orders: [order, ...data.orders] };
}

export function orderById(data: OrdersData, id: string): Order | undefined {
  return data.orders.find((order) => order.id === id);
}

/**
 * Changing the request, only while the shop has not answered it.
 *
 * The response is the lock. A shop that has made an offer has priced the order it
 * read, and letting the farmer change the products underneath that offer would
 * make the offer mean something the shop never agreed to.
 */
export function editOrder(
  data: OrdersData,
  id: string,
  draft: OrderDraft,
  now: number,
): { data: OrdersData; result: Result } {
  const order = orderById(data, id);
  if (!order) return { data, result: { ok: false, error: 'missing' } };
  if (order.status !== 'requested') return { data, result: { ok: false, error: 'locked' } };

  const next: Order = {
    ...order,
    shopId: draft.shopId,
    shopName: draft.shopName,
    lines: draft.lines.map((line) => ({ ...line })),
    terms: termsFor(draft),
    note: draft.note?.trim() || null,
    updatedAt: now,
    events: [...order.events, { type: 'edited', at: now }],
  };
  return {
    data: { orders: data.orders.map((row) => (row.id === id ? next : row)) },
    result: { ok: true },
  };
}

/** Deleting a request, under the same lock as editing it. */
export function deleteOrder(
  data: OrdersData,
  id: string,
): { data: OrdersData; result: Result } {
  const order = orderById(data, id);
  if (!order) return { data, result: { ok: false, error: 'missing' } };
  if (order.status !== 'requested') return { data, result: { ok: false, error: 'locked' } };
  return { data: { orders: data.orders.filter((row) => row.id !== id) }, result: { ok: true } };
}

/** Marks the request as delivered to the shop, with the row that carries it. */
export function markSent(
  data: OrdersData,
  id: string,
  requestRef: string | null,
  sent: boolean,
): OrdersData {
  return {
    orders: data.orders.map((order) =>
      order.id === id ? { ...order, requestRef: requestRef ?? order.requestRef, sent } : order,
    ),
  };
}

/** The farmer takes the shop's counteroffer. The original is not edited. */
export function acceptOffer(data: OrdersData, id: string, now: number): OrdersData {
  return {
    orders: data.orders.map((order) => {
      if (order.id !== id || order.offer === null || order.status !== 'countered') return order;
      const offer = order.offer;
      return {
        ...order,
        status: 'accepted',
        respondedAt: now,
        updatedAt: now,
        terms: {
          ...order.terms,
          paidNow: offer.paidNow,
          credit: offer.credit,
          dueDate: offer.dueDate,
        },
        offer: null,
        events: [...order.events, { type: 'accepted', at: now, note: offer.note }],
      };
    }),
  };
}

export function declineOffer(data: OrdersData, id: string, now: number): OrdersData {
  return {
    orders: data.orders.map((order) =>
      order.id === id && order.status === 'countered'
        ? {
            ...order,
            status: 'rejected',
            respondedAt: now,
            updatedAt: now,
            events: [...order.events, { type: 'rejected', at: now }],
          }
        : order,
    ),
  };
}

/** A credit instalment the farmer has paid. Never more than is outstanding. */
export function recordPayment(
  data: OrdersData,
  id: string,
  amount: number,
  now: number,
): { data: OrdersData; paid: number } {
  const order = orderById(data, id);
  if (!order) return { data, paid: 0 };
  const outstanding = outstandingOf(order);
  const paid = clamp(Math.round(amount), 0, outstanding);
  if (paid <= 0) return { data, paid: 0 };

  return {
    data: {
      orders: data.orders.map((row) =>
        row.id === id
          ? {
              ...row,
              payments: [...row.payments, { amount: paid, at: now }],
              status: paid >= outstanding ? 'completed' : row.status,
              updatedAt: now,
              events: [...row.events, { type: 'payment', at: now, note: String(paid) }],
            }
          : row,
      ),
    },
    paid,
  };
}

export function paidOf(order: Order): number {
  return order.payments.reduce((sum, payment) => sum + payment.amount, 0);
}

/**
 * Closes a cash order the shop has accepted.
 *
 * A credit order settles itself when the last instalment is recorded, but a full
 * payment has nothing left to record: the farmer says the goods arrived and the
 * order moves to Completed. That is the state that offers Buy again, and the one
 * the score counts.
 */
export function completeOrder(data: OrdersData, id: string, now: number): OrdersData {
  return {
    orders: data.orders.map((row) =>
      row.id === id && row.status === 'accepted'
        ? {
            ...row,
            status: 'completed',
            updatedAt: now,
            events: [...row.events, { type: 'completed', at: now }],
          }
        : row,
    ),
  };
}

/** What is still owed on an accepted credit order. `0` for anything settled. */
export function outstandingOf(order: Order): number {
  if (order.terms.method !== 'credit') return 0;
  if (order.status !== 'accepted' && order.status !== 'completed') return 0;
  return Math.max(0, order.terms.credit - paidOf(order));
}

function isLate(order: Order, now: number): boolean {
  if (outstandingOf(order) <= 0) return false;
  if (!order.terms.dueDate) return false;
  const due = new Date(`${order.terms.dueDate}T23:59:59`).getTime();
  return Number.isFinite(due) && due < now;
}

/**
 * The farmer's credit score.
 *
 * It is derived, never stored: every order change moves it, and a score that could
 * disagree with the ledger underneath it would be the one number in this app that
 * cannot be checked. The weights are deliberately simple and visible:
 *
 *   start 620 · +35 a completed order · +25 an order settled on time
 *   −45 a late credit · −15 a refused request · −25 for each quarter of the
 *   accepted credit still outstanding (up to four quarters)
 *
 * With no answered order there is nothing to score, and `value` is `null` — a
 * brand-new farmer is not handed a made-up number. The range is 300–900, the
 * convention the rest of this market uses, and every input is shown beside it.
 */
export function creditScore(data: OrdersData, now: number): CreditScore {
  /*
   * A score exists only after a dealer has taken a request on. Until then there
   * is nothing to score: a sent request is the farmer's own act, and a rejection
   * never raised the number in the first place. Counting the accepted-and-
   * completed orders is therefore the whole gate.
   */
  const answered = data.orders.filter(
    (order) => order.status === 'accepted' || order.status === 'completed',
  );
  const completedOrders = data.orders.filter((order) => order.status === 'completed');
  const rejected = data.orders.filter((order) => order.status === 'rejected').length;
  const outstanding = data.orders.reduce((sum, order) => sum + outstandingOf(order), 0);
  const late = data.orders.filter((order) => isLate(order, now)).length;
  const onTime = completedOrders.filter((order) => {
    if (!order.terms.dueDate) return true;
    const last = order.payments[order.payments.length - 1];
    if (!last) return false;
    const due = new Date(`${order.terms.dueDate}T23:59:59`).getTime();
    return Number.isFinite(due) && last.at <= due;
  }).length;

  if (answered.length === 0) {
    return {
      value: null,
      band: 'building',
      completed: 0,
      onTime: 0,
      late: 0,
      rejected: 0,
      outstanding,
      min: ORDER_MIN,
      max: ORDER_MAX,
    };
  }

  const acceptedCredit = data.orders
    .filter((order) => order.terms.method === 'credit' && (order.status === 'accepted' || order.status === 'completed'))
    .reduce((sum, order) => sum + order.terms.credit, 0);
  const utilisation = acceptedCredit > 0 ? outstanding / acceptedCredit : 0;
  const utilisationSteps = Math.min(4, Math.ceil(utilisation * 4));

  const value = clamp(
    620 +
      Math.min(completedOrders.length, 4) * 35 +
      Math.min(onTime, 4) * 25 -
      Math.min(late, 4) * 45 -
      Math.min(rejected, 3) * 15 -
      utilisationSteps * 25,
    ORDER_MIN,
    ORDER_MAX,
  );

  const band: CreditScoreBand =
    value >= 740 ? 'excellent' : value >= 670 ? 'veryGood' : value >= 580 ? 'good' : 'fair';

  return {
    value,
    band,
    completed: completedOrders.length,
    onTime,
    late,
    rejected,
    outstanding,
    min: ORDER_MIN,
    max: ORDER_MAX,
  };
}

/** The marker every shop-side request carries, so a reply can find its order. */
export function orderMarker(id: string): string {
  return `Order ${id}`;
}

/**
 * The request as the dealer reads it.
 *
 * The shop contract has one structured row a farmer can create: a credit request
 * with an amount and a note. This is that note, and it is written for a person —
 * items, total, what is paid now, what is asked on credit, the date and the
 * farmer's score — rather than as JSON a dealer app would have to be changed to
 * read. The marker on the first line is what lets this app match the shop's reply
 * to the order without a second identifier.
 */
export function orderNote(order: Order, score: CreditScore): string {
  const lines = order.lines.map(
    (line) => `${line.name}${line.packSize ? ` (${line.packSize})` : ''} × ${line.quantity}`,
  );
  const money = (value: number) => `Rs ${Math.round(value).toLocaleString('en-PK')}`;
  const parts = [
    orderMarker(order.id),
    order.shopName,
    ...lines,
    `Total ${money(order.terms.total)}`,
    order.terms.method === 'full'
      ? 'Full payment on delivery'
      : `Paying now ${money(order.terms.paidNow)} · Credit ${money(order.terms.credit)}`,
    order.note ? `Note: ${order.note}` : null,
    order.terms.dueDate ? `Due ${order.terms.dueDate}` : null,
    score.value === null ? 'Credit score: building history' : `Credit score: ${score.value}/900`,
  ].filter((part): part is string => Boolean(part));

  return parts.join('\n').slice(0, 900);
}

/** A due date the shop wrote into its note, when it wrote one. */
export function dueDateFromNote(note: string | null): string | null {
  if (!note) return null;
  const match = /due\s*(?:by|on)?\s*:?\s*(\d{4}-\d{2}-\d{2})/i.exec(note);
  return match?.[1] ?? null;
}

export type DealerRequestRow = {
  id: string;
  requestedAmount: number | null;
  offerAmount: number | null;
  note: string | null;
  status: string;
  createdAt: string | null;
};

function normaliseShopStatus(status: string):
  | 'requested'
  | 'offered'
  | 'accepted'
  | 'rejected'
  | 'cancelled' {
  const value = status.toLowerCase();
  if (['offered', 'countered', 'counter_offer', 'counteroffer'].includes(value)) return 'offered';
  if (['accepted', 'approved', 'agreed', 'active', 'disbursed'].includes(value)) return 'accepted';
  if (['rejected', 'declined', 'refused'].includes(value)) return 'rejected';
  if (['cancelled', 'canceled', 'withdrawn', 'expired'].includes(value)) return 'cancelled';
  return 'requested';
}

/**
 * Folds the dealer's answer into the farmer's order.
 *
 * Matching is by the shop's request id when it is known and by the marker in the
 * note otherwise — never by amount or date, because two orders for the same total
 * on the same day are ordinary. A dealer status the shop has not changed leaves
 * the order exactly as it was, so a poll cannot walk a local decision backwards.
 */
export function reconcileOrders(
  data: OrdersData,
  threads: Record<string, { creditRequests: DealerRequestRow[] }>,
  now: number,
): OrdersData {
  const rows: Array<{ shopId: string; row: DealerRequestRow }> = [];
  for (const [shopId, thread] of Object.entries(threads)) {
    for (const row of thread.creditRequests) rows.push({ shopId, row });
  }
  if (rows.length === 0) return data;

  let changed = false;
  const orders = data.orders.map((order) => {
    const exact =
      rows.find(({ shopId, row }) => shopId === order.shopId && order.requestRef === row.id) ??
      rows.find(
        ({ shopId, row }) => shopId === order.shopId && Boolean(row.note?.includes(orderMarker(order.id))),
      );
    if (!exact) return order;

    const { row } = exact;
    const shopStatus = normaliseShopStatus(row.status);
    const at = row.createdAt ? new Date(row.createdAt).getTime() : now;
    const requestRef = order.requestRef ?? row.id;

    if (shopStatus === 'offered') {
      const credit = clamp(
        Math.round(row.offerAmount ?? row.requestedAmount ?? order.terms.credit),
        0,
        order.terms.total,
      );
      const dueDate = dueDateFromNote(row.note) ?? order.terms.dueDate;
      const nextPaid = Math.max(0, order.terms.total - credit);
      const same =
        order.offer !== null &&
        order.offer.amount === credit &&
        order.offer.note === row.note &&
        order.offer.dueDate === dueDate;
      if (same || order.status === 'accepted' || order.status === 'completed') {
        return requestRef === order.requestRef ? order : { ...order, requestRef };
      }
      changed = true;
      return {
        ...order,
        requestRef,
        sent: true,
        status: 'countered' as const,
        respondedAt: order.respondedAt ?? at,
        updatedAt: now,
        offer: {
          amount: credit,
          paidNow: nextPaid,
          credit,
          dueDate,
          note: row.note,
          at,
        },
        events: [...order.events, { type: 'countered' as const, at, note: row.note }],
      };
    }

    if (shopStatus === 'cancelled') {
      if (order.status !== 'requested' && order.status !== 'countered') return order;
      changed = true;
      return {
        ...order,
        requestRef,
        status: 'rejected' as const,
        respondedAt: order.respondedAt ?? at,
        updatedAt: now,
      };
    }

    const target: OrderStatus | null =
      shopStatus === 'accepted' ? 'accepted' : shopStatus === 'rejected' ? 'rejected' : null;

    if (target === null || order.status === target || order.status === 'completed') {
      return requestRef === order.requestRef ? order : { ...order, requestRef };
    }
    if (order.status === 'accepted' && target === 'rejected') return order;

    changed = true;
    const nextTerms =
      target === 'accepted' && order.terms.method === 'credit' && row.offerAmount !== null
        ? (() => {
            const credit = clamp(Math.round(row.offerAmount), 0, order.terms.total);
            return {
              ...order.terms,
              credit,
              paidNow: Math.max(0, order.terms.total - credit),
              dueDate: dueDateFromNote(row.note) ?? order.terms.dueDate,
            };
          })()
        : order.terms;

    return {
      ...order,
      requestRef,
      sent: true,
      terms: nextTerms,
      status: target,
      respondedAt: order.respondedAt ?? at,
      updatedAt: now,
      offer: target === 'accepted' ? null : order.offer,
      events: [
        ...order.events,
        { type: target === 'accepted' ? 'accepted' : 'rejected', at } as OrderEvent,
      ],
    };
  });

  return changed ? { orders } : data;
}

/** Six months of history is enough to reason about; older rows stay in the book. */
export function recentOrders(data: OrdersData, now: number, days = 183): Order[] {
  return data.orders.filter((order) => now - order.createdAt <= days * 24 * 60 * 60 * 1000);
}

export function todayISO(now: number = Date.now()): string {
  const date = new Date(now);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function addDaysISO(days: number, now: number = Date.now()): string {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return todayISO(date.getTime());
}
