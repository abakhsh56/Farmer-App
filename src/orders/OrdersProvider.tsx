import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ownerFor, usePersistentDocument } from '@/services/persistence';
import { useSession } from '@/session/SessionProvider';
import { useShopApi } from '@/shop/ShopApiProvider';
import {
  acceptOffer as acceptOfferIn,
  addOrder,
  completeOrder as completeOrderIn,
  createOrder,
  createState,
  creditScore as scoreOf,
  declineOffer as declineOfferIn,
  deleteOrder as deleteOrderIn,
  editOrder as editOrderIn,
  hydrate,
  markSent,
  orderById,
  orderNote,
  outstandingOf,
  recordPayment as recordPaymentIn,
  reconcileOrders,
  serialise,
  totalOf,
  type CreditScore,
  type Order,
  type OrderDraft,
  type OrdersData,
} from './store';

/**
 * The farmer's order book, and the bridge to the dealer's own record.
 *
 * The shop contract this app speaks has exactly one structured row a farmer can
 * create: a credit request with an amount and a note. That is the channel an order
 * travels on. The note carries the itemised order and its marker, so the dealer
 * sees the request in the app he already uses and this app can match his answer
 * back to the exact order without changing his side of the contract.
 *
 * The local document stays authoritative for what the farmer sees and can do:
 * editing and deleting are locked after the first answer, a counteroffer is the
 * only way terms move, and the credit score is recomputed from this ledger rather
 * than stored as a number that could drift.
 */

export type PlaceOrderResult = { ok: true; orderId: string; sent: boolean };

export type OrdersValue = {
  data: OrdersData;
  score: CreditScore;
  busy: boolean;
  forShop: (shopId: string) => Order[];
  orderById: (id: string) => Order | undefined;
  place: (draft: OrderDraft) => Promise<PlaceOrderResult>;
  edit: (id: string, draft: OrderDraft) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  acceptOffer: (id: string) => Promise<boolean>;
  declineOffer: (id: string) => Promise<boolean>;
  /** Closes a cash order after the shop accepts it. */
  complete: (id: string) => Promise<boolean>;
  pay: (id: string, amount: number) => Promise<number>;
  resend: (id: string) => Promise<boolean>;
  outstandingOf: (order: Order) => number;
};

const OrdersContext = createContext<OrdersValue | null>(null);

/** A short line for the shop's chat, when an order changes after it was sent. */
function chatSummary(order: Order, label: string): string {
  const items = order.lines.map((line) => `${line.name} × ${line.quantity}`).join(', ');
  return `${label} · ${items} · Rs ${totalOf(order.lines).toLocaleString('en-PK')}`;
}

export function OrdersProvider({ children }: { children: ReactNode }) {
  const { account } = useSession();
  const shop = useShopApi();
  const ownerId = useMemo(() => ownerFor(account?.id ?? null), [account?.id]);
  const document = usePersistentDocument<OrdersData>({
    collection: 'orders',
    ownerId,
    seed: createState,
    hydrate,
    serialise,
  });
  const { data, setData } = document;
  const [busy, setBusy] = useState(false);
  const dataRef = useRef(data);
  dataRef.current = data;

  const score = useMemo(() => scoreOf(data, Date.now()), [data]);

  /*
   * The dealer's answer, folded in whenever a thread is refreshed.
   *
   * The signature keeps the effect from running on every poll: the provider
   * replaces `threads` on each read even when nothing changed, and reconciling on
   * that would write the same document every five seconds.
   */
  const threadSignature = useMemo(
    () =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(shop.threads).map(([id, thread]) => [
            id,
            thread.creditRequests.map((row) => [row.id, row.status, row.offerAmount, row.note]),
          ]),
        ),
      ),
    [shop.threads],
  );
  const threads = shop.threads;
  useEffect(() => {
    const next = reconcileOrders(dataRef.current, threads, Date.now());
    if (next !== dataRef.current) setData(next);
    // `threads` is read from the render that produced the signature.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadSignature, setData]);

  /**
   * Delivers one order to the dealer's side.
   *
   * Returns whether the shop's backend accepted it. The order is already saved
   * locally at this point: a farmer on a bad connection must not lose the request
   * he has just built, and `resend` is the way to deliver it later.
   */
  const deliver = useCallback(
    async (order: Order): Promise<boolean> => {
      if (!shop.configured || !shop.credential) return false;
      const opened = await shop.openShopConversation(order.shopId);
      if (!opened) return false;
      const amount =
        order.terms.method === 'credit' ? order.terms.credit : order.terms.total;
      if (amount <= 0) return false;
      const note = orderNote(order, scoreOf(dataRef.current, Date.now()));
      return shop.askCredit(amount, note, order.shopId);
    },
    [shop],
  );

  const place = useCallback<OrdersValue['place']>(
    async (draft) => {
      const now = Date.now();
      const id = `ord_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const order = createOrder(id, draft, now);
      setData((current) => addOrder(current, order));
      setBusy(true);
      let sent = false;
      try {
        sent = await deliver(order);
      } finally {
        setData((current) => markSent(current, id, null, sent));
        setBusy(false);
      }
      return { ok: true, orderId: id, sent };
    },
    [deliver, setData],
  );

  const edit = useCallback<OrdersValue['edit']>(
    async (id, draft) => {
      const current = dataRef.current;
      const existing = orderById(current, id);
      if (!existing) return false;
      const { data: next, result } = editOrderIn(current, id, draft, Date.now());
      if (!result.ok) return false;
      setData(next);
      if (existing.sent) {
        const updated = orderById(next, id);
        if (updated) {
          void shop.send(chatSummary(updated, 'Order updated'), updated.shopId);
        }
      }
      return true;
    },
    [setData, shop],
  );

  const remove = useCallback<OrdersValue['remove']>(
    async (id) => {
      const existing = orderById(dataRef.current, id);
      if (!existing) return false;
      const { data: next, result } = deleteOrderIn(dataRef.current, id);
      if (!result.ok) return false;
      setData(next);
      if (existing.sent) {
        void shop.send(chatSummary(existing, 'Order cancelled'), existing.shopId);
      }
      return true;
    },
    [setData, shop],
  );

  const acceptOffer = useCallback<OrdersValue['acceptOffer']>(
    async (id) => {
      const order = orderById(dataRef.current, id);
      if (!order || !order.offer) return false;
      if (order.requestRef) {
        const told = await shop.answerOffer(
          order.requestRef,
          true,
          `Accepted. Credit score ${scoreOf(dataRef.current, Date.now()).value ?? 'building'}`,
        );
        if (!told) return false;
      }
      setData((current) => acceptOfferIn(current, id, Date.now()));
      return true;
    },
    [setData, shop],
  );

  const declineOffer = useCallback<OrdersValue['declineOffer']>(
    async (id) => {
      const order = orderById(dataRef.current, id);
      if (!order || !order.offer) return false;
      if (order.requestRef) {
        const told = await shop.answerOffer(order.requestRef, false, null);
        if (!told) return false;
      }
      setData((current) => declineOfferIn(current, id, Date.now()));
      return true;
    },
    [setData, shop],
  );

  const complete = useCallback<OrdersValue['complete']>(
    async (id) => {
      const order = orderById(dataRef.current, id);
      if (!order || order.status !== 'accepted') return false;
      setData((current) => completeOrderIn(current, id, Date.now()));
      if (order.sent) void shop.send(chatSummary(order, 'Order completed'), order.shopId);
      return true;
    },
    [setData, shop],
  );

  /**
   * Records an instalment the farmer says he has paid.
   *
   * The shop backend has no farmer-payment call, so this updates the farmer's own
   * ledger and says so in the conversation, where the dealer can see the claim
   * against the order. It is a record, not a claim that the dealer has reconciled
   * it — the screen words it that way.
   */
  const pay = useCallback<OrdersValue['pay']>(
    async (id, amount) => {
      const { data: next, paid } = recordPaymentIn(dataRef.current, id, amount, Date.now());
      if (paid <= 0) return 0;
      setData(next);
      const order = orderById(next, id);
      if (order?.sent) {
        void shop.send(
          `Payment recorded · Rs ${paid.toLocaleString('en-PK')} · ${chatSummary(order, 'Order')}`,
          order.shopId,
        );
      }
      return paid;
    },
    [setData, shop],
  );

  const resend = useCallback<OrdersValue['resend']>(
    async (id) => {
      const order = orderById(dataRef.current, id);
      if (!order) return false;
      setBusy(true);
      try {
        const sent = await deliver(order);
        setData((current) => markSent(current, id, null, sent));
        return sent;
      } finally {
        setBusy(false);
      }
    },
    [deliver, setData],
  );

  const value = useMemo<OrdersValue>(
    () => ({
      data,
      score,
      busy,
      forShop: (shopId) => data.orders.filter((order) => order.shopId === shopId),
      orderById: (id) => orderById(data, id),
      place,
      edit,
      remove,
      acceptOffer,
      declineOffer,
      complete,
      pay,
      resend,
      outstandingOf,
    }),
    [acceptOffer, busy, complete, data, declineOffer, edit, pay, place, remove, resend, score],
  );

  return <OrdersContext.Provider value={value}>{children}</OrdersContext.Provider>;
}

export function useOrders(): OrdersValue {
  const context = useContext(OrdersContext);
  if (!context) throw new Error('useOrders must be used inside an OrdersProvider');
  return context;
}
