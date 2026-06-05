import { ExtractoError, errorFromBody } from './errors';
import { toWireSchema } from './schema';
import type { ExtractResult, InferSchema } from './types';

const DEFAULT_BASE_URL = 'https://app.getextracto.dev';
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;

/** Minimal fetch shape, so the SDK works on Node 18+, Deno, Bun, browsers, and Workers. */
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  status: number;
  ok: boolean;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
}>;

export interface ExtractoOptions {
  /** Your API key, e.g. `exa_live_...`. Required. */
  apiKey: string;
  /** API base URL. Defaults to https://api.getextracto.dev. */
  baseUrl?: string;
  /** Per-request timeout in ms (default 60000). The pipeline cap is ~100s. */
  timeoutMs?: number;
  /** Retries on transient failures (503/429/network). Default 2. */
  maxRetries?: number;
  /** Custom fetch (defaults to the global fetch). Useful for tests/proxies. */
  fetch?: FetchLike;
}

export interface ExtractParams<S extends Record<string, unknown>> {
  /** The public HTTPS URL to extract from. */
  url: string;
  /** Field name -> type. Values may be zod schemas or shorthand ('string', ['number'], {...}). */
  schema: S;
  /** Optional abort signal to cancel the request (in addition to the timeout). */
  signal?: AbortSignal;
}

interface SuccessBody {
  data: unknown;
  extracted_in_ms?: number;
  cached?: boolean;
  credits_used?: number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error('Aborted'));
      },
      { once: true },
    );
  });
}

/**
 * Extracto API client. Send a URL and a schema, get back validated, typed JSON.
 *
 * ```ts
 * import { Extracto, z } from 'extracto';
 * const client = new Extracto({ apiKey: process.env.API_KEY! });
 * const product = await client.extract({
 *   url: 'https://www.amazon.com/dp/B0CHX1W1XY',
 *   schema: { title: z.string(), price: z.number() },
 * });
 * product.title; // string
 * ```
 */
export class Extracto {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: ExtractoOptions) {
    if (!options || typeof options.apiKey !== 'string' || !options.apiKey) {
      throw new ExtractoError({
        code: 'unauthorized',
        message: 'An apiKey is required. Get one at https://app.getextracto.dev/keys.',
      });
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    const f = options.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!f) {
      throw new ExtractoError({
        code: 'network_error',
        message:
          'No fetch implementation found. Pass `fetch` in options or run on Node 18+.',
      });
    }
    this.fetchImpl = f;
  }

  /**
   * Extract structured data and return the typed `data` directly.
   * Throws {@link ExtractoError} on any failure (branch on `err.code`).
   */
  async extract<S extends Record<string, unknown>>(
    params: ExtractParams<S>,
  ): Promise<InferSchema<S>> {
    return (await this.extractWithMeta(params)).data;
  }

  /**
   * Extract structured data and return both the typed `data` and the call `meta`
   * (timing, cache hit, credits consumed).
   */
  async extractWithMeta<S extends Record<string, unknown>>(
    params: ExtractParams<S>,
  ): Promise<ExtractResult<InferSchema<S>>> {
    if (!params || typeof params.url !== 'string' || !params.url) {
      throw new ExtractoError({ code: 'url_invalid', message: 'A url is required.' });
    }
    // toWireSchema throws ExtractoError(schema_invalid) before any network call.
    const wireSchema = toWireSchema(params.schema);
    const payload = JSON.stringify({ url: params.url, schema: wireSchema });

    let attempt = 0;
    // attempts = 1 initial + maxRetries
    for (;;) {
      try {
        return await this.requestOnce<S>(payload, params.signal);
      } catch (err) {
        const retryable = err instanceof ExtractoError && err.isRetryable;
        if (!retryable || attempt >= this.maxRetries) throw err;
        const wait =
          (err as ExtractoError).retryAfterSeconds != null
            ? (err as ExtractoError).retryAfterSeconds! * 1000
            : backoffMs(attempt);
        await sleep(wait, params.signal);
        attempt++;
      }
    }
  }

  private async requestOnce<S extends Record<string, unknown>>(
    payload: string,
    userSignal?: AbortSignal,
  ): Promise<ExtractResult<InferSchema<S>>> {
    const controller = new AbortController();
    const onAbort = () => controller.abort(userSignal?.reason);
    if (userSignal) {
      if (userSignal.aborted) controller.abort(userSignal.reason);
      else userSignal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new Error('timeout')), this.timeoutMs);

    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/extract`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: payload,
        signal: controller.signal,
      });
    } catch (err) {
      const aborted = (err as Error)?.name === 'AbortError' || controller.signal.aborted;
      throw new ExtractoError({
        code: aborted ? 'client_timeout' : 'network_error',
        message: aborted
          ? `Request timed out after ${this.timeoutMs}ms.`
          : `Network request failed: ${(err as Error)?.message ?? String(err)}`,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
      userSignal?.removeEventListener('abort', onAbort);
    }

    const raw = await res.text();
    let body: unknown = undefined;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      // Non-JSON body (e.g. an edge error page). Surface a clean error.
      throw new ExtractoError({
        code: res.ok ? 'internal_error' : 'internal_error',
        message: `Unexpected non-JSON response (HTTP ${res.status}).`,
        status: res.status,
      });
    }

    if (!res.ok) throw errorFromBody(res.status, body);

    const ok = body as SuccessBody;
    return {
      data: ok.data as InferSchema<S>,
      meta: {
        extractedInMs: typeof ok.extracted_in_ms === 'number' ? ok.extracted_in_ms : 0,
        cached: ok.cached === true,
        creditsUsed: typeof ok.credits_used === 'number' ? ok.credits_used : 1,
      },
    };
  }
}

/** Exponential backoff with a small fixed base; capped at 8s. */
function backoffMs(attempt: number): number {
  return Math.min(8000, 500 * 2 ** attempt);
}
