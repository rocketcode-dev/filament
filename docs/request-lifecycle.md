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
   - Run ordered end handlers at EOF, then resolve req.body
   ↓
4. Middleware Chain (in registration order)
   - Each middleware inspects req.endpointMeta
   - Awaiting req.body pauses that middleware until the body is ready
   - Results without a status continue automatically
   - A status terminates processing and cancels the upload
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

Middleware returns response instructions rather than writing to `res`.
A result with `statusCode` skips later middleware, the route, and transformers.
See the self-contained [middleware contract](middleware.md) for response shapes,
priority, warnings, and cancellation. Finalisers always run.

## Body readers

Filament consumes the incoming stream and passes each chunk to readers in
registration order, awaiting each reader's `Promise<void>`
before continuing. Filament combines accepted chunks and resolves the shared
`req.body: Promise<Buffer | undefined>` after the upload, readers, and end
handlers complete. Body loading starts eagerly alongside middleware; awaiting
`req.body` pauses the
calling middleware or handler until the body is ready.

Register `app.onRequestBodyEnd(async (req) => { ... })` to finalise
incremental
work after EOF and all chunk readers. End handlers run once in registration
order, including for empty bodies, before `req.body` resolves. Throwing rejects
`req.body`, stops later end handlers, and enters the same error flow as a body
reader. End handlers are skipped if the upload or a reader fails.

End handlers share the upload deadline, `req.signal`, and request context.
Readers and end handlers receive no `res`; throw `HttpError` to propose an error
response. They must not await `req.body`, which depends on their completion.
Authentication may still be in progress.

### Upload modes

Filament owns consumption in both modes. Ordered body readers receive every
accepted chunk with backpressure, and end handlers run after EOF. The shared
`req.body` promise resolves only after all this work completes: a Buffer in
buffered mode, or undefined in streaming mode. Failures reject the promise in
both modes. Byte limits, upload deadlines and cancellation apply to both.

Buffering is the default. Set `application.requestBodyMode: 'streaming'` in
endpoint metadata to begin without retention. The request-local override is
`req.context.application.requestBodyMode`; it can also be supplied through the
default context. An absent override uses the endpoint mode.

```typescript
app.use(req => {
  if (req.path === '/upload') {
    req.context.application ??= {};
    req.context.application.requestBodyMode = 'streaming';
  }
});
```

Changing from buffered to streaming immediately discards retained chunks and
prevents further retention. Earlier chunks have already passed through readers;
they are not replayed. Streaming request bodies are excluded from body
telemetry.
Successful response writes still wait for upload validation.

Changing from streaming to buffered logs an error and enters the error flow,
whose default response is HTTP 500. Replacing or removing context settings that
would restore buffering has the same effect. Switching to streaming after a
successful upload is harmless: future `req.body` reads resolve with undefined
and collected body telemetry is removed. A promise saved before that switch
keeps its resolved Buffer; it cannot be changed retroactively. Reassigning the
same effective mode is harmless.
Changing to streaming after an upload failure does not replace that failure.

Readers start alongside middleware after its initial synchronous invocation,
so a later override can discard data buffered while middleware awaited other
work. Use endpoint metadata to avoid that
initial retention. The body type is `Buffer | undefined` in every mode;
consumers that need a Buffer must check the resolved value.

```typescript
app.onRequestBodyEnd(async req => {
  // Finish a request-local incremental parser; throw for incomplete input.
  req.context.parser.finish();
});
```

Reader failures stop the upload and reject `req.body`. Pre-boundary middleware
retains priority; after first body access, body failures interrupt middleware.
See the [priority contract](middleware.md#priority-and-cancellation).

```typescript
app.onRequestBody(async (chunk, req) => {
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

`req.signal` aborts on prioritised body failure, early termination, or client
disconnect. Use it with cancellable operations and check it before side effects
following an await. Executing JavaScript must cooperate with cancellation.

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
  those readers completing

## Middleware

Middleware runs sequentially in registration order. Results without a status
continue; results with a status terminate and cancel the upload. See the
[middleware contract](middleware.md).

Security considerations:

- Register authentication, authorisation, accounting (AAA), and rate limiting
  before middleware that parses bodies or performs expensive or privileged work
- Body loading overlaps middleware, so a reader failure can occur while
  middleware is awaiting another operation
- Filament can skip middleware that has not started, but cannot forcibly stop
  an executing function or undo its side effects. Long-running middleware must
  cooperate with cancellation and bound external operations.
- Returning a status is terminal. Controls registered later will not run, so
  place required access checks before middleware that can return protected data.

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
Filament logs the late error and destroys the incomplete response so clients
can detect failed delivery. A completed response cannot be retracted. Errors
thrown by finalisers are logged and do not prevent later finalisers from
running.
The default handler preserves messages for statuses below 500 and returns
`Internal Server Error` for server failures.

Execution deadline expiry sends 503 directly so stalled custom policies cannot
prevent a response. See [request controls](application.md#request-controls) for
the clock boundaries, request-local overrides and bounded server shutdown.

## Extension points

- `app.onRequestBody()` listens to each body chunk in registration order
- `app.onRequestBodyEnd()` finalises body processing before body resolution
- `app.use()` runs application-wide policies before the route handler
- `app.onTransform()` modifies [buffered responses](responses.md)
- `app.onError()` handles failures while a response is replaceable
- `app.onFinalize()` consumes [observations](observability.md) and cleans up

Handlers of each kind run in registration order and are awaited. Finalizers
run after the commit attempt; a failing finalizer does not stop later ones.
