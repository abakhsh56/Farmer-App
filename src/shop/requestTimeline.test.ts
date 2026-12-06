import { describe, expect, it } from 'vitest';
import { requestTimeline } from './ChatRequestCards';
import type { ShopCreditRequest } from './api/types';

/*
 * A basket used to be drawn twice — the order card and the shop's credit row as a
 * "Product request" / second "Order request". The order card is the only widget
 * for a basket now, whatever the order's own state.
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
  it('leaves a basket to its order card, without a second widget', () => {
    const items = requestTimeline({ creditRequests: [row()], visits: [] });
    expect(items).toEqual([]);
  });

  it('does the same for a shop decision on that basket', () => {
    const items = requestTimeline({
      creditRequests: [row({ status: 'accepted', offerAmount: 3200 })],
      visits: [],
    });
    expect(items).toEqual([]);
  });

  it('draws an ordinary credit request as before', () => {
    const items = requestTimeline({
      creditRequests: [row({ note: 'Need urea on credit' })],
      visits: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('credit');
    expect(items[0]?.request?.requestedAmount).toBe(3200);
  });
});
