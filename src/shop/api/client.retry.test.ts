import { describe, expect, it, vi } from 'vitest';
import { callShopRpc } from '@/shop/api/client';

/**
 * One retry, and only where a repeat is harmless.
 *
 * The staging shop project answered the first `farmer_api_start` after a quiet
 * period with `500 canceling statement due to statement timeout`, then succeeded
 * on every attempt after it. That transient failure reached the farmer as "the
 * shop could not be reached" — a dead end for something a second attempt fixes.
 */

const config = { url: 'https://shop.test', key: 'public-key', configured: true };

function respond(status: number, body: unknown = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('callShopRpc — transient failures', () => {
  it('retries a write-safe call once when the shop answers 500, and returns the second answer', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond(500, { message: 'canceling statement due to statement timeout' }))
      .mockResolvedValueOnce(respond(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await callShopRpc('farmer_api_start', { p_phone: '923001234567' }, config, {
      retryTransient: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ok: true, data: { ok: true } });
    vi.unstubAllGlobals();
  });

  it('does not retry a message, because a second write could post it twice', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond(500, { message: 'timeout' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await callShopRpc(
      'farmer_api_send_message',
      { p_token: 'a'.repeat(32), p_body: 'hello', p_shop_id: null },
      config,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    vi.unstubAllGlobals();
  });

  it('stops after one retry, so a shop that is really down still fails quickly', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond(500, { message: 'timeout' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await callShopRpc('farmer_api_thread', { p_token: 'x' }, config, {
      retryTransient: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(false);
    vi.unstubAllGlobals();
  });
});
