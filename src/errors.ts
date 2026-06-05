// Typed errors. Every machine-readable failure the API can return travels in
// `error.code`, independent of the HTTP status (the API deliberately avoids 502/504
// because the edge rewrites them). The SDK surfaces that code as `error.code` here.

/** The full set of error codes the /v1 API can return in `error.code`. */
export type ExtractoErrorCode =
  // request validation
  | 'url_invalid'
  | 'blocked_domain'
  | 'schema_invalid'
  | 'schema_too_large'
  | 'schema_too_many_fields'
  | 'schema_injection'
  // extraction pipeline
  | 'timeout'
  | 'browser_error'
  | 'browser_blocked'
  | 'browser_unavailable'
  | 'upstream_error'
  | 'model_error'
  | 'schema_mismatch'
  // handler / middleware
  | 'bad_request'
  | 'unauthorized'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'ip_rate_limited'
  | 'internal_error'
  // client-side (never returned by the server)
  | 'network_error'
  | 'client_timeout';

/** Codes worth retrying: transient capacity, rate limits, and the network. */
const RETRYABLE: ReadonlySet<string> = new Set([
  'timeout',
  'browser_unavailable',
  'model_error',
  'rate_limited',
  'ip_rate_limited',
  'network_error',
  'client_timeout',
]);

export interface UpgradeHint {
  plan: string;
  name: string;
  pages_per_month: number;
  price_usd: number;
}

export interface ExtractoErrorInit {
  code: ExtractoErrorCode;
  message: string;
  /** HTTP status, when the failure came from a server response. */
  status?: number;
  /** Present on rate-limit / capacity errors: seconds to wait before retrying. */
  retryAfterSeconds?: number;
  /** Present on a quota_exceeded error when a higher plan exists. */
  upgrade?: UpgradeHint | null;
  /** The underlying error, for network/client faults. */
  cause?: unknown;
}

/**
 * The single error type the SDK throws. Branch on `err.code` (stable) rather than
 * the message. `err.isRetryable` is true for transient faults the client may retry.
 */
export class ExtractoError extends Error {
  readonly code: ExtractoErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly upgrade?: UpgradeHint | null;

  constructor(init: ExtractoErrorInit) {
    super(init.message, init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = 'ExtractoError';
    this.code = init.code;
    this.status = init.status;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.upgrade = init.upgrade;
    // Restore prototype chain for instanceof across transpile targets.
    Object.setPrototypeOf(this, ExtractoError.prototype);
  }

  /** True if retrying the same request later might succeed. */
  get isRetryable(): boolean {
    return RETRYABLE.has(this.code);
  }
}

/** Build an ExtractoError from a parsed `{ error: { code, message } }` body. */
export function errorFromBody(status: number, body: unknown): ExtractoError {
  const b = (body ?? {}) as Record<string, unknown>;
  const err = (b.error ?? {}) as Record<string, unknown>;
  const code = (typeof err.code === 'string' ? err.code : codeFromStatus(status)) as ExtractoErrorCode;
  const message =
    typeof err.message === 'string' && err.message
      ? err.message
      : `Request failed with status ${status}.`;
  return new ExtractoError({
    code,
    message,
    status,
    retryAfterSeconds:
      typeof b.retry_after_seconds === 'number' ? b.retry_after_seconds : undefined,
    upgrade: (b.upgrade as UpgradeHint | null | undefined) ?? undefined,
  });
}

/** Best-effort code when the body has no `error.code` (e.g. an edge error page). */
function codeFromStatus(status: number): ExtractoErrorCode {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'unauthorized';
    case 402:
      return 'quota_exceeded';
    case 429:
      return 'rate_limited';
    case 503:
      return 'browser_unavailable';
    default:
      return 'internal_error';
  }
}
