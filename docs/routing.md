# Routing and endpoint rules

[Documentation](README.md)

Endpoint rules describe route policy; request context holds mutable data
for one request. Middleware reads these values to decide what to do.

## Endpoint rules (`req.endpointMeta`)

Every endpoint receives a deeply frozen object describing its requirements and
behaviour. Application-wide middleware reads `req.endpointMeta` to decide
whether
and how its behaviour applies to the matched endpoint.

```typescript
interface AppMeta extends FrameworkMeta {
  requiresAuth: boolean;
  rateLimit: number;
  logLevel: 'debug' | 'info' | 'error';
  tags: string[];
}
```

## Defaults and overrides

You provide a complete set of defaults when creating the application. Individual
endpoints override only the properties that differ. Nested plain objects merge;
arrays and other values replace their defaults.

## Middleware and context

All middleware runs in registration order. Each middleware is expected to
inspect
`req.endpointMeta` and bows out when its policy does not apply. Returning with
no status in its result advances automatically; a supplied `statusCode` makes
that middleware terminal. See the [middleware contract](middleware.md).

Request context is a mutable, request-local overlay on immutable endpoint rules.
Policies that need the effective value of an overlapping setting can
use `contextGet(req, 'path.to.setting')`; it checks the complete path in
`req.context` first and falls back to `req.endpointMeta` when the path is
absent.
An explicitly present context value, including `undefined`, takes precedence.

## Route Matching and Path Parameters

Route paths support named parameters:

```typescript
app.get('/users/:id', {}, async (req, res) => {
  const userId = req.params.id;  // string
  await res.json({ userId });
});

app.get('/posts/:postId/comments/:commentId', {}, async (req, res) => {
  const { postId, commentId } = req.params;
  await res.json({ postId, commentId });
});
```

Static path text is matched literally, and parameter values are percent-decoded.
Paths must begin with `/` and match the entire request path. Ordinary parameters
capture one non-empty segment. Each segment may contain at most one parameter,
including when literal text separates parameters: `/:first-:second` is invalid.
Literal prefixes and suffixes around a single parameter remain supported.
Parameter names matching own properties of `Object.prototype` (including
`constructor`, `__proto__`, `toString` and `hasOwnProperty`), and `prototype`,
are reserved. Names are case-sensitive.

Registering an invalid route path logs a fault and immediately exits with code
1, including registration through a route context. This is a configuration
failure; catching an exception cannot allow startup to continue. The standalone
`pathToRegex()` utility instead throws `TypeError` for invalid patterns.

A catch-all parameter such as `:filename*` must
occupy the entire final segment and captures a non-empty remainder, including
slashes, as a single string:

```typescript
app.get('/media/:permalink/:filename*', {}, async (req, res) => {
  // /media/gateway-extensions/example-2/extension.zip
  // req.params.filename === 'example-2/extension.zip'
  await res.json(req.params);
});
```

A catch-all does not match a missing or empty remainder. Other asterisks remain
literal. Filament does not interpret optional segments or regular-expression
syntax in route strings.

Request targets are validated before routing. Origin-form paths and absolute
HTTP(S) targets are accepted without normalising their path. Targets beginning
with `//`, containing raw backslashes, fragments or whitespace, or requiring
path normalisation (including encoded dot segments) enter the 400 error flow.
Ordinary percent-encoded parameter values are still decoded after matching.

Method mismatches return 405 with `Allow` by default when another method matches
the path. Unknown paths return 404. See the [application-wide setting and error
contract](application.md#http-methods) to disable automatic 405 responses.

## Endpoint Rule Merging

- Endpoint rules are deeply cloned and merged with defaults
- Arrays **always replace** (not concatenate)
- Default and endpoint rules are deeply frozen at runtime

```typescript
const defaultMeta = {
  application: { maxRequestSize: '2MiB' },
  requiresAuth: false,
  tags: ['default'],
};
const app = createApp(defaultMeta, {});

app.get('/endpoint', 
  { requiresAuth: true, tags: ['custom'] }, // replaces the default tags
  handler
);
// req.endpointMeta:
// {
//   application: { maxRequestSize: 2097152 },
//   requiresAuth: true,
//   tags: ['custom'],
// }
```

## API details

See the [application API](application.md) for route registration, shared
route contexts and `contextGet()`.
