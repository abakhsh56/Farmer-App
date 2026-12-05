import { describe, expect, it } from 'vitest';
import { orderIdOf, requestTimeline } from './ChatRequestCards';
import type { ShopCreditRequest } from './api/types';

/*
 * The conversation used to draw a basket twice — the order card and the shop's
 * credit row as a "Product request". These cases pin the one-card rule and the
 * fallback that keeps a request visible when its order has not reached the phone.
 */

function row(overrides: Partial<ShopCreditRequest> = {}): ShopCreditRequest {
  return {
    id: 'req_1',
    requestedAmount: 3200,
    offerAmount: null,
    note: 'Products request — Order ord_cart_mxayp1du\nImg Product × 4',
    status: 'pending',
    createdAt: '2026-12-05T10:00:00.000Z',
    ...overrides,
  };
}

describe('requestTimeline', () => {
  it('leaves a basket to its order card when the phone holds that order', () => {
    const items = requestTimeline({ creditRequests: [row()], visits: [] }, new Set(['ord_cart_mxayp1du']));
    expect(items).toEqual([]);
  });

  it('keeps the row readable — amount, status, note — until the order arrives', () => {
    const items = requestTimeline({ creditRequests: [row()], visits: [] });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'credit',
      orderRef: 'ord_cart_mxayp1du',
      state: 'requested',
    });
    expect(orderIdOf(items[0]?.request?.note)).toBe('ord_cart_mxayp1du');
    expect(items[0]?.request?.requestedAmount).toBe(3200);
  });

  it('draws an ordinary credit request as before', () => {
    const items = requestTimeline(
      { creditRequests: [row({ note: 'Need urea on credit' })], visits: [] },
      new Set(),
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.orderRef).toBeUndefined();
    expect(items[0]?.kind).toBe('credit');
  });
});
