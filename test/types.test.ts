import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { Extracto, type InferSchema } from '../src/index';

// These assertions are checked by `tsc --noEmit` (tsconfig includes `test`). The
// runtime body only exists so vitest counts the file; the value is the static types.

/** Compile error unless A and B are the exact same type. */
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
  ? true
  : false;
function assertType<_T extends true>(): void {}

describe('static type inference', () => {
  it('infers data types from a zod schema', () => {
    type S = { title: z.ZodString; price: z.ZodNumber; tags: z.ZodArray<z.ZodString> };
    type Out = InferSchema<S>;
    assertType<Equals<Out, { title: string; price: number; tags: string[] }>>();
    expect(true).toBe(true);
  });

  it('infers data types from shorthand', () => {
    type S = { title: 'string'; price: 'number'; ok: 'boolean' };
    type Out = InferSchema<S>;
    assertType<Equals<Out, { title: string; price: number; ok: boolean }>>();
    expect(true).toBe(true);
  });

  it('infers nested shorthand objects and arrays', () => {
    type S = { author: { name: 'string' }; reviews: [{ rating: 'number' }] };
    type Out = InferSchema<S>;
    assertType<
      Equals<Out, { author: { name: string }; reviews: { rating: number }[] }>
    >();
    expect(true).toBe(true);
  });

  it('extract() resolves to the inferred data type', async () => {
    const client = new Extracto({
      apiKey: 'k',
      // a fetch that never actually runs in this type-only test path
      fetch: async () => ({
        status: 200,
        ok: true,
        text: async () => JSON.stringify({ data: { title: 'x', price: 1 } }),
        headers: { get: () => null },
      }),
    });
    const product = await client.extract({
      url: 'https://x.com',
      schema: { title: z.string(), price: z.number() },
    });
    assertType<Equals<typeof product, { title: string; price: number }>>();
    expect(product.title).toBe('x');
  });
});
