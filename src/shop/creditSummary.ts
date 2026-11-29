import type { ShopThread } from './api/types';

/**
 * The farmer's credit, as the shop network holds it.
 *
 * The Home card used to read only the credit book this phone keeps, and that book
 * is written by the credit screen's own form. A farmer who asked his shop for credit
 * from the conversation — which is how the app now asks — had a real request, a real
 * offer and a real agreed amount at the shop, and a Home card that said ₹0 and "No
 * credit taken yet". This module is the missing half: the shop's own rows, read as
 * the same three facts the local book has (who holds the credit, how much, and
 * whether anything is waiting on the farmer).
 *
 * Two rules it keeps, because money is not a place to be generous with meaning:
 *
 *  · Only what the shop has actually agreed to is owed. A request and an offer are
 *    not debt — the farmer has not accepted the offer — so they are counted as
 *    *waiting*, never as a balance.
 *  · Nothing is netted off. The shop's rows carry no payment history, so the amount
 *    agreed is the amount outstanding; inventing a repayment figure from elsewhere
 *    would make the card disagree with the shop's own record.
 */

export type ShopCreditor = {
  shopId: string;
  shopName: string;
  /** Agreed and unpaid, as far as the shop's rows say. */
  owed: number;
};

export type ShopCreditWaiter = {
  shopId: string;
  shopName: string;
  requestId: string;
  /** The shop's offer, or what the farmer asked for when no offer is recorded. */
  amount: number;
};

export type ShopCreditSummary = {
  /** One row per shop holding agreed credit. */
  creditors: ShopCreditor[];
  outstanding: number;
  /** Offers the farmer has not answered yet, oldest shop first. */
  waiting: ShopCreditWaiter[];
};

/** The states in which a shop has agreed to lend — the only ones that are owed. */
const AGREED = new Set(['accepted', 'approved', 'agreed', 'active', 'disbursed']);

/** The states in which the shop has answered and the farmer has not. */
const WAITING = new Set(['offered']);

function amountOf(request: { offerAmount: number | null; requestedAmount: number | null }): number {
  return request.offerAmount ?? request.requestedAmount ?? 0;
}

export function summariseShopCredit(
  threads: Record<string, ShopThread | undefined>,
): ShopCreditSummary {
  const creditors: ShopCreditor[] = [];
  const waiting: ShopCreditWaiter[] = [];

  for (const [shopId, thread] of Object.entries(threads)) {
    if (!thread) continue;
    const shopName = thread.shopName ?? '';

    let owed = 0;
    for (const request of thread.creditRequests) {
      if (AGREED.has(request.status)) owed += amountOf(request);
      if (WAITING.has(request.status)) {
        waiting.push({ shopId, shopName, requestId: request.id, amount: amountOf(request) });
      }
    }

    /* A shop with several purchases is one creditor, which is how the limit on
       credit is counted everywhere else in the app. */
    if (owed > 0) creditors.push({ shopId, shopName, owed });
  }

  creditors.sort((a, b) => b.owed - a.owed);
  return {
    creditors,
    outstanding: creditors.reduce((sum, entry) => sum + entry.owed, 0),
    waiting,
  };
}
