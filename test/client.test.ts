import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { Extracto, ExtractoError, type FetchLike } from '../src/index';

// A scriptable fake fetch: each call shifts the next queued response.
function fakeFetch(
  responses: Array<{ status: number; body: unknown } | { throw: unknown }>,
): { fetch: FetchLike; calls: Array<{ url: string; init: any }> } {
  const calls: Array<{ url: string; init: any }> = [];
  const queue = [...responses];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error('no more queued responses');
    if ('throw' in next) throw next.throw;
    const text = JSON.stringify(next.body);
    return {
      status: next.status,
      ok: next.status >= 200 && next.status < 300,
      text: async () => text,
      headers: { get: () => null },
    };
  };
  return { fetch, calls };
}

const okBody = (data: unknown, extra: Record<string, unknown> = {}) => ({
  data,
  extracted_in_ms: 1840,
  cached: false,
  credits_used: 1,
  ...extra,
});

describe('Extracto.extract', () => {
  it('sends the wire schema and returns typed data', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 200, body: okBody({ title: 'Sony', price: 348 }) },
    ]);
    const client = new Extracto({ apiKey: 'exa_live_x', fetch });

    const product = await client.extract({
      url: 'https://example.com/p',
      schema: { title: z.string(), price: z.number() },
    });

    expect(product).toEqual({ title: 'Sony', price: 348 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://app.getextracto.dev/v1/extract');
    expect(calls[0]!.init.headers.Authorization).toBe('Bearer exa_live_x');
    expect(JSON.parse(calls[0]!.init.body)).toEqual({
      url: 'https://example.com/p',
      schema: { title: 'string', price: 'number' },
    });
  });

  it('exposes meta via extractWithMeta', async () => {
    const { fetch } = fakeFetch([
      { status: 200, body: okBody({ a: 1 }, { credits_used: 5, cached: true }) },
    ]);
    const client = new Extracto({ apiKey: 'k', fetch });
    const { data, meta } = await client.extractWithMeta({
      url: 'https://x.com',
      schema: { a: 'number' },
    });
    expect(data).toEqual({ a: 1 });
    expect(meta).toEqual({ extractedInMs: 1840, cached: true, creditsUsed: 5 });
  });

  it('throws a typed ExtractoError on a server error envelope', async () => {
    const { fetch } = fakeFetch([
      {
        status: 422,
        body: { error: { code: 'browser_blocked', message: 'anti-bot' } },
      },
    ]);
    const client = new Extracto({ apiKey: 'k', fetch, maxRetries: 0 });
    await expect(
      client.extract({ url: 'https://x.com', schema: { a: 'string' } }),
    ).rejects.toMatchObject({ code: 'browser_blocked', status: 422 });
  });

  it('surfaces quota_exceeded with the upgrade hint', async () => {
    const { fetch } = fakeFetch([
      {
        status: 402,
        body: {
          error: { code: 'quota_exceeded', message: 'out of pages' },
          upgrade: { plan: 'starter', name: 'Starter', pages_per_month: 5000, price_usd: 19 },
        },
      },
    ]);
    const client = new Extracto({ apiKey: 'k', fetch, maxRetries: 0 });
    try {
      await client.extract({ url: 'https://x.com', schema: { a: 'string' } });
      throw new Error('should have thrown');
    } catch (e) {
      const err = e as ExtractoError;
      expect(err.code).toBe('quota_exceeded');
      expect(err.upgrade?.plan).toBe('starter');
      expect(err.isRetryable).toBe(false);
    }
  });

  it('retries on a 503 and then succeeds', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 503, body: { error: { code: 'browser_unavailable', message: 'busy' } } },
      { status: 200, body: okBody({ a: 'ok' }) },
    ]);
    const client = new Extracto({ apiKey: 'k', fetch, maxRetries: 2 });
    const data = await client.extract({ url: 'https://x.com', schema: { a: 'string' } });
    expect(data).toEqual({ a: 'ok' });
    expect(calls).toHaveLength(2);
  });

  it('does not retry a non-retryable error', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 422, body: { error: { code: 'url_invalid', message: 'bad url' } } },
      { status: 200, body: okBody({ a: 'ok' }) },
    ]);
    const client = new Extracto({ apiKey: 'k', fetch, maxRetries: 3 });
    await expect(
      client.extract({ url: 'https://x.com', schema: { a: 'string' } }),
    ).rejects.toMatchObject({ code: 'url_invalid' });
    expect(calls).toHaveLength(1);
  });

  it('gives up after maxRetries and throws the last error', async () => {
    const { fetch, calls } = fakeFetch([
      { status: 503, body: { error: { code: 'model_error', message: '1' } } },
      { status: 503, body: { error: { code: 'model_error', message: '2' } } },
    ]);
    const client = new Extracto({ apiKey: 'k', fetch, maxRetries: 1 });
    await expect(
      client.extract({ url: 'https://x.com', schema: { a: 'string' } }),
    ).rejects.toMatchObject({ code: 'model_error' });
    expect(calls).toHaveLength(2);
  });

  it('wraps a network failure as network_error', async () => {
    const { fetch } = fakeFetch([{ throw: new Error('ECONNREFUSED') }]);
    const client = new Extracto({ apiKey: 'k', fetch, maxRetries: 0 });
    await expect(
      client.extract({ url: 'https://x.com', schema: { a: 'string' } }),
    ).rejects.toMatchObject({ code: 'network_error' });
  });

  it('reports a non-JSON edge body cleanly instead of crashing', async () => {
    const fetch: FetchLike = async () => ({
      status: 502,
      ok: false,
      text: async () => 'error code: 502',
      headers: { get: () => null },
    });
    const client = new Extracto({ apiKey: 'k', fetch, maxRetries: 0 });
    await expect(
      client.extract({ url: 'https://x.com', schema: { a: 'string' } }),
    ).rejects.toMatchObject({ code: 'internal_error', status: 502 });
  });

  it('validates the schema before any network call', async () => {
    const { fetch, calls } = fakeFetch([]);
    const client = new Extracto({ apiKey: 'k', fetch });
    await expect(
      client.extract({ url: 'https://x.com', schema: { a: 'integer' as 'string' } }),
    ).rejects.toMatchObject({ code: 'schema_invalid' });
    expect(calls).toHaveLength(0);
  });
});

describe('Extracto constructor', () => {
  it('throws unauthorized without an apiKey', () => {
    expect(() => new Extracto({ apiKey: '' })).toThrowError(ExtractoError);
  });

  it('strips trailing slashes from baseUrl', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: okBody({ a: 1 }) }]);
    const client = new Extracto({ apiKey: 'k', baseUrl: 'https://self.host/api/', fetch });
    await client.extract({ url: 'https://x.com', schema: { a: 'number' } });
    expect(calls[0]!.url).toBe('https://self.host/api/v1/extract');
  });
});
