import { describe, it, expect } from 'vitest';
import { verifyWebhookSignature } from '../src/webhook';

const NOW = 1_700_000_000_000;
const SECRET = 'whsec_test';

async function sign(secret: string, body: string, nowMs: number): Promise<string> {
  const t = Math.floor(nowMs / 1000);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `t=${t},v1=${hex}`;
}

describe('verifyWebhookSignature', () => {
  const body = JSON.stringify({ type: 'job.completed', job: { id: 'j1' } });

  it('accepts a valid signature within tolerance', async () => {
    const header = await sign(SECRET, body, NOW);
    expect(await verifyWebhookSignature(SECRET, body, header, { nowMs: NOW })).toBe(true);
  });

  it('rejects a tampered body', async () => {
    const header = await sign(SECRET, body, NOW);
    expect(
      await verifyWebhookSignature(SECRET, body + 'x', header, { nowMs: NOW }),
    ).toBe(false);
  });

  it('rejects the wrong secret', async () => {
    const header = await sign(SECRET, body, NOW);
    expect(
      await verifyWebhookSignature('whsec_other', body, header, { nowMs: NOW }),
    ).toBe(false);
  });

  it('rejects a stale timestamp (replay)', async () => {
    const header = await sign(SECRET, body, NOW - 10 * 60 * 1000);
    expect(await verifyWebhookSignature(SECRET, body, header, { nowMs: NOW })).toBe(false);
  });

  it('rejects a missing or malformed header', async () => {
    expect(await verifyWebhookSignature(SECRET, body, null, { nowMs: NOW })).toBe(false);
    expect(await verifyWebhookSignature(SECRET, body, 'garbage', { nowMs: NOW })).toBe(false);
  });
});
