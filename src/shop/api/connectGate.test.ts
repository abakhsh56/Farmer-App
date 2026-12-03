import { describe, expect, it, vi } from 'vitest';
import { singleFlight } from './connectGate';

describe('singleFlight', () => {
  it('runs one introduction for callers that arrive together', async () => {
    const started: string[] = [];
    const gate = singleFlight(async (shopId: string) => {
      started.push(shopId);
      await Promise.resolve();
      return shopId;
    });

    /* The four doors of one tap. A start is a write that retires the live token,
       so all four must share one call and one answer. */
    const answers = await Promise.all([
      gate('shop-a'),
      gate('shop-a'),
      gate('shop-b'),
      gate('shop-a'),
    ]);

    expect(started).toEqual(['shop-a']);
    expect(answers).toEqual(['shop-a', 'shop-a', 'shop-a', 'shop-a']);
  });

  it('lets the next tap start again once the first has settled', async () => {
    const task = vi.fn(async (shopId: string) => shopId);
    const gate = singleFlight(task);

    expect(await gate('shop-a')).toBe('shop-a');
    expect(await gate('shop-b')).toBe('shop-b');
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('is not wedged by a failure', async () => {
    let calls = 0;
    const gate = singleFlight(async () => {
      calls += 1;
      if (calls === 1) throw new Error('PGRST202');
      return 'ok';
    });

    await expect(gate()).rejects.toThrow('PGRST202');
    await expect(gate()).resolves.toBe('ok');
    expect(calls).toBe(2);
  });
});
