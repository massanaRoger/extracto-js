// Public type surface for the Extracto SDK. Kept dependency-free: zod is an
// OPTIONAL peer, so we never import it (not even as a type). Schema fields written
// with zod are recognized structurally via the `_output` phantom every zod schema
// carries, which lets `extract()` infer return types without zod being installed.

/** The shorthand type literals the API understands. */
export type WireType = 'string' | 'number' | 'boolean' | 'array' | 'object';

/** A field descriptor on the wire: a type literal, a single-item array, or a
 *  nested object of descriptors. Mirrors the grammar in the API contract. */
export type WireDescriptor =
  | WireType
  | readonly [WireDescriptor]
  | { readonly [k: string]: WireDescriptor };

/** A complete request schema as the API receives it. */
export type WireSchema = Record<string, WireDescriptor>;

/**
 * Anything zod produces. Detected purely by the `_output` phantom field that every
 * zod schema carries, so the SDK needs no dependency on zod itself.
 */
export interface SchemaLike<Output = unknown> {
  readonly _output: Output;
}

/** Metadata returned alongside every successful extraction. */
export interface ExtractMeta {
  /** Wall-clock the pipeline spent producing the result, in milliseconds. */
  extractedInMs: number;
  /** True when the result came from the cache (no fresh render/model run). */
  cached: boolean;
  /** Quota credits this call consumed (1 normal, 5 for an anti-bot/stealth page). */
  creditsUsed: number;
}

/** A successful extraction with its data and metadata. */
export interface ExtractResult<T> {
  data: T;
  meta: ExtractMeta;
}

// --- Async jobs --------------------------------------------------------------

export type JobStatus = 'pending' | 'processing' | 'success' | 'failed';

/** Returned by createJob: the job id and where to poll its status. */
export interface JobAccepted {
  id: string;
  status: 'pending';
  statusUrl: string;
}

/** A job's current state (camelCase view of the /v1/jobs payload). */
export interface Job {
  id: string;
  status: JobStatus;
  url: string;
  /** Extracted data once the job succeeds, else null. */
  result: Record<string, unknown> | null;
  /** Stable error code on failure, else null. */
  error: string | null;
  creditsUsed: number | null;
  createdAt: number;
  completedAt: number | null;
}

// --- Static inference: schema field -> TypeScript type -----------------------

/** Infer the TS type of a single schema field, whether zod or shorthand. */
export type InferField<F> = F extends SchemaLike<infer O>
  ? O
  : F extends 'string'
    ? string
    : F extends 'number'
      ? number
      : F extends 'boolean'
        ? boolean
        : F extends 'array'
          ? unknown[]
          : F extends 'object'
            ? Record<string, unknown>
            : F extends readonly [infer Inner]
              ? InferField<Inner>[]
              : F extends Record<string, unknown>
                ? { [K in keyof F]: InferField<F[K]> }
                : unknown;

/** Infer the full result-data type from a request schema. */
export type InferSchema<S> = { [K in keyof S]: InferField<S[K]> };
