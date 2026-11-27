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
`HEAD`. When multiple registrations match a request, the first one wins.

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
app.use(middleware: AsyncRequestHandler<T, C>): void
```

Middleware is application-wide by design. Use `req.endpointMeta` inside the
middleware to decide whether its behaviour applies to the matched endpoint.

## Request Context Lookup

```typescript
import { contextGet } from 'filamentjs';

const enabled = contextGet(req, 'analytics.enabled');
```

`contextGet()` resolves a complete dotted path against mutable `req.context`
first, then immutable `req.endpointMeta`. It returns `unknown`; an explicitly
present context value—including `undefined`, `null`, or `false`—takes
precedence.

## Request Body Readers

```typescript
app.onRequestBody(reader: RequestBodyReader<T, C>): void

type RequestBodyReader<T, C> = (
  chunk: Buffer,
  req: Request<T, C>,
  res: Response,
) => Promise<void>;
```

Filament eagerly reads and buffers the body while middleware runs. For each
chunk, readers run sequentially in registration order before buffering. Readers
do not consume the stream, must not mutate chunks, and must not await
`req.body` or send successful responses. No reader is called for an empty body.
The shared, read-only `req.body` promise resolves to the complete buffer after
all readers finish, or rejects with the reader's error. A rejection stops later
reader calls and prevents subsequent middleware and route execution.

A reader may close its own error response before rejecting. Otherwise, throw
`new HttpError(status, message, headers)` to let error handlers respond. The
optional headers argument accepts a record or a name/value tuple; the error's
`headers` property is a mutable `Headers` instance. The default handler copies
these headers to its response. Custom error handlers must apply any headers
they need themselves.

`req.signal` aborts on body failure, early termination, or disconnect. Pass it
to cancellable operations; executing application code must cooperate with
cancellation. Successful response writes wait for body validation, while error
responses can terminate an upload immediately. See the
[reader and middleware security guidance](request-lifecycle.md#body-readers).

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

## Request Object

```typescript
interface Request<T extends FrameworkMeta, C extends ContextMeta> {
  method: HttpMethod;
  path: string;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Headers;
  readonly body: Promise<Buffer>;
  readonly signal: AbortSignal;
  endpointMeta: Readonly<T>;
  context: C;
}
```

## Request Size Limit

`application.maxRequestSize` limits request bodies for all matched methods. It
accepts a byte count or a case-insensitive byte-size string. Familiar
forms use binary multiples, so `2Mi`, `2MiB`, `2Mb`, and `2 MB` all normalise to
2097152 bytes. An oversized body enters the error flow as an exported
`HttpError` with status 413, without waiting for the upload to finish.

`application.requestBodyTimeout` is the total deadline for uploading and running
readers, in milliseconds. It defaults to 30,000, must be finite and positive,
and must not exceed 2,147,483,647. Expiry enters the error flow with status 408.
Both settings can be overridden per endpoint.

## Related guides

- [Routing and endpoint rules](routing.md)
- [Request lifecycle](request-lifecycle.md)
- [Responses and headers](responses.md)
