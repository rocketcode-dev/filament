# Middleware response contract

`app.use()` accepts `(req) => void | ResponseDescription`, synchronously or
asynchronously. Middleware and body readers receive no response object.
Routes, error handlers, transformers, and finalisers retain their response API.

```typescript
type ResponseDescription = {
  headers?: {
    remove?: string[];
    set?: Record<string, string | string[]>;
    add?: Record<string, string | string[]>;
  };
  statusCode?: number;
} & (
  { body?: Buffer | string; json?: never } |
  { body?: never; json?: unknown }
);
```

Only the request coordinator applies accepted results. Header operations run
in remove → set → add order. `body` replaces buffered content; `json` serialises
its value and sets `Content-Type: application/json`. They are mutually
exclusive.
Returning nothing continues. A result without `statusCode` applies its changes
and continues; providing `body` or `json` in that case logs a warning.

An explicitly supplied `statusCode`, including 200 or 204, terminates middleware
processing, cancels the upload, and skips later middleware, the route, and
transformers. It does not enter the error chain. Returning a status of 400 or
higher logs a warning but still sends the chosen response. Finalisers run.

## Priority and cancellation

Body reading starts eagerly and overlaps sequential middleware. Before the
first middleware access to `req.body`, middleware takes precedence over reader,
size-limit, and upload-timeout failures. Those failures stop the upload and
reject the body promise, but do not abort `req.signal` yet. Later middleware
can still authenticate or rate limit and return a terminal response, or throw
an error that enters the error chain instead of the retained reader error.

**Accessing** `req.body` permanently yields priority to body validation for the
request. This includes saving `const pending = req.body`, destructuring, or
spreading the request, even without awaiting the promise. A retained body error
then aborts `req.signal`; any subsequent body failure does so immediately.
Filament interrupts the running middleware and discards its eventual result,
even if that middleware catches the body rejection and returns a response.
Late body access by a middleware invocation that has finished cannot establish
the boundary for another invocation.

If middleware finishes without a terminal result, body failures take priority
at entry to the route. Successful route writes wait for body validation.
Early terminal middleware results cancel the upload even for success statuses.
Client disconnects cancel application work regardless of the priority boundary.

JavaScript callbacks cannot be forcibly stopped. Pass `req.signal` to
cancellable operations and check it before side effects after awaits. Bound
pre-boundary middleware operations independently: upload failure does not
interrupt them. Readers and EOF handlers must never await `req.body`, because
it depends on their completion; they must treat chunks as unauthenticated data.

## Thrown responses

Both constructor forms remain available:

```typescript
new HttpError(statusCode, message, headers);
new HttpError({ statusCode: 401, json: { error: 'Unauthorised' } });
```

Throwing enters the ordered error-handler chain. Custom handlers may replace
the response; the default handler applies the description if none handles the
error. A description without a status defaults to 500. Throwing a status below
400 logs a warning, as does content without an explicit status. The original
constructor retains its mutable `headers` property and default JSON error body;
messages for server errors are replaced with `Internal Server Error`.
Explicit description content is sent as supplied, including for server errors.
