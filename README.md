# Filament

A TypeScript API framework where each endpoint declares which application-wide
middleware behaviors apply. It serves a similar purpose to Express, with typed
endpoint rules that keep route policy visible beside the route handler.

Route registration rejects ambiguous parameter patterns and prototype-related
parameter names with a fault log and exit code 1. See [routing](docs/routing.md)
for the supported pattern rules.

## Why Filament?

Choose Filament when your API has shared policies, such as authentication,
access control or rate limiting, that vary by endpoint. Typed route rules make
those differences easy to see, while application-wide middleware keeps policy
implementation in one place.

### Best Features

- **Clear Endpoint Behaviour**
  - Each endpoint declares which application-wide behaviours apply. See at a
    glance whether it requires authentication, records analytics, or enforces
    RBAC.
  - Endpoint rules are immutable, preventing middleware from accidentally
    changing route policy at runtime
  - A shared TypeScript schema keeps endpoint declarations and middleware
    checks aligned
- **Lightweight**
  - Zero production dependencies reduce supply-chain risk and simplify
    security audits
  - A small, simple, and focused codebase designed for APIs and microservices
- **Flexible**
  - Purposefully unopinionated
  - Middleware, response transformers, error handlers, and finalizers provide
    extension points throughout the request lifecycle
- **Observable**
  - Built-in, exporter-neutral telemetry collection
  - Measure time spent in middleware, route handlers and response transformers
  - Per-endpoint configurability
  - Timing and data collection are optional

## Getting started

Install Filament in your application:

```bash
npm install filamentjs
```

For a first application, follow the [getting started
guide](docs/getting-started.md).
To try the examples, run these commands from a checkout of this repository:

```bash
npm install
npx tsx examples/01-blog-api.ts --port 3001
```

After building, `npm start` runs the blog example; `npm run dev` builds and
runs it. Both accept example arguments after `--`, such as `--port 3001`.

Then open <http://127.0.0.1:3001/posts>. The [examples
guide](examples/README.md)
provides commands and requests for each example:

- [Blog API](examples/01-blog-api.ts): routing, authentication and role checks
- [Performance controls](examples/03-performance-controls.ts): caching and
  limits
- [Observability](examples/04-observability.ts): request facts and policy
  timings
- [Content negotiation](examples/05-content-negotiation.ts): response
  transformers
- [OAuth flows](examples/README.md#6-oauth-authorization-code): authorisation
  code,
  PKCE, device authorisation and client credentials
- [Streaming](examples/10-streaming-ozymandias.ts) and
  [disconnect handling](examples/11-disconnect-aware-stream.ts)

## Request lifecycle

Filament parses the request, matches a route and loads the body alongside
middleware. Ordered body readers inspect chunks; `await req.body` returns the
completed buffer, or undefined in streaming upload mode. Middleware reads
immutable `req.endpointMeta` rules;
mutable `req.context` carries data for the current request.

The normal path is middleware → route handler → buffered response transformers
→ commit → finalizers. These hooks let you affect each stage:

- `app.onRequestBody()`: inspect incoming chunks with ordered async readers
- `app.onRequestBodyEnd()`: finalise and validate input before the body resolves
- `app.use()`: run policies in registration order before the route handler
- `app.onTransform()`: change a buffered route response before it is sent
- `app.onError()`: handle failures while the response can still be replaced
- `app.onFinalize()`: observe the result and clean up after the commit attempt

Middleware returns response instructions. Results without `statusCode` continue;
a supplied status skips later middleware, the handler and transformers, and
cancels the upload. First access to `req.body` yields priority to reader errors;
see the [middleware contract](docs/middleware.md).
Streaming responses also skip transformers. Finalizers run on success, failure
and disconnect; optional observations include request data and policy timings.

Read the [lifecycle guide](docs/request-lifecycle.md) for the detailed flow, or
browse the [documentation](docs/README.md) by topic.

## Licence

ISC
