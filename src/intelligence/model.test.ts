import { afterEach, describe, expect, it, vi } from 'vitest';
import { complete, resetModelCooldowns } from '../../supabase/functions/_shared/model';

function stubEnv(values: Record<string, string>) {
  vi.stubGlobal('Deno', {
    env: { get: (name: string) => values[name] },
  });
}

function response(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  } as Response;
}

function failing(body: unknown, status: number) {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function geminiText(text: string, status = 200) {
  return response(
    {
      candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
    },
    status,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // A model marked unavailable in one case must not be skipped in the next.
  resetModelCooldowns();
});

describe('model provider reliability', () => {
  it('reports missing credentials without calling the network', async () => {
    stubEnv({});
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'hi' }]);
    expect(reply).toMatchObject({ ok: false, reason: 'not_configured', attempts: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries a 429 and then returns the successful reply', async () => {
    stubEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test' });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({}, 429, { 'retry-after': '0' }))
      .mockResolvedValueOnce(geminiText('grounded answer'));
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'q' }], {
      maxAttempts: 2,
      retryBaseMs: 1,
      timeoutMs: 1000,
      attemptTimeoutMs: 100,
    });

    expect(reply).toMatchObject({ ok: true, text: 'grounded answer', provider: 'gemini', attempts: 2 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('uses a fallback model when the primary is not serving', async () => {
    stubEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test' });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        failing({ error: { message: 'This model is currently experiencing high demand.' } }, 503),
      )
      .mockResolvedValueOnce(geminiText('after fallback'));
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'q' }], {
      maxAttempts: 2,
      retryBaseMs: 1,
      timeoutMs: 1000,
      attemptTimeoutMs: 100,
    });
    expect(reply).toMatchObject({
      ok: true,
      text: 'after fallback',
      model: 'gemini-3.6-flash',
      attempts: 2,
    });
    expect(String(fetch.mock.calls[1]?.[0])).toContain('gemini-3.6-flash');
  });

  it('reports the provider message when every model in the chain refuses', async () => {
    stubEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test' });
    const fetch = vi
      .fn()
      .mockResolvedValue(
        failing({ error: { message: 'This model is currently experiencing high demand.' } }, 503),
      );
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'q' }], {
      maxAttempts: 1,
      timeoutMs: 2000,
      attemptTimeoutMs: 100,
    });
    expect(reply.ok).toBe(false);
    expect(reply.ok === false && reply.detail).toContain('high demand');
    // The primary and every configured fallback were each tried once.
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('does not retry a deterministic 4xx', async () => {
    stubEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test' });
    const fetch = vi.fn().mockResolvedValue(failing({}, 400));
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'q' }], {
      maxAttempts: 3,
      retryBaseMs: 1,
      timeoutMs: 1000,
      attemptTimeoutMs: 100,
    });
    expect(reply).toMatchObject({ ok: false, reason: 'unreachable', status: 400, attempts: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses a reply that was cut off by the output cap', async () => {
    stubEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test' });
    const fetch = vi.fn().mockResolvedValue(
      response(
        { candidates: [{ content: { parts: [{ text: 'اردو: آپ کے علاقے میں' }] }, finishReason: 'MAX_TOKENS' }] },
        200,
      ),
    );
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'q' }], {
      maxAttempts: 1,
      timeoutMs: 1000,
      attemptTimeoutMs: 100,
    });
    expect(reply).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('reports a malformed provider payload', async () => {
    stubEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test' });
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => {
        throw new Error('not json');
      },
    } as unknown as Response);
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'q' }], {
      maxAttempts: 1,
      timeoutMs: 1000,
      attemptTimeoutMs: 100,
    });
    expect(reply).toMatchObject({ ok: false, reason: 'malformed', attempts: 1 });
  });

  it('aborts a timed-out attempt and reports unreachable', async () => {
    // A one-model chain, so the assertion is about the timeout and not about
    // how many fallbacks happen to be configured.
    stubEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test', GEMINI_FALLBACK_MODELS: 'gemini-3.8-flash' });
    const fetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }));
    vi.stubGlobal('fetch', fetch);

    const reply = await complete([{ role: 'user', content: 'q' }], {
      maxAttempts: 1,
      timeoutMs: 1000,
      attemptTimeoutMs: 5,
    });
    expect(reply).toMatchObject({ ok: false, reason: 'unreachable', attempts: 1 });
  });
});
