# Release notes

[Documentation](README.md)

Changes affecting applications using Filament.

## Version 0.7.0

This release introduces breaking changes from the 0.6.x API (`c10d770`).
Catch-all path parameters, e.g. `/:param1/:param2*`, were introduced in 0.6.1
and remain available.

`app.onRequestBodyEnd(async (req) => { ... })` finalises body-reader work
at EOF, including empty uploads. Ordered end handlers complete before
`req.body` resolves and may reject incomplete input through the body-reader
error flow. The upload deadline includes end handlers; they must not await
`req.body`.

**Return middleware responses.** `app.use()` callbacks now receive only `req`.
Return `{ statusCode: 401, json: { error: 'Unauthorised' } }` instead of calling
`res.status(401).json(...)`. Header-only results continue processing; an
explicit status terminates and cancels the upload. Readers and EOF handlers also lose
`res`; throw `HttpError`, using either the existing constructor or the new
response-description overload. See the [complete contract](middleware.md).

**Body access establishes priority.** Readers overlap middleware, but failures
do not interrupt authentication or rate limiting before first `req.body` access.
That access permanently gives body validation priority, even if the promise is
only saved. Avoid spreading requests before access controls complete, because
spreading accesses the body getter. Pre-boundary operations need their own
deadlines; the upload timeout stops readers without interrupting those policies.

### Migrating from 0.6.x

**Await request bodies.** `req.body` is now a read-only
`Promise<Buffer | undefined>` for all matched methods. Buffered mode is the
default and resolves to an empty buffer for an empty upload; streaming mode
resolves to `undefined` after readers and EOF handlers complete. Update
middleware, handlers, helpers, and test fixtures that use the old optional
buffer:

```typescript
// Before
const data = JSON.parse(req.body?.toString() || '{}');

// After (inside an async middleware or handler)
const body = await req.body;
if (body === undefined) throw new Error('Buffered upload required');
const data = JSON.parse(body.toString() || '{}');
```

Update synchronous helper signatures and their callers together, for example
`fingerprint(req): string` becomes `fingerprint(req): Promise<string>` and
callers use `await fingerprint(req)`. Remove checks such as `if (req.body)`:
they now test the promise, not whether bytes were received. Await the body and
check `body?.byteLength` instead. Keep policies that parse, fingerprint, or
forward retained bytes in buffered mode; fail explicitly if the resolved body
is `undefined` rather than treating a streamed upload as an empty one. Test
fixtures must supply `Promise.resolve` with a buffer rather than assigning a
buffer directly to `req.body`.

**Preserve body errors in policy error handling.** Body rejection belongs to
Filament's error flow. Await the body outside a `try` block that maps policy
errors to responses, so upload size, timeout, and reader errors retain their
status instead of becoming an authentication failure or a 502/503. If that
separation is impractical, check cancellation before mapping the error:

```typescript
try {
  const body = await req.body;
  req.signal.throwIfAborted();
  // Parse the body and perform policy work.
} catch (error) {
  req.signal.throwIfAborted();
  // Handle policy errors only while the request remains active.
  throw error;
}
```

**Adapt buffered proxies.** Await the upload before making an upstream request
or starting its response timeout. Fetch forbids a body for GET and HEAD, even
an empty buffer; attach the resolved buffer only for other methods. Combine
request cancellation with an upstream timeout signal rather than replacing
`req.signal`:

```typescript
const body = await req.body;
req.signal.throwIfAborted();
if (body === undefined) throw new Error('Buffered upload required');
const init: RequestInit = {
  method: req.method,
  signal: AbortSignal.any([req.signal, AbortSignal.timeout(10_000)]),
};
if (req.method !== 'GET' && req.method !== 'HEAD') init.body = body;
const upstream = await fetch(target, init);
req.signal.throwIfAborted();
```

Keep the combined signal active while consuming the upstream response, and
do not retry an upstream request after `req.signal` aborts.

**Review work performed before body validation.** Uploads now run alongside
middleware and handlers. Await `req.body` before operations that depend on a
valid, complete body. Register access controls and rate limiting before body
parsing. Pass `req.signal` to cancellable operations and check it before
continuing work after an asynchronous operation: body failure can enter the
error flow while your code is still running. Successful response writes now
wait for body validation, including streaming writes. Terminal middleware
results can respond immediately and cancel the upload, including for success
statuses. Middleware and error responses bypass response transformers; move
required headers into middleware results or error handlers, and register
policies that negotiate or capture route representations accordingly.

**Allow enough upload time.** `application.requestBodyTimeout` now defaults to
30,000 milliseconds for the entire upload and body-reader work. Set a larger
positive millisecond value in application or route metadata if needed. Size
violations now reject immediately with 413, and the deadline rejects with 408;
unfinished uploads close the connection after the error response. Update tests
or clients that assume the server drains rejected uploads or reuses that
connection.

**Review upload overrides and execution deadlines.** Endpoint metadata and
`req.context.application` accept `requestBodyMode`, `maxRequestSize`,
`requestBodyTimeout`, and `requestExecutionTimeout`. Streaming mode discards
retained bytes while preserving readers, limits, and deadlines. Switching back
to buffered mode is a programming fault that enters the error flow. See the
[upload modes](request-lifecycle.md#upload-modes).

The new execution deadline defaults to 30,000 milliseconds, starts when upload
and reader work settles, and stops when response headers are sent. It includes
middleware, handlers, buffered transformers, and error handlers; expiry aborts
`req.signal` and sends 503 if possible. It does not bound streams after headers
or finalisers. Set a larger positive duration for long-running operations;
request-local timeout changes use the original phase start.

**Handle method mismatches and HEAD.** A supported method without a matching
route now returns 405 with `Allow` when another method matches the path, instead
of 404. Set `application.automaticMethodNotAllowed: false` in application
defaults to retain 404. Custom error handlers must preserve `Allow`. HEAD falls
back to GET when no explicit HEAD route matches. The method remains `HEAD`
and response content is suppressed; OPTIONS still needs an explicit route.

**Review stricter routing inputs.** Request targets requiring path
normalisation, including dot segments and backslashes, now return 400 instead
of being silently rewritten. Route registration rejects prototype-related
parameter names and multiple parameters in one segment. A catch-all must fill
the final segment and captures a non-empty remainder.

**Bound shutdown work.** `app.close()` now drains responses and finalisers only
until `application.gracefulShutdownTimeout`, then aborts active requests and
destroys remaining connections. The default allowance is the application's
upload plus execution timeout (60,000 milliseconds); route and request
settings do not extend it. New requests during shutdown receive 503. Repeated
`listen()` calls before closing are now fatal programming faults; await
`close()` before restarting. See
[server control](application.md#server-control).

**Set observability options explicitly where needed.** With collection enabled,
policy traces now default to off and filtered request/response headers default
to on. To retain the previous field selection, set:

```typescript
observability: {
  enabled: true,
  success: {
    trace: true,
    requestHeaders: false,
    responseHeaders: false,
  },
},
```

Query strings and collected headers now use permission filters. If telemetry
needs an omitted value, explicitly allow its name under
`observability.request.search`, `request.headers`, or `response.headers` using
`permissions: { name: 'allow' }`. Cookies need separate `cookies` permissions;
allowing the enclosing header is insufficient. Review sensitive values before
allowing them. Streaming response bodies are no longer captured, even with
`responseBody: true`; instrument the producer if that telemetry is required.

**Configure trusted proxies.** Observed client origins now use the socket peer
unless `observability.trustedProxies` lists the proxy IP addresses or CIDR
ranges. Configure only your trusted forwarding hops to restore client IP
attribution behind a proxy. Observations also expose `peerAddress` and
`originSource`; see [observability](observability.md) for filtering and trust
configuration.

**Use actual HTTP header names.** Header normalisation now changes casing only.
Replace aliases such as `contentType` or `content_type` with `Content-Type` in
header API calls. Separators and whitespace are preserved, so those aliases no
longer resolve to the same header. Update snapshots that rely on normalised
header spelling.

### Other additions

- `app.onRequestBody()` registers ordered asynchronous chunk listeners
- `HttpError` accepts response headers as its third constructor argument

Body readers may run before authentication completes. Do not mutate chunks,
await `req.body`, or write responses from a reader. See the
[request lifecycle](request-lifecycle.md) for reader and cancellation details.

## Version 0.6.0

Added mutable, request-local context, `contextGet()`, and optional observability
collection with request IDs and policy traces.

## Version 0.5.0

Added support for chunked responses. This came with significant rearchitecture,
including explicit streaming and buffered response modes. Because Filament is
still pre-1.0, this breaking change incremented the minor version.

## Version 0.4.0

The headers API changed, and names are now normalised to conventional HTTP
casing such as `If-Modified-Since` and `Content-Type`.

- `req.headers['content-type']` is now `req.headers.get('Content-Type')`
- `res.headers['content-type']` is now `res.headers.get('Content-Type')`

Headers are also now stored as tuples so they always appear in insertion order.
