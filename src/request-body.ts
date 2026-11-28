/**
 * Coordinate one request upload independently of the middleware chain.
 *
 * RequestBody enforces the byte limit and a deadline covering both upload and
 * reader work. Chunk readers run in order with backpressure; end handlers finish
 * before the buffered body resolves. Failure releases retained chunks, while
 * cancellation interrupts pending work through the shared abort signal.
 * The application decides when body failure takes priority over other policies.
 */
import type { IncomingMessage } from 'node:http';

import { HttpError } from './errors.js';
import type {
  ContextMeta,
  FrameworkMeta,
  Request,
  RequestBodyEndHandler,
  RequestBodyReader,
} from './types.js';

/**
 * Owns one upload and its cancellation, independently of middleware.
 */
export class RequestBody {
  readonly body: Promise<Buffer>;
  private bodyError?: Error;
  private cleanup: () => void = () => {};
  readonly controller = new AbortController();
  readonly failure: Promise<never>;
  readonly interruption: Promise<never>;
  private prioritized = false;
  private reject!: (error: Error) => void;
  private resolve!: (body: Buffer) => void;
  settled = false;

  constructor(private readonly incoming: IncomingMessage) {
    this.body = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    this.interruption = new Promise<never>((_resolve, reject) => {
      this.controller.signal.addEventListener('abort', () => {
        reject(this.controller.signal.reason);
      }, { once: true });
    });
    void this.interruption.catch(() => {});
    this.failure = this.body.then(() => new Promise<never>(() => {}));
    // Uploads can fail before application code awaits either promise.
    void this.body.catch(() => {});
    void this.failure.catch(() => {});
  }

  cancel(error: Error = new HttpError(400, 'Request body canceled')): void {
    this.stop(error);
    if (!this.controller.signal.aborted) this.controller.abort(error);
  }

  prioritize(): void {
    this.prioritized = true;
    if (this.bodyError && !this.controller.signal.aborted) {
      this.controller.abort(this.bodyError);
    }
  }

  start<T extends FrameworkMeta, C extends ContextMeta>(
    req: Request<T, C>,
    readers: RequestBodyReader<T, C>[],
    endHandlers: RequestBodyEndHandler<T, C>[],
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
      this.stop(error instanceof Error ? error : new Error(String(error)));
    };
    const aborted = (): void => {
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
          if (this.settled) return;
          await reader(chunk, req);
        }
        this.controller.signal.throwIfAborted();
        if (this.settled) return;
        chunks.push(chunk);
        this.incoming.resume();
      })();
      void processing.catch(fail);
    };
    const end = (): void => {
      void processing.then(async () => {
        if (this.settled) return;
        for (const handler of endHandlers) {
          this.controller.signal.throwIfAborted();
          if (this.settled) return;
          await handler(req);
        }
        this.controller.signal.throwIfAborted();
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
      chunks.length = 0;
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

  private stop(error: Error): void {
    if (this.settled) return;
    this.bodyError = error;
    this.settled = true;
    this.cleanup();
    this.incoming.pause();
    this.reject(error);
    if (this.prioritized) this.controller.abort(error);
  }
}
