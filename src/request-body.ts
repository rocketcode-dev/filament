import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage } from 'node:http';

import { HttpError } from './errors.js';
import type { Response } from './response.js';
import type {
  ContextMeta,
  FrameworkMeta,
  Request,
  RequestBodyReader,
} from './types.js';

/** Owns one upload and its cancellation, independently of middleware. */
export class RequestBody {
  readonly body: Promise<Buffer>;
  private cleanup: () => void = () => {};
  readonly controller = new AbortController();
  readonly failure: Promise<never>;
  readonly readerContext = new AsyncLocalStorage<boolean>();
  readerResponded = false;
  private reject!: (error: Error) => void;
  private resolve!: (body: Buffer) => void;
  settled = false;

  constructor(private readonly incoming: IncomingMessage) {
    this.body = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    this.failure = this.body.then(() => new Promise<never>(() => {}));
    // Uploads can fail before application code awaits either promise.
    void this.body.catch(() => {});
    void this.failure.catch(() => {});
  }

  cancel(error: Error = new HttpError(400, 'Request body canceled')): void {
    if (!this.settled) {
      this.settled = true;
      this.cleanup();
      this.incoming.pause();
      this.reject(error);
    }
    if (!this.controller.signal.aborted) this.controller.abort(error);
  }

  start<T extends FrameworkMeta, C extends ContextMeta>(
    req: Request<T, C>,
    res: Response,
    readers: RequestBodyReader<T, C>[],
    limit: number,
    timeout: number,
    capture: (body: Buffer) => void,
  ): void {
    /* Stream callbacks serialise reader work and release retained data on
     * failure. Pausing during readers lets the stream apply backpressure. */
    const chunks: Buffer[] = [];
    let length = 0;
    let processing = Promise.resolve();
    const fail = (error: unknown): void => {
      chunks.length = 0;
      this.cancel(error instanceof Error ? error : new Error(String(error)));
    };
    const aborted = (): void => {
      // A reader can finish its own response before throwing its chosen error.
      if (this.readerResponded && res.closed) return;
      fail(new HttpError(400, 'Incomplete body'));
    };
    const data = (chunk: Buffer): void => {
      this.incoming.pause();
      processing = (async () => {
        if (chunk.length > limit - length) {
          throw new HttpError(413, 'Payload Too Large');
        }
        length += chunk.length;
        for (const reader of readers) {
          this.controller.signal.throwIfAborted();
          await this.readerContext.run(true, () => reader(chunk, req, res));
          if (res.closed) {
            throw new HttpError(400, 'Request body canceled');
          }
        }
        this.controller.signal.throwIfAborted();
        chunks.push(chunk);
        this.incoming.resume();
      })();
      void processing.catch(fail);
    };
    const end = (): void => {
      void processing.then(() => {
        if (this.settled) return;
        const body = Buffer.concat(chunks, length);
        chunks.length = 0;
        capture(body);
        this.settled = true;
        this.cleanup();
        this.resolve(body);
      }).catch(fail);
    };
    /* The deadline includes time spent awaiting readers. Cleanup removes
     * listeners without destroying the socket before an error can flush. */
    const timer = setTimeout(() => {
      fail(new HttpError(408, 'Request Timeout'));
    }, timeout);
    timer.unref();
    this.cleanup = () => {
      clearTimeout(timer);
      this.incoming.off('aborted', aborted);
      this.incoming.off('data', data);
      this.incoming.off('end', end);
      this.incoming.off('error', fail);
    };

    // Validate declarations before accepting any body bytes. Actual bytes
    // are independently bounded above, including chunked uploads.
    this.incoming.on('aborted', aborted);
    this.incoming.on('error', fail);
    const declared = this.incoming.headers['content-length'];
    if (declared !== undefined && Number(declared) > limit) {
      fail(new HttpError(413, 'Payload Too Large'));
      return;
    }
    this.incoming.on('data', data);
    this.incoming.on('end', end);
    if (this.incoming.readableEnded) end();
  }
}
