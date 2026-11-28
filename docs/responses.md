# Responses and headers

[Documentation](README.md)

Responses can stream directly to the client or buffer for transformation
before commit. Choose the mode before the first body operation.

Successful response operations wait for `req.body` to finish validation before
headers or data escape, including in streaming mode. Responses with a status of
400 or greater can terminate an unfinished upload immediately. Await response
operations to propagate upload failures into Filament's error flow.

## Response Object

```typescript
class Response {
  statusCode: number;
  readonly headers: Headers;
  readonly closed: boolean;
  readonly committed: boolean;
  readonly disconnected: boolean;
  streaming: boolean;
  get body(): Buffer | null;
  set body(content: string | Buffer);
  status(code: number): Response;
  json(data: unknown): Promise<void>;
  send(data: string | Buffer): Promise<void>;
  sendChunk(data: string | Buffer): Promise<void>;
  onDisconnect(listener: () => void): Response;
  end(): Promise<void>;
  commit(): Promise<void>;
  destroy(): void;
}
```

Read and mutate headers through `res.headers`, for example
`res.headers.set('Content-Type', 'text/plain')`.

JSON response values must have a JSON representation. Undefined values,
including values whose `toJSON()` returns undefined, are application defects.
Serialisation failures are logged as errors and enter the error-handler flow;
the default response is HTTP 500. This also applies to middleware JSON results.

An unhandled failure after streaming headers have escaped destroys the
incomplete response so clients can detect failed delivery. It does not send a
normal end marker. Completed responses cannot be retracted. `destroy()` also
settles pending response operations and invokes disconnect callbacks.

Without response transformers, responses stream by default. Registering any
transformer makes buffered mode the default so the transformer can inspect and
replace the completed body. Set `res.streaming` before the first body operation
to override that default. `send()` and `json()` close the response;
`sendChunk()` leaves it open until `end()` is called. Filament normally calls
`commit()` itself after route processing.

### Client disconnects

`res.onDisconnect()` registers a one-time callback for a client connection that
closes before its response finishes. Use it to cancel work owned by the route,
such as an upstream query, timer, or stream. `res.disconnected` is set before
the callback runs and remains available to finalizers.

```typescript
app.get('/events', async (_req, res) => {
  res.streaming = true;
  const cancellation = new AbortController();
  res.onDisconnect(() => cancellation.abort());

  for await (const event of readEvents({ signal: cancellation.signal })) {
    await res.sendChunk(JSON.stringify(event) + '\n');
  }
});
```

Once disconnected, `send()`, `json()`, `sendChunk()`, `end()`, and `commit()`
settle without starting more native response I/O. Filament skips remaining
middleware and response transformers, but finalizers still run. A disconnect
does not automatically cancel arbitrary route work; the callback is where the
route should stop its own producer.

## Response Transformers

Transformers receive buffered route responses after the handler completes and
before commit:

```typescript
app.get('/report', async (_req, res) => {
  await res.json({ ready: true });
});

app.onTransform(async (_req, res) => {
  res.headers.set('X-Transformed', 'true');
});
```

Calling `json()`, `send()`, or `end()` in a route handler closes its response
but
does not bypass buffered transformation. Streaming responses never transform.
Middleware-produced and error-flow responses bypass transformers entirely.

### HEAD responses

An explicit matching HEAD route takes priority. Otherwise HEAD runs the matching
GET route with its metadata and middleware; `req.method` remains HEAD. Status
and headers follow normal response processing, but native response content is
discarded. Buffered transformers still receive the representation body so their
header changes match GET. Streaming chunks are discarded without buffering.

## Headers

Header names are case-insensitive; all other characters are significant.
Filament preserves separators and presents names with conventional
HTTP casing, including exceptions such as `ETag`, `TE`,
`WWW-Authenticate`, `Sec-WebSocket-Key`, and `RateLimit-Remaining`.

`Headers.add()` preserves multiple field lines for list-valued fields and the
special `Set-Cookie` response field. Known singleton fields—such as
`Content-Length`, `Content-Type`, `Host`, `Location`, and `ETag`—use the last
value. Unknown fields default to repeatable. Use `setRepeatable()` or the
`Headers` constructor options to override that policy for application-specific
fields.

`get()` returns a string for a known singleton, an array for a repeatable field,
and `null` when an absent singleton is requested. Use `add()`, `set()`, and
`remove()` for individual fields; `addMany()`, `setMany()`, and `removeMany()`
provide bulk forms. Response headers remain mutable until they are sent.

## Examples

- [Content negotiation](../examples/05-content-negotiation.ts)
- [Streaming](../examples/10-streaming-ozymandias.ts)
- [Disconnect cancellation](../examples/11-disconnect-aware-stream.ts)
