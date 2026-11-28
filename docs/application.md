# Application API

[Documentation](README.md)

Create an application with typed defaults, then register routes and hooks.

## `createApp<T, C>(defaultMeta, defaultContext)`

```typescript
function createApp<
  T extends FrameworkMeta,
  C extends ContextMeta = ContextMeta,
>(defaultMeta: T, defaultContext: C): Application<T, C>
```

Creates an application with typed endpoint rules and mutable request context.

**Parameters:**

- `defaultMeta`: Complete implementation of your endpoint-rule interface
- `defaultContext`: Baseline context object, cloned for every request

**Returns:** Application instance

## HTTP Methods

```typescript
type RoutePart<T, C> = string | Partial<T> | AsyncRequestHandler<T, C>;

app.route(method: HttpMethod, ...parts: RoutePart<T, C>[]): void
app.get(...parts: RoutePart<T, C>[]): void
app.post(...parts: RoutePart<T, C>[]): void
app.put(...parts: RoutePart<T, C>[]): void
app.patch(...parts: RoutePart<T, C>[]): void
app.delete(...parts: RoutePart<T, C>[]): void
```

A registration accepts exactly one handler, one or more paths, and zero or more
endpoint overrides. Override objects merge in argument order. The convenience
methods cover the five methods shown above; `route()` also accepts `OPTIONS` and
`HEAD`. When multiple registrations match a request, the first one wins within
the selected method. HEAD uses an explicit matching HEAD route first, then
falls back to a matching GET route. The request method remains HEAD and no
response content is sent. OPTIONS requires explicit registration.

`application.automaticMethodNotAllowed` defaults to true. If a supported method
has no route but the path matches routes for other methods, Filament raises
`HttpError(405, 'Method Not Allowed')`. The default error response includes
`Allow` with every matching method, plus HEAD wherever GET is available.
Duplicates are removed and methods are sorted alphabetically. Unknown paths
remain 404. As with other routing failures, middleware and upload readers are
skipped; error handlers and finalisers still run. Custom handlers that replace
the 405 response must preserve its required `Allow` header.

Set this flag to false in the application defaults to return 404 for method
mismatches. This is an application-wide setting; endpoint overrides do not
change it. HEAD fallback still operates and OPTIONS is never generated
automatically.

```typescript
const app = createApp({
  application: {
    maxRequestSize: '2MiB',
    automaticMethodNotAllowed: false,
  },
}, {});
```

## Route Contexts

```typescript
import { createRouteContext } from 'filamentjs';

const versions = createRouteContext(
  app,
  '/v1',
  '/v2',
  { requiresAuth: true },
);

versions.get('/users/:id', handler);
versions.route(['GET', 'HEAD'], '/health', healthHandler);
```

`createRouteContext()` groups routes under one or more base paths and shared
endpoint overrides. Every base path is combined with every local path. Shared
overrides apply first, so an individual route can override them. A route context
supports the same five convenience methods as the application, and its
`route()` method accepts one method or an array of methods.

## Middleware Registration

```typescript
app.use(middleware: Middleware<T, C>): void
```

Middleware is application-wide by design. Use `req.endpointMeta` inside the
middleware to decide whether its behaviour applies to the matched endpoint.
Middleware returns instructions; see the [middleware contract](middleware.md).

## Request Context Lookup

```typescript
import { contextGet } from 'filamentjs';

const enabled = contextGet(req, 'analytics.enabled');
```

`contextGet()` resolves a complete dotted path against mutable `req.context`
first, then immutable `req.endpointMeta`. It returns `unknown`; an explicitly
present context value—including `undefined`, `null`, or `false`—takes
precedence.

## Request Body Readers and End Handlers

```typescript
app.onRequestBody(reader: RequestBodyReader<T, C>): void
app.onRequestBodyEnd(handler: RequestBodyEndHandler<T, C>): void

type RequestBodyReader<T, C> = (
  chunk: Buffer,
  req: Request<T, C>,
) => Promise<void>;

type RequestBodyEndHandler<T, C> = (
  req: Request<T, C>,
) => Promise<void>;
```

Filament reads eagerly alongside middleware. Ordered readers inspect chunks
before buffering; ordered EOF handlers finalise validation, even for empty
bodies. Both share the upload deadline and may run before authentication.
Neither receives `res` or may await `req.body`. Throw `HttpError` to reject
input. First middleware access to `req.body` yields priority to body failures;
see the [middleware contract](middleware.md) for cancellation and precedence.

## Post-Request Handlers

```typescript
app.onError(handler: ErrorHandler<T, C>): void
app.onTransform(handler: ResponseTransformer<T, C>): void
app.onFinalize(handler: Finalizer<T, C>): void
```

Handlers of each kind run sequentially in registration order. An error handler
that returns with an open response advances to the next handler. Finalizers run
after Filament's commit attempt, cannot participate in normal response
processing, and are isolated from one another if one throws.

## Server Control

```typescript
app.listen(port: number): Promise<number>
app.close(): Promise<void>
```

Calling `listen()` while the application is starting, listening or closing is
a programming fault: Filament logs the fault and immediately exits the process
with code 1. The duplicate call cannot be recovered through a rejected promise.
Await `close()` before starting the application again. A failed initial bind
rejects its promise and permits a later startup attempt.

`close()` stops accepting connections and rejects new requests on existing
connections with 503. It logs an informational closing message with an absolute
shutdown deadline, then waits for responses and finalisers. At the deadline it
aborts active request signals, destroys remaining connections and resolves.
Concurrent calls share the same shutdown promise. Application work must
cooperate with cancellation; JavaScript tasks cannot be forcibly stopped.

`application.gracefulShutdownTimeout` sets the shutdown allowance in
milliseconds. When omitted, it is the sum of the application's default
`requestBodyTimeout` and `requestExecutionTimeout` (60,000 by default). Endpoint
and request overrides do not change that allowance. Explicit durations must be
finite, positive and no greater than 2,147,483,647.

## Request Object

```typescript
interface Request<T extends FrameworkMeta, C extends ContextMeta> {
  method: HttpMethod;
  path: string;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Headers;
  readonly body: Promise<Buffer | undefined>;
  readonly signal: AbortSignal;
  endpointMeta: Readonly<T>;
  context: C;
}
```

## Request controls

`application.maxRequestSize` limits request bodies for all matched methods. It
accepts a byte count or a case-insensitive byte-size string. Familiar
forms use binary multiples, so `2Mi`, `2MiB`, `2Mb`, and `2 MB` all normalise to
2097152 bytes. An oversized body enters the error flow as an exported
`HttpError` with status 413, without waiting for the upload to finish.

`application.requestBodyTimeout` is the total deadline for uploading and running
readers, in milliseconds. It defaults to 30,000, must be finite and positive,
and must not exceed 2,147,483,647. Expiry enters the error flow with status 408.
Both settings can be overridden per endpoint.

`application.requestExecutionTimeout` defaults to 30,000 milliseconds. Its clock
starts when the upload and reader work settles and stops when response headers
are sent. It includes middleware, handlers, buffered transformers and error
handlers; it does not limit a stream after headers or finalisers. Expiry logs an
error, aborts `req.signal` and sends 503 if headers can still be sent. The same
duration validation applies as for `requestBodyTimeout`.

The request-local settings are `req.context.application.maxRequestSize`,
`requestBodyTimeout` and `requestExecutionTimeout`. Each overrides endpoint
metadata. Timeout changes use the original phase start, rather than restarting
the clock. Synchronous initial middleware overrides apply before upload loading;
later changes apply to ongoing work and cannot recover a rejected upload.
Reducing the size below bytes already consumed rejects the upload with 413.

```typescript
app.use(req => {
  if (req.path === '/large-upload') {
    req.context.application ??= {};
    req.context.application.maxRequestSize = '100MiB';
    req.context.application.requestBodyTimeout = 120_000;
    req.context.application.requestExecutionTimeout = 60_000;
  }
});
```

`application.requestBodyMode` selects `buffered` (default) or `streaming` in
endpoint metadata. `req.context.application.requestBodyMode` overrides it for
the current request. Streaming discards retained chunks and resolves `req.body`
with undefined after EOF and reader completion. Reverting to buffering is a
logged error; see the [complete mode
contract](request-lifecycle.md#upload-modes).

## Related guides

- [Routing and endpoint rules](routing.md)
- [Request lifecycle](request-lifecycle.md)
- [Responses and headers](responses.md)
