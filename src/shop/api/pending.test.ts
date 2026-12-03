import { describe, expect, it } from 'vitest';
import { newClientId, parsePending, queueText, settleText, type PendingTextMessage } from './pending';

/**
 * The client id is the whole of `p_client_id`: the same key must survive a retry,
 * and a deliberate second message must not borrow the first one's key.
 */

describe('newClientId', () => {
  it('is a v4 uuid the shop’s column will accept', () => {
    const id = newClientId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newClientId()).not.toBe(id);
  });
});

describe('queueText', () => {
  it('reuses the pending key when the same line is sent again', () => {
    const first = queueText([], { shopId: 's1', body: 'kitna hai?', now: 1_000 });
    const retry = queueText(first.items, { shopId: 's1', body: 'kitna hai?', now: 4_000 });

    expect(retry.item.clientId).toBe(first.item.clientId);
    expect(retry.item.attempts).toBe(1);
    expect(retry.items).toHaveLength(1);
  });

  it('mints a new key for a different line, or a different shop', () => {
    const first = queueText([], { shopId: 's1', body: 'kitna hai?', now: 1_000 });
    const otherBody = queueText(first.items, { shopId: 's1', body: 'kal aata hoon', now: 2_000 });
    const otherShop = queueText(otherBody.items, { shopId: 's2', body: 'kitna hai?', now: 3_000 });

    const ids = new Set(otherShop.items.map((entry) => entry.clientId));
    expect(ids.size).toBe(3);
  });

  it('does not reuse a key outside the retry window', () => {
    const first = queueText([], { shopId: 's1', body: 'salam', now: 1_000 });
    const later = queueText(first.items, { shopId: 's1', body: 'salam', now: 1_000 + 11 * 60_000 });

    expect(later.items).toHaveLength(2);
    expect(later.item.clientId).not.toBe(first.item.clientId);
  });

  it('starts a fresh key once the shop accepted the line', () => {
    const first = queueText([], { shopId: 's1', body: 'shukriya', now: 1_000 });
    const settled = settleText(first.items, first.item.clientId);
    const again = queueText(settled, { shopId: 's1', body: 'shukriya', now: 2_000 });

    expect(settled).toHaveLength(0);
    expect(again.item.clientId).not.toBe(first.item.clientId);
  });
});

describe('parsePending', () => {
  it('drops a row it cannot use rather than guessing', () => {
    const rows: unknown[] = [
      { clientId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', shopId: 's1', body: 'ok', createdAt: 1, attempts: 0 },
      { clientId: 'short', shopId: 's1', body: 'no', createdAt: 1 },
      { clientId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', shopId: 's1', body: '   ', createdAt: 1 },
      { clientId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', shopId: null, body: 'kept', createdAt: 2, attempts: 3 },
    ];

    const parsed = parsePending(JSON.stringify(rows));
    expect(parsed.map((row) => row.body)).toEqual(['ok', 'kept']);
    expect(parsed[1]?.attempts).toBe(3);
    expect(parsePending('not json')).toEqual([]);
  });

  it('keeps a parsed row shaped exactly as the sender wrote it', () => {
    const original: PendingTextMessage = {
      clientId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      shopId: 's1',
      body: 'kal aaunga',
      createdAt: 42,
      attempts: 2,
    };
    expect(parsePending(JSON.stringify([original]))).toEqual([original]);
  });
});
