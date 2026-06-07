// Verify the signature on an incoming Extracto result webhook. Mirrors the server
// scheme: HMAC-SHA256 over `${t}.${rawBody}` with your endpoint secret, sent as an
// `X-Extracto-Signature: t=<unix>,v1=<hex>` header. Uses Web Crypto (available on
// Node 18+, Deno, Bun, browsers, and Workers), so the SDK stays dependency-free.

export const SIGNATURE_HEADER = 'X-Extracto-Signature';

export interface VerifyWebhookOptions {
  /** Max age of the signed timestamp, in seconds (default 300). Guards against replay. */
  toleranceSeconds?: number;
  /** Injected clock for tests; defaults to Date.now(). */
  nowMs?: number;
}

function parseHeader(header: string): { t: number; v1: string[] } {
  let t = 0;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't') t = parseInt(v, 10);
    else if (k === 'v1') v1.push(v);
  }
  return { t, v1 };
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verify an Extracto webhook delivery. Pass the raw request body (exact bytes) and
 * the `X-Extracto-Signature` header value. Returns true only when a signature
 * matches and the timestamp is within tolerance.
 *
 * ```ts
 * const ok = await verifyWebhookSignature(secret, rawBody, req.headers['x-extracto-signature']);
 * if (!ok) return res.status(400).end();
 * ```
 */
export async function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null | undefined,
  opts: VerifyWebhookOptions = {},
): Promise<boolean> {
  if (!signatureHeader) return false;
  const { t, v1 } = parseHeader(signatureHeader);
  if (!t || v1.length === 0) return false;

  const tolerance = opts.toleranceSeconds ?? 300;
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSec - t) > tolerance) return false;

  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  return v1.some((candidate) => timingSafeEqual(candidate, expected));
}
