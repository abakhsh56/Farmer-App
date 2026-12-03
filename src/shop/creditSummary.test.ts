import { describe, expect, it } from 'vitest';
import { summariseShopCredit } from './creditSummary';
import type { ShopThread } from './api/types';

function thread(
  shopName: string,
  requests: Array<{ id: string; status: string; asked?: number; offer?: number }>,
): ShopThread {
  return {
    shopName,
    shopPhone: null,
    messages: [],
    offers: [],
    visits: [],
    creditRequests: requests.map((entry) => ({
      id: entry.id,
      requestedAmount: entry.asked ?? null,
      offerAmount: entry.offer ?? null,
      note: null,
      status: entry.status,
      createdAt: null,
    })),
  };
}

describe('summariseShopCredit', () => {
  it('counts only what the shop has agreed to as owed', () => {
    const summary = summariseShopCredit({
      s1: thread('Al Rehman Traders', [
        { id: 'r1', status: 'accepted', asked: 500000, offer: 500000 },
        { id: 'r2', status: 'requested', asked: 40000 },
      ]),
    });

    expect(summary.outstanding).toBe(500000);
    expect(summary.creditors).toEqual([
      { shopId: 's1', shopName: 'Al Rehman Traders', owed: 500000 },
    ]);
    /* A request is not debt and not waiting on an answer. */
    expect(summary.waiting).toEqual([]);
  });

  it('reports an offer as waiting on the farmer, with the offered amount', () => {
    const summary = summariseShopCredit({
      s1: thread('Green Agro', [{ id: 'r1', status: 'offered', asked: 30000, offer: 27000 }]),
    });

    expect(summary.outstanding).toBe(0);
    expect(summary.waiting).toEqual([
      { shopId: 's1', shopName: 'Green Agro', requestId: 'r1', amount: 27000 },
    ]);
  });

  it('counts one shop twice over as one creditor', () => {
    const summary = summariseShopCredit({
      s1: thread('Malik', [
        { id: 'r1', status: 'accepted', asked: 10000 },
        { id: 'r2', status: 'agreed', asked: 15000 },
      ]),
    });

    expect(summary.creditors.length).toBe(1);
    expect(summary.outstanding).toBe(25000);
  });

  it('reads nothing out of a thread that has been forgotten', () => {
    expect(summariseShopCredit({}).outstanding).toBe(0);
    expect(summariseShopCredit({ s1: undefined }).waiting).toEqual([]);
  });
});
