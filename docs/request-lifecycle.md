# Request lifecycle

[Documentation](README.md)

Filament matches the route before running middleware, so every policy can
inspect the endpoint rules before the handler executes.

![Filament request lifecycle][lifecycle-diagram]

[lifecycle-diagram]: ../assets/request-lifecycle.svg

```text
1. Parse the incoming request
   ↓
2. Route Matching → req.endpointMeta populated (readonly)
   ↓
3. Start eager body loading alongside middleware
   - Enforce the byte limit before passing each chunk to ordered readers
   - Resolve req.body after EOF and all readers complete
   ↓
4. Middleware Chain (in registration order)
   - Each middleware inspects req.endpointMeta
   - Awaiting req.body pauses that middleware until the body is ready
   - Returning with an open response continues automatically
   - Closing stops later middleware, the route handler, and transformers
   ↓
5. Route Handler executes
   - Successful response writes wait for body validation
   - Filament supplies an implicit end if the handler leaves it open
   ↓
6. [If Buffered] Response Transformers (sequential, awaited)
   - Streaming responses always skip transformers
   ↓
7. Filament commits the route response

Failures during parsing, routing, body buffering, middleware, route handling,
transformation, or commit enter the error flow. Custom error handlers run while
the response remains replaceable; failures after headers escape are logged.
Whether processing succeeds, closes early, or enters error handling, finalizers
run after Filament attempts to commit the response.
```

If middleware calls `send()`, `json()`, or `end()`, its response is terminal:
later middleware, the route handler, and transformers are skipped. A route
handler's closed response still proceeds through buffered transformers and
commit. Finalizers remain the always-run observation and cleanup stage.

## Body readers

Filament consumes the incoming stream and passes each chunk to readers in
registration order, awaiting each reader's `Promise<void>`
before continuing. Filament combines accepted chunks and resolves the shared
`req.body: Promise<Buffer>` after the upload and all readers complete. Body
loading starts eagerly alongside middleware; awaiting `req.body` pauses the
calling middleware or handler until the body is ready.

A reader rejection stops subsequent reader calls, rejects `req.body`, and
prevents later middleware and the route handler from starting. Filament owns
error handling and upload cancellation, including when nobody awaits the body.
A reader may close an error response itself, or throw an `HttpError` for error
handlers to render. `HttpError` accepts optional response headers as its third
constructor argument; its mutable `headers` property uses the headers API. The
default error handler applies those headers. Custom error handlers own their
response headers.

Successful response operations (`statusCode < 400`) wait for body completion
before sending headers or data. Error responses can terminate an unfinished
upload immediately. Await response operations so their failures enter the
request's error flow.

```typescript
app.onRequestBody(async (chunk, req, _res) => {
  req.signal.throwIfAborted();
  if (containsForbiddenBytes(chunk)) {
    throw new HttpError(400, 'Invalid body', { 'X-Rejection': 'body-reader' });
  }
});

app.use(async req => {
  const body = await req.body;
  // Validate and parse the complete body after earlier access controls.
});
```

The example's chunk check is suitable only for forbidden individual bytes.
Patterns spanning chunks require request-local state, for example in
`req.context`. An empty body resolves to an empty buffer without reader calls.
All matched HTTP methods use this model, including GET and DELETE.

`application.maxRequestSize` bounds actual accumulated bytes and rejects an
excessive `Content-Length` before reading. Rejections return 413 without waiting
for EOF. `application.requestBodyTimeout` bounds the whole upload and reader
execution; it defaults to 30,000 milliseconds and returns 408 on expiry. These
settings can be overridden by endpoint metadata. Unfinished uploads close their
connection after the error response is flushed, rather than being drained for
connection reuse.

`req.signal` aborts on body failure, early termination, or client disconnect.
Use it with cancellable operations, and check `req.signal.throwIfAborted()`
before side effects after an await. Filament skips unstarted work and enters
error handling promptly; JavaScript already executing must cooperate. A reader
that sends its own error response must reject afterwards. Filament preserves
that closed response and still runs finalisers.

Security considerations:

- Readers can run before authentication and authorisation complete, so treat
  chunks as unauthenticated input and avoid privileged side effects
- Enforce the cumulative byte limit before invoking readers or retaining a
  chunk, regardless of chunk boundaries or the declared `Content-Length`
- Reject excessive uploads immediately rather than waiting for EOF, and bound
  upload duration and concurrent work as well as body size
- Chunk boundaries carry no application meaning; validation must handle values
  split across chunks; validate incomplete input after awaiting the complete
  body in middleware or the handler
- Readers must not mutate shared chunks or await `req.body`, which depends on
  those readers completing, or send successful responses with the same
  dependency

## Middleware

Middleware runs sequentially in registration order. Returning with an open
response advances the chain; closing the response stops later middleware, the
route handler, and transformers.

Security considerations:

- Register authentication, authorisation, accounting (AAA), and rate limiting
  before middleware that parses bodies or performs expensive or privileged work
- Body loading overlaps middleware, so a reader failure can occur while
  middleware is awaiting another operation
- Filament can skip middleware that has not started, but cannot forcibly stop
  an executing function or undo its side effects; long-running middleware must
  cooperate with cancellation and bound external operations
- Closing a response is terminal; controls registered later will not run, so
  place required access checks before middleware that can return protected data

## Route handlers

The matched route handler runs after middleware completes with an open response.
Filament supplies an implicit end when needed. Buffered route responses then
pass through transformers before commit.

Security considerations:

- Route matching and endpoint metadata do not enforce access rules by
  themselves; middleware or the handler must enforce them
- A buffered body is still untrusted input; validate its structure and values
  before using it in queries, commands, or privileged operations
- Await `req.body` before work that depends on successful body validation;
  a later rejection cannot undo completed effects
- Streaming commits headers and may expose data immediately, so complete
  required access checks and validation before starting a stream

## Response transformers

Transformers run sequentially for buffered route responses before commit.
Streaming responses and responses closed by middleware skip transformers.

Security considerations:

- Do not rely on transformers for authentication, authorisation, mandatory
  redaction, or security headers needed on every response, because some response
  paths skip them, including the error flow
- Preserve security headers and avoid adding sensitive data when replacing a
  response body or changing its status
- Bound transformation work and memory use, particularly when processing data
  whose size or structure depends on request input

## Error Handling

Failures during request parsing, route matching, body buffering, middleware,
route handling, response transformation, or commit enter the error flow:

```typescript
app.onError(async (err, req, res) => {
  console.error('Error:', err);
  await res.status(500).json({ error: err.message });
});
```

Routing failures use the same flow. Filament raises exported `HttpError`
instances for framework-detected failures such as malformed encoded parameters
(400), unmatched routes (404), and oversized request bodies (413). If a custom
error handler leaves the response open, Filament automatically tries the next
handler and eventually its default JSON response. Closing the response marks the
error as handled. If headers have already been sent by a streaming response,
Filament preserves the escaped response and logs the late error instead. Errors
thrown by finalizers are logged and do not prevent later finalizers from
running.
The default handler preserves messages for statuses below 500 and returns
`Internal Server Error` for server failures.

## Extension points

- `app.onRequestBody()` listens to each body chunk in registration order
- `app.use()` runs application-wide policies before the route handler
- `app.onTransform()` modifies [buffered responses](responses.md)
- `app.onError()` handles failures while a response is replaceable
- `app.onFinalize()` consumes [observations](observability.md) and cleans up

Handlers of each kind run in registration order and are awaited. Finalizers
run after the commit attempt; a failing finalizer does not stop later ones.
