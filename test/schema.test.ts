import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { toWireSchema } from '../src/schema';
import { ExtractoError } from '../src/errors';

describe('toWireSchema — zod inputs', () => {
  it('maps primitive zod types to wire literals', () => {
    expect(
      toWireSchema({
        title: z.string(),
        price: z.number(),
        in_stock: z.boolean(),
        reviews: z.number().int(),
      }),
    ).toEqual({
      title: 'string',
      price: 'number',
      in_stock: 'boolean',
      reviews: 'number',
    });
  });

  it('unwraps optional, nullable, and default wrappers', () => {
    expect(
      toWireSchema({
        a: z.string().optional(),
        b: z.number().nullable(),
        c: z.boolean().default(false),
        d: z.string().nullish(),
      }),
    ).toEqual({ a: 'string', b: 'number', c: 'boolean', d: 'string' });
  });

  it('maps enums, literals, and dates to their base type', () => {
    expect(
      toWireSchema({
        status: z.enum(['active', 'archived']),
        kind: z.literal('book'),
        count: z.literal(3),
        flag: z.literal(true),
        created: z.date(),
      }),
    ).toEqual({
      status: 'string',
      kind: 'string',
      count: 'number',
      flag: 'boolean',
      created: 'string',
    });
  });

  it('maps zod arrays to single-item wire arrays', () => {
    expect(
      toWireSchema({
        tags: z.array(z.string()),
        prices: z.array(z.number()),
      }),
    ).toEqual({ tags: ['string'], prices: ['number'] });
  });

  it('maps nested zod objects and arrays of objects', () => {
    expect(
      toWireSchema({
        author: z.object({ name: z.string(), age: z.number() }),
        reviews: z.array(z.object({ rating: z.number(), text: z.string() })),
      }),
    ).toEqual({
      author: { name: 'string', age: 'number' },
      reviews: [{ rating: 'number', text: 'string' }],
    });
  });

  it('throws schema_invalid for an unsupported zod type', () => {
    try {
      toWireSchema({ when: z.symbol() as unknown as z.ZodTypeAny });
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ExtractoError);
      expect((e as ExtractoError).code).toBe('schema_invalid');
    }
  });
});

describe('toWireSchema — shorthand inputs', () => {
  it('passes through valid literal strings', () => {
    expect(toWireSchema({ title: 'string', price: 'number' })).toEqual({
      title: 'string',
      price: 'number',
    });
  });

  it('accepts single-item arrays and nested objects', () => {
    expect(
      toWireSchema({
        tags: ['string'],
        author: { name: 'string' },
        reviews: [{ rating: 'number' }],
      }),
    ).toEqual({
      tags: ['string'],
      author: { name: 'string' },
      reviews: [{ rating: 'number' }],
    });
  });

  it('rejects an unknown literal type', () => {
    expect(() => toWireSchema({ x: 'integer' as unknown as 'string' })).toThrowError(
      ExtractoError,
    );
  });

  it('rejects an array with not exactly one item', () => {
    expect(() =>
      toWireSchema({ x: ['string', 'string'] as unknown as ['string'] }),
    ).toThrowError(/exactly one item/);
  });

  it('rejects an empty nested object', () => {
    expect(() => toWireSchema({ x: {} })).toThrowError(/at least one field/);
  });
});

describe('toWireSchema — mixed and invalid roots', () => {
  it('allows mixing zod and shorthand in one schema', () => {
    expect(
      toWireSchema({ title: z.string(), tags: ['string'], price: 'number' }),
    ).toEqual({ title: 'string', tags: ['string'], price: 'number' });
  });

  it('rejects a non-object schema root', () => {
    expect(() => toWireSchema(null as unknown as Record<string, unknown>)).toThrowError(
      ExtractoError,
    );
    expect(() => toWireSchema([] as unknown as Record<string, unknown>)).toThrowError(
      ExtractoError,
    );
  });
});
