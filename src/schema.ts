import type { WireDescriptor, WireSchema } from './types';
import { ExtractoError } from './errors';

// Convert a user-facing schema into the wire shorthand the API accepts. A field may
// be a zod schema (recognized structurally, so zod stays an optional peer), a type
// literal ('string' | 'number' | ...), a single-item array, or a nested object —
// mixed freely. We never import zod; we read the same `_def` shape zod exposes,
// supporting both the v3 (`_def.typeName`) and v4 (`_def.type`) layouts.

const VALID_LITERALS = new Set(['string', 'number', 'boolean', 'array', 'object']);

/** Structural check: zod schemas expose a `safeParse` method and a `_def`. */
function isZodSchema(v: unknown): v is { _def: Record<string, unknown>; safeParse: unknown } {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as { safeParse?: unknown }).safeParse === 'function' &&
    typeof (v as { _def?: unknown })._def === 'object'
  );
}

/** Map a zod schema to its wire descriptor, unwrapping wrappers and recursing. */
function zodToWire(schema: { _def: Record<string, unknown> }, depth: number): WireDescriptor {
  if (depth > 6) {
    throw new ExtractoError({
      code: 'schema_invalid',
      message: 'Schema is nested too deeply.',
    });
  }
  const def = schema._def;
  // v3 exposes ZodFirstPartyTypeKind on `typeName`; v4 a lowercase `type`.
  const kind = String((def.typeName ?? def.type ?? '') as string);

  switch (kind) {
    case 'ZodString':
    case 'string':
    case 'ZodEnum':
    case 'enum':
    case 'ZodNativeEnum':
    case 'nativeEnum':
    case 'ZodDate':
    case 'date':
      return 'string';
    case 'ZodNumber':
    case 'number':
    case 'ZodBigInt':
    case 'bigint':
      return 'number';
    case 'ZodBoolean':
    case 'boolean':
      return 'boolean';
    case 'ZodLiteral':
    case 'literal': {
      const t = typeof (def.value as unknown);
      return t === 'number' ? 'number' : t === 'boolean' ? 'boolean' : 'string';
    }
    case 'ZodArray':
    case 'array': {
      const inner = (def.type ?? def.element) as { _def: Record<string, unknown> } | undefined;
      return inner ? [zodToWire(inner, depth + 1)] : ['string'];
    }
    case 'ZodTuple':
    case 'tuple':
      return 'array';
    case 'ZodObject':
    case 'object': {
      const shapeRaw = def.shape;
      const shape = (typeof shapeRaw === 'function' ? shapeRaw() : shapeRaw) as Record<
        string,
        unknown
      >;
      const out: Record<string, WireDescriptor> = {};
      for (const key of Object.keys(shape ?? {})) {
        out[key] = toWireField(shape[key], depth + 1);
      }
      return out;
    }
    case 'ZodRecord':
    case 'record':
    case 'ZodMap':
    case 'map':
      return 'object';
    // Wrappers: unwrap and recurse into the inner schema.
    case 'ZodOptional':
    case 'optional':
    case 'ZodNullable':
    case 'nullable':
    case 'ZodReadonly':
    case 'readonly':
    case 'ZodBranded':
    case 'ZodDefault':
    case 'default':
    case 'ZodCatch':
    case 'catch': {
      const inner = (def.innerType ?? def.type) as
        | { _def: Record<string, unknown> }
        | undefined;
      if (inner) return zodToWire(inner, depth + 1);
      break;
    }
    case 'ZodEffects':
    case 'pipe':
    case 'pipeline': {
      const inner = (def.schema ?? def.in ?? def.out) as
        | { _def: Record<string, unknown> }
        | undefined;
      if (inner) return zodToWire(inner, depth + 1);
      break;
    }
  }

  throw new ExtractoError({
    code: 'schema_invalid',
    message: `Unsupported zod type "${kind || 'unknown'}". Use string, number, boolean, array, object, or nested combinations.`,
  });
}

/** Convert one schema field (zod, literal, array, or nested object) to wire form. */
function toWireField(field: unknown, depth: number): WireDescriptor {
  if (isZodSchema(field)) return zodToWire(field, depth);

  if (typeof field === 'string') {
    if (!VALID_LITERALS.has(field)) {
      throw new ExtractoError({
        code: 'schema_invalid',
        message: `"${field}" is not a valid type. Use string, number, boolean, array, or object.`,
      });
    }
    return field as WireDescriptor;
  }

  if (Array.isArray(field)) {
    if (field.length !== 1) {
      throw new ExtractoError({
        code: 'schema_invalid',
        message: 'Array descriptors must contain exactly one item, e.g. ["string"].',
      });
    }
    return [toWireField(field[0], depth + 1)];
  }

  if (field && typeof field === 'object') {
    const out: Record<string, WireDescriptor> = {};
    const keys = Object.keys(field as Record<string, unknown>);
    if (keys.length === 0) {
      throw new ExtractoError({
        code: 'schema_invalid',
        message: 'Nested object descriptors must have at least one field.',
      });
    }
    for (const key of keys) {
      out[key] = toWireField((field as Record<string, unknown>)[key], depth + 1);
    }
    return out;
  }

  throw new ExtractoError({
    code: 'schema_invalid',
    message: `Unsupported schema field of type ${typeof field}.`,
  });
}

/**
 * Convert a user schema (record of zod schemas and/or shorthand descriptors) into
 * the JSON shorthand the API expects. Throws ExtractoError(schema_invalid) for
 * anything the wire grammar cannot represent.
 */
export function toWireSchema(schema: Record<string, unknown>): WireSchema {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new ExtractoError({
      code: 'schema_invalid',
      message: 'Schema must be an object mapping field names to types.',
    });
  }
  const out: WireSchema = {};
  for (const key of Object.keys(schema)) {
    out[key] = toWireField(schema[key], 0);
  }
  return out;
}
