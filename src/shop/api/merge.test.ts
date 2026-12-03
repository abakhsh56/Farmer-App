import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/data/chat';
import { mergeThread, type ShopThread } from './types';

function thread(messages: ChatMessage[]): ShopThread {
  return {
    shopName: 'DG khan branch',
    shopPhone: null,
    messages,
    creditRequests: [],
    offers: [],
    visits: [],
  };
}

const msg = (id: number, serverId: string, sentAt: string, from: 'me' | 'dealer' = 'dealer'): ChatMessage => ({
  id,
  serverId,
  from,
  text: `m${id}`,
  sentAt,
});

describe('mergeThread', () => {
  it('keeps a reply an older read did not carry', () => {
    const fresh = thread([
      msg(1, 'a', '2026-12-03T10:00:00Z'),
      msg(2, 'b', '2026-12-03T10:01:00Z'),
    ]);
    const stale = thread([msg(1, 'a', '2026-12-03T10:00:00Z')]);

    const merged = mergeThread(fresh, stale);

    expect(merged.messages.map((message) => message.serverId)).toEqual(['a', 'b']);
    expect(merged.messages.map((message) => message.id)).toEqual([1, 2]);
  });

  it('does not duplicate a message both reads carry', () => {
    const a = thread([msg(1, 'a', '2026-12-03T10:00:00Z'), msg(2, 'b', '2026-12-03T10:01:00Z')]);
    const b = thread([msg(1, 'a', '2026-12-03T10:00:00Z')]);

    expect(mergeThread(a, b).messages).toHaveLength(2);
  });

  it('takes the newer copy of a message, and the new read’s other facts', () => {
    const previous = thread([{ ...msg(1, 'a', '2026-12-03T10:00:00Z'), text: 'old' }]);
    const next: ShopThread = {
      ...thread([{ ...msg(1, 'a', '2026-12-03T10:00:00Z'), text: 'new' }]),
      shopName: 'Auto Shop Staging',
    };

    const merged = mergeThread(previous, next);
    expect(merged.messages[0]?.text).toBe('new');
    expect(merged.shopName).toBe('Auto Shop Staging');
  });

  it('orders the union by the shop’s clock', () => {
    const previous = thread([
      msg(1, 'a', '2026-12-03T10:00:00Z'),
      msg(2, 'c', '2026-12-03T10:02:00Z'),
    ]);
    const next = thread([
      msg(1, 'a', '2026-12-03T10:00:00Z'),
      msg(2, 'b', '2026-12-03T10:01:00Z'),
    ]);

    expect(mergeThread(previous, next).messages.map((message) => message.serverId)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('returns the first read untouched when there is nothing to merge with', () => {
    const only = thread([msg(1, 'a', '2026-12-03T10:00:00Z')]);
    expect(mergeThread(undefined, only)).toBe(only);
  });
});
