# Observability

[Documentation](README.md)

Filament collects request facts and policy timings. Your application chooses
how to log, store or export them.

Filament can gather request, response, and policy timing facts without choosing
a logger, metrics system, exporter, or transport. Enable collection in the
application defaults and consume the completed `ObservedInfo` in a finalizer:

```typescript
import {
  createApp, defaultObservability, type ObservedInfo,
} from 'filamentjs';

const telemetryQueue: ObservedInfo[] = [];
const app = createApp({
  application: {
    maxRequestSize: '2MiB',
    observability: defaultObservability({
      enabled: true,
      success: { method: true, statusCode: true, responseHeaders: true },
      failure: { statusText: true },
      404: { requestHeaders: true },
    }),
  },
}, {});

app.onFinalize(req => {
  const observed = req.context.application?.observed;
  if (observed) telemetryQueue.push(observed);
});
```

Every request receives `requestId` and `startTime` at
`req.context.application.observed`, even when detailed collection is disabled.
The request ID uses UTC and has the sortable form
`YYYYMMDD-HHmmss-mmmS-sssss`, where `S` is a same-millisecond sequence digit and
`sssss` is the server's five-character base-36 service ID. A Kubernetes
`POD_NAME` ending in
`-<10 lowercase alphanumerics>-<5 lowercase alphanumerics>` supplies the service
ID; other environments get a random one at server startup.

`ObservedInfo` contains those two required values plus optional `requestInfo`,
`responseInfo`, and `trace` sections. The corresponding request, response, and
trace-entry types are exported for consumers that process observations.

`defaultObservability(...overrides)` returns a fresh secure baseline for
`FrameworkMeta.application.observability`, merging overrides by permission name.
Collection defaults to disabled. When enabled, origin, method, path, filtered
query strings, status code, and filtered request/response headers are included.
Bodies, status text, and policy traces default to excluded. IDs and start times
remain available.
Omitted settings use this same baseline, which is materialised in endpoint
metadata. Statuses below 400 use `success`; statuses of 400 or greater use
`failure`, which inherits
the effective success settings. An exact numeric status setting overrides its
outcome settings. Filament gathers the fields that any possible outcome may
need, then removes unrequested fields before finalizers run. Request context may
turn enabled fields off as processing progresses, or stop collection entirely:

```typescript
req.context.application ??= {};
req.context.application.observability = { enabled: false };
```

Header collection uses permission maps under `observability.request` and
`observability.response`. Each direction accepts `headers` and `cookies`;
requests also accept `search`:

```typescript
request: {
  headers: {
    default: 'deny',
    permissions: { Authorization: 'deny', 'Content-Type': 'allow' },
  },
  cookies: { default: 'deny', permissions: { theme: 'allow' } },
  search: { default: 'allow', permissions: { token: 'deny' } },
},
```

Header collection must still be enabled by `requestHeaders` or
`responseHeaders`. Both directions default to denying unspecified headers and
all cookies. The exported `defaultObservationFilters` contains a small set of
allowed protocol headers and explicit denials for common authentication,
session, identity, proxy, tracing, and tracking fields. No cookie is allowed by
default. Unknown names are denied; the named list cannot enumerate every
platform or application-specific credential. Forwarding, host, origin, cache
control, ETag, request/correlation IDs, and DataPower transaction ID headers are
allowed. Named permissions
win over `default`, including when the fallback changes to `allow`. Endpoint
metadata merges permission maps by name; explicitly override a named permission
to change it. Header names are case-insensitive; cookie names are
case-sensitive.

Cookies are filtered independently of header permissions: allowing `Cookie` or
`Set-Cookie` does not allow cookie values. Allowed request cookies remain in the
`Cookie` header; allowed response cookies retain their attributes and separate
`Set-Cookie` entries. Malformed cookie entries without a name/value pair are
omitted. Context accepts the same maps with only `deny` values, restricting the
framework policy further. Filtering happens before capture and again before
finalizers; later permissions cannot recover values already omitted. Query
parameter names are decoded for permission checks and are case-sensitive.
Allowed parameters retain their original encoding, order, and repeated values.
Search defaults to allowing unknown names, with explicit denials for common
credentials, tokens, and signatures. An entirely filtered query is recorded as
an empty string. Request query data is unchanged. Opt-in bodies are not redacted
by these maps.

`trustedProxies` accepts exact IPv4/IPv6 addresses and CIDR ranges, defaulting
to `[]`. Origin uses the socket address unless the direct peer is explicitly
trusted. For a trusted peer, Filament selects `Forwarded`, then
`X-Forwarded-For`, then `X-Real-IP`, and walks the chain from the nearest hop
backwards, stopping at the first untrusted address. Invalid configured ranges
are rejected. Trusted proxies must overwrite or append forwarding information
correctly.

When origin collection is enabled, observations include `peerAddress` (the
direct socket peer) and `originSource`: `socket` when no forwarding header was
supplied, `untrusted` when an untrusted peer supplied one, `trusted` when the
chain was resolved through trusted proxies, or `invalid` when the selected
header from a trusted peer was malformed. Untrusted or invalid forwarding data
falls back to the socket address. A malformed higher-priority header cannot
fall through to another header. Trust describes attribution, not proven
accuracy. Disabling origin collection removes all three fields. Header capture
permissions are independent of origin attribution.

Trace entries use named function names when available. Anonymous middleware,
error handlers, and transformers receive stable ordinal labels; anonymous route
handlers use their method and route pattern. Collection ends when the response
is committed, so finalizer work is not added to the trace it consumes.

## Example

The [observability example](../examples/04-observability.ts) collects
observations in a finalizer and exposes them through inspection endpoints.
