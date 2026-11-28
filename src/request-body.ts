/**
 * Coordinate one request upload independently of the middleware chain.
 *
 * RequestBody enforces the byte limit and a deadline covering both upload and
 * reader work. Chunk readers run in order with backpressure; end handlers
 * finish before the body resolves. Failure releases retained chunks, while
 * cancellation interrupts pending work through the shared abort signal.
 * The application decides when body failure takes priority over other policies.
 */
import type { IncomingMessage } from 'node:http';

import { Deadline } from './deadline.js';
import { HttpError } from './errors.js';
import type {
  ContextMeta,
  FrameworkMeta,
  Request,
  RequestBodyEndHandler,
  RequestBodyMode,
  RequestBodyReader,
} from './types.js';

/**
 * Owns one upload and its cancellation, independently of middleware.
 */
export class RequestBody {
  private bodyError?: Error;
  private bodyPromise: Promise<Buffer | undefined>;
  private cleanup: () => void = () => {};
  private controlsChanged: () => void = () => {};
  private readonly deadline = new Deadline(() => {
    this.stop(new HttpError(408, 'Request Timeout'));
  });
  private defaultMode: RequestBodyMode = 'buffered';
  private discardBuffered: () => void = () => {};
  readonly controller = new AbortController();
  readonly failure: Promise<never>;
  readonly interruption: Promise<never>;
  private mode: RequestBodyMode = 'buffered';
  private length = 0;
  private limit = 0;
  private prioritized = false;
  private reject!: (error: Error) => void;
  private resolve!: (body: Buffer | undefined) => void;
  settled = false;
  onStreaming: () => void = () => {};
  private started = false;
  private timeout = 30_000;

  constructor(private readonly incoming: IncomingMessage) {
    this.bodyPromise = new Promise((resolve, reject) => {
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

  get body(): Promise<Buffer | undefined> {
    return this.bodyPromise;
  }

  /** Observe mode assignments, including replacement of context/application. */
  bindContext<C extends ContextMeta>(context: C): C {
    this.changeMode(context.application?.requestBodyMode);
    /* Observe nested mutations without changing application data or identity
     * between repeated reads of the same application object. */
    const applications = new WeakMap<object, object>();
    const wrapApplication = (application: NonNullable<C['application']>) => {
      const existing = applications.get(application);
      if (existing) return existing;
      const wrapped = new Proxy(application, {
        set: (target, key, value) => {
          if (key === 'requestBodyMode') this.changeMode(value);
          const changed = Reflect.set(target, key, value, target);
          if (changed) this.contextPropertyChanged(key);
          return changed;
        },
        deleteProperty: (target, key) => {
          if (key === 'requestBodyMode') this.changeMode(undefined);
          const changed = Reflect.deleteProperty(target, key);
          if (changed) this.contextPropertyChanged(key);
          return changed;
        },
        defineProperty: (target, key, descriptor) => {
          if (key === 'requestBodyMode') {
            if (!('value' in descriptor)) {
              this.modeFault('Request body mode must be a data property');
            }
            this.changeMode(descriptor.value);
          }
          const changed = Reflect.defineProperty(target, key, descriptor);
          if (changed) this.contextPropertyChanged(key);
          return changed;
        },
      });
      applications.set(application, wrapped);
      return wrapped;
    };
    /* Replacing or removing application context also changes its mode. */
    return new Proxy(context, {
      get: (target, key, receiver) => {
        const value = Reflect.get(target, key, receiver);
        return key === 'application' && value
          ? wrapApplication(value)
          : value;
      },
      set: (target, key, value) => {
        if (key === 'application') this.changeMode(value?.requestBodyMode);
        const changed = Reflect.set(target, key, value, target);
        if (changed && key === 'application') this.controlsChanged();
        return changed;
      },
      deleteProperty: (target, key) => {
        if (key === 'application') this.changeMode(undefined);
        const changed = Reflect.deleteProperty(target, key);
        if (changed && key === 'application') this.controlsChanged();
        return changed;
      },
      defineProperty: (target, key, descriptor) => {
        if (key === 'application') {
          if (!('value' in descriptor)) {
            this.modeFault('Request application context must be data');
          }
          this.changeMode(descriptor.value?.requestBodyMode);
        }
        const changed = Reflect.defineProperty(target, key, descriptor);
        if (changed && key === 'application') this.controlsChanged();
        return changed;
      },
    });
  }

  configureMode(mode: RequestBodyMode, context: ContextMeta): void {
    this.defaultMode = mode;
    this.changeMode(context.application?.requestBodyMode);
  }

  configureLimits(limit: number, timeout: number): void {
    this.limit = limit;
    this.timeout = timeout;
    if (!this.started || this.settled) return;
    this.deadline.update(timeout);
    if (this.length > limit) {
      const error = new HttpError(413, 'Payload Too Large');
      this.stop(error);
      throw error;
    }
  }

  onContextChange(handler: () => void): void {
    this.controlsChanged = handler;
  }

  validateDeclaration(): void {
    const declared = this.incoming.headers['content-length'];
    if (declared !== undefined && Number(declared) > this.limit) {
      const error = new HttpError(413, 'Payload Too Large');
      this.stop(error);
      throw error;
    }
  }

  private contextPropertyChanged(key: PropertyKey): void {
    if (key === 'maxRequestSize' || key === 'requestBodyTimeout' ||
        key === 'requestExecutionTimeout') this.controlsChanged();
  }

  private changeMode(value: unknown): void {
    const mode = value === undefined ? this.defaultMode : value;
    if (mode !== 'buffered' && mode !== 'streaming') {
      this.modeFault('Invalid request body mode');
    }
    if (mode === this.mode) return;
    if (this.mode === 'streaming') {
      this.modeFault('Cannot change request body from streaming to buffered');
    }
    this.mode = mode;
    this.discardBuffered();
    this.onStreaming();
    if (this.settled && !this.bodyError) {
      // A previously saved promise keeps its result; future reads discard it.
      this.bodyPromise = Promise.resolve(undefined);
    }
  }

  private modeFault(message: string): never {
    const error = new HttpError(500, message);
    console.error('Request body mode error:', error);
    this.stop(error);
    throw error;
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
    capture: (body: Buffer) => void,
  ): void {
    /* Stream callbacks serialise reader work and release retained data on
     * failure. Pausing during readers lets the stream apply backpressure. */
    const chunks: Buffer[] = [];
    this.discardBuffered = () => { chunks.length = 0; };
    this.started = true;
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
        if (chunk.length > this.limit - this.length) {
          throw new HttpError(413, 'Payload Too Large');
        }
        this.length += chunk.length;
        for (const reader of readers) {
          this.controller.signal.throwIfAborted();
          if (this.settled) return;
          await reader(chunk, req);
        }
        this.controller.signal.throwIfAborted();
        if (this.settled) return;
        if (this.mode === 'buffered') chunks.push(chunk);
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
        const body = this.mode === 'buffered'
          ? Buffer.concat(chunks, this.length)
          : undefined;
        chunks.length = 0;
        if (body !== undefined) capture(body);
        this.settled = true;
        this.cleanup();
        this.resolve(body);
      }).catch(fail);
    };
    /* The deadline includes time spent awaiting readers. Cleanup removes
     * listeners without destroying the socket before an error can flush. */
    this.deadline.start(this.timeout);
    let declarationCheck: ReturnType<typeof setImmediate>;
    this.cleanup = () => {
      chunks.length = 0;
      this.deadline.stop();
      clearImmediate(declarationCheck);
      this.incoming.off('aborted', aborted);
      this.incoming.off('data', data);
      this.incoming.off('end', end);
      this.incoming.off('error', fail);
    };

    // Validate declarations before accepting any body bytes. Actual bytes
    // are independently bounded above, including chunked uploads.
    this.incoming.on('aborted', aborted);
    this.incoming.on('error', fail);
    // Allow initial middleware to override controls before declaration checks.
    declarationCheck = setImmediate(() => {
      if (this.settled) return;
      try { this.validateDeclaration(); } catch (error) { fail(error); }
    });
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
