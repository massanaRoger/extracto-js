# extracto

Official TypeScript/JavaScript SDK for [Extracto](https://getextracto.dev) — turn any URL plus a schema into validated, typed JSON. No prompt engineering, no HTML parsing.

```bash
npm install extracto
```

`zod` is an optional peer dependency. Install it if you want to define schemas with `z.*` and get full type inference:

```bash
npm install zod
```

## Quick start

```ts
import { Extracto } from 'extracto';
import { z } from 'zod';

const client = new Extracto({ apiKey: process.env.API_KEY! });

const product = await client.extract({
  url: 'https://www.amazon.com/dp/B0CHX1W1XY',
  schema: {
    title: z.string(),
    price: z.number(),
    rating: z.number(),
    reviews_count: z.number().int(),
  },
});

// `product` is fully typed from the schema
product.title; // string
product.price; // number
```

Get an API key at [app.getextracto.dev/keys](https://app.getextracto.dev/keys).

## Two ways to write a schema

**With zod** (recommended — full type inference and editor autocomplete):

```ts
const data = await client.extract({
  url: 'https://news.ycombinator.com',
  schema: {
    stories: z.array(z.object({ title: z.string(), points: z.number() })),
  },
});
data.stories[0].title; // string
```

**Shorthand** (no zod required — still typed via inference):

```ts
const data = await client.extract({
  url: 'https://news.ycombinator.com',
  schema: {
    stories: [{ title: 'string', points: 'number' }],
  },
});
```

The shorthand grammar:

| Form | Meaning |
| --- | --- |
| `'string' \| 'number' \| 'boolean'` | a scalar field |
| `'array'` / `'object'` | an untyped list / object |
| `['<descriptor>']` | a list of the inner descriptor (exactly one item) |
| `{ key: <descriptor>, ... }` | a nested object |

Schemas are limited to **15 top-level fields**, under **2 KB**, nested up to 4 levels — see the [API docs](https://getextracto.dev/docs).

## Getting metadata

`extract()` returns just the data. Use `extractWithMeta()` for timing, cache status, and credits consumed:

```ts
const { data, meta } = await client.extractWithMeta({
  url: 'https://example.com',
  schema: { title: z.string() },
});

meta.extractedInMs; // number
meta.cached;        // boolean
meta.creditsUsed;   // 1 normally, 5 for an anti-bot / stealth page
```

## Error handling

Every failure throws an `ExtractoError`. Branch on the stable `code`, not the message:

```ts
import { Extracto, ExtractoError } from 'extracto';

try {
  await client.extract({ url, schema });
} catch (err) {
  if (err instanceof ExtractoError) {
    console.error(err.code, err.status, err.message);
    if (err.code === 'quota_exceeded') console.log('Upgrade to', err.upgrade?.name);
    if (err.isRetryable) {
      // transient — the SDK already retried; back off and try again later
    }
  }
}
```

Common codes: `url_invalid`, `blocked_domain`, `schema_invalid`, `browser_blocked` (anti-bot wall),
`upstream_error` (target returned an error page), `quota_exceeded`, `rate_limited`,
`browser_unavailable`/`timeout`/`model_error` (transient, retryable).

The SDK automatically retries retryable errors (`maxRetries`, default 2), honoring any
`retry_after_seconds` the API returns.

## Options

```ts
new Extracto({
  apiKey: '...',            // required
  baseUrl: '...',           // default https://app.getextracto.dev
  timeoutMs: 60_000,        // per-request timeout
  maxRetries: 2,            // retries on transient failures
  fetch: customFetch,       // bring your own fetch (proxies, tests, Workers)
});
```

Works anywhere there is a `fetch`: Node 18+, Deno, Bun, browsers, and Cloudflare Workers.

## Few-shot examples

Pass up to 3 correctly shaped `examples` to anchor the output format (decimal style,
units, date format). Each `output` must match your schema.

```ts
const data = await client.extract({
  url: 'https://example.com/product/42',
  schema: { title: z.string(), price: z.number() },
  examples: [
    { url: 'https://example.com/product/1', output: { title: 'Sample', price: 12.5 } },
  ],
});
```

## Async jobs

For heavy or anti-bot pages, submit a job instead of blocking. You get an id back
immediately; poll it or receive a signed webhook when it finishes.

```ts
const { id } = await client.createJob({
  url: 'https://example.com/slow-page',
  schema: { title: z.string() },
  webhookUrl: 'https://your-app.com/extracto/callback', // optional
});

const job = await client.getJob(id);
if (job.status === 'success') console.log(job.result);

await client.listJobs();    // recent jobs, newest first
await client.cancelJob(id); // cancel while still pending
```

### Verifying webhook deliveries

Each delivery carries an `X-Extracto-Signature` header. Verify it with your endpoint
secret before trusting the body:

```ts
import { verifyWebhookSignature } from 'extracto';

const ok = await verifyWebhookSignature(
  process.env.EXTRACTO_WEBHOOK_SECRET!,
  rawBody, // the exact request body bytes
  req.headers['x-extracto-signature'],
);
if (!ok) return res.status(400).end();
```

## License

MIT
