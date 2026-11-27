# Release notes

[Documentation](README.md)

Changes affecting applications using Filament.

## Unreleased

Request body processing now runs alongside middleware. This is a breaking
change: replace `req.body` buffer access with `await req.body`, including in
middleware and handlers that parse JSON or form data. The promise exists for
all matched methods and resolves to an empty buffer for an empty body.

- `app.onRequestBody()` registers ordered asynchronous chunk listeners
- Reader failures reject the body and stop subsequent request work
- `req.signal` supports cooperative cancellation of running operations
- Size violations reject immediately, and unfinished uploads close safely
- `application.requestBodyTimeout` defaults to a 30-second upload/reader deadline
- `HttpError` supports response headers through its third constructor argument
- Successful response writes wait for body validation before sending

Register access controls and rate limiting before body parsing, and treat
reader input as potentially unauthenticated. See the
[request lifecycle](request-lifecycle.md) for security considerations.

## Version 0.6.1

Added catch-all path parameters, e.g. `/:param1/:param2*`, that capture the
remainder of the URL path.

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
