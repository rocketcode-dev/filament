import { Deadline } from './deadline.js';
import { HttpError } from './errors.js';
/**
 * Owns one upload and its cancellation, independently of middleware.
 */
export class RequestBody {
    incoming;
    bodyError;
    bodyPromise;
    cleanup = () => { };
    controlsChanged = () => { };
    deadline = new Deadline(() => {
        this.stop(new HttpError(408, 'Request Timeout'));
    });
    defaultMode = 'buffered';
    discardBuffered = () => { };
    controller = new AbortController();
    failure;
    interruption;
    mode = 'buffered';
    length = 0;
    limit = 0;
    prioritized = false;
    reject;
    resolve;
    settled = false;
    onStreaming = () => { };
    started = false;
    timeout = 30_000;
    constructor(incoming) {
        this.incoming = incoming;
        this.bodyPromise = new Promise((resolve, reject) => {
            this.resolve = resolve;
            this.reject = reject;
        });
        this.interruption = new Promise((_resolve, reject) => {
            this.controller.signal.addEventListener('abort', () => {
                reject(this.controller.signal.reason);
            }, { once: true });
        });
        void this.interruption.catch(() => { });
        this.failure = this.body.then(() => new Promise(() => { }));
        // Uploads can fail before application code awaits either promise.
        void this.body.catch(() => { });
        void this.failure.catch(() => { });
    }
    get body() {
        return this.bodyPromise;
    }
    /** Observe mode assignments, including replacement of context/application. */
    bindContext(context) {
        this.changeMode(context.application?.requestBodyMode);
        /* Observe nested mutations without changing application data or identity
         * between repeated reads of the same application object. */
        const applications = new WeakMap();
        const wrapApplication = (application) => {
            const existing = applications.get(application);
            if (existing)
                return existing;
            const wrapped = new Proxy(application, {
                set: (target, key, value) => {
                    if (key === 'requestBodyMode')
                        this.changeMode(value);
                    const changed = Reflect.set(target, key, value, target);
                    if (changed)
                        this.contextPropertyChanged(key);
                    return changed;
                },
                deleteProperty: (target, key) => {
                    if (key === 'requestBodyMode')
                        this.changeMode(undefined);
                    const changed = Reflect.deleteProperty(target, key);
                    if (changed)
                        this.contextPropertyChanged(key);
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
                    if (changed)
                        this.contextPropertyChanged(key);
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
                if (key === 'application')
                    this.changeMode(value?.requestBodyMode);
                const changed = Reflect.set(target, key, value, target);
                if (changed && key === 'application')
                    this.controlsChanged();
                return changed;
            },
            deleteProperty: (target, key) => {
                if (key === 'application')
                    this.changeMode(undefined);
                const changed = Reflect.deleteProperty(target, key);
                if (changed && key === 'application')
                    this.controlsChanged();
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
                if (changed && key === 'application')
                    this.controlsChanged();
                return changed;
            },
        });
    }
    configureMode(mode, context) {
        this.defaultMode = mode;
        this.changeMode(context.application?.requestBodyMode);
    }
    configureLimits(limit, timeout) {
        this.limit = limit;
        this.timeout = timeout;
        if (!this.started || this.settled)
            return;
        this.deadline.update(timeout);
        if (this.length > limit) {
            const error = new HttpError(413, 'Payload Too Large');
            this.stop(error);
            throw error;
        }
    }
    onContextChange(handler) {
        this.controlsChanged = handler;
    }
    validateDeclaration() {
        const declared = this.incoming.headers['content-length'];
        if (declared !== undefined && Number(declared) > this.limit) {
            const error = new HttpError(413, 'Payload Too Large');
            this.stop(error);
            throw error;
        }
    }
    contextPropertyChanged(key) {
        if (key === 'maxRequestSize' || key === 'requestBodyTimeout' ||
            key === 'requestExecutionTimeout')
            this.controlsChanged();
    }
    changeMode(value) {
        const mode = value === undefined ? this.defaultMode : value;
        if (mode !== 'buffered' && mode !== 'streaming') {
            this.modeFault('Invalid request body mode');
        }
        if (mode === this.mode)
            return;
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
    modeFault(message) {
        const error = new HttpError(500, message);
        console.error('Request body mode error:', error);
        this.stop(error);
        throw error;
    }
    cancel(error = new HttpError(400, 'Request body canceled')) {
        this.stop(error);
        if (!this.controller.signal.aborted)
            this.controller.abort(error);
    }
    prioritize() {
        this.prioritized = true;
        if (this.bodyError && !this.controller.signal.aborted) {
            this.controller.abort(this.bodyError);
        }
    }
    start(req, readers, endHandlers, capture) {
        /* Stream callbacks serialise reader work and release retained data on
         * failure. Pausing during readers lets the stream apply backpressure. */
        const chunks = [];
        this.discardBuffered = () => { chunks.length = 0; };
        this.started = true;
        let processing = Promise.resolve();
        const fail = (error) => {
            chunks.length = 0;
            this.stop(error instanceof Error ? error : new Error(String(error)));
        };
        const aborted = () => {
            fail(new HttpError(400, 'Incomplete body'));
        };
        const data = (chunk) => {
            this.incoming.pause();
            processing = (async () => {
                if (chunk.length > this.limit - this.length) {
                    throw new HttpError(413, 'Payload Too Large');
                }
                this.length += chunk.length;
                for (const reader of readers) {
                    this.controller.signal.throwIfAborted();
                    if (this.settled)
                        return;
                    await reader(chunk, req);
                }
                this.controller.signal.throwIfAborted();
                if (this.settled)
                    return;
                if (this.mode === 'buffered')
                    chunks.push(chunk);
                this.incoming.resume();
            })();
            void processing.catch(fail);
        };
        const end = () => {
            void processing.then(async () => {
                if (this.settled)
                    return;
                for (const handler of endHandlers) {
                    this.controller.signal.throwIfAborted();
                    if (this.settled)
                        return;
                    await handler(req);
                }
                this.controller.signal.throwIfAborted();
                if (this.settled)
                    return;
                const body = this.mode === 'buffered'
                    ? Buffer.concat(chunks, this.length)
                    : undefined;
                chunks.length = 0;
                if (body !== undefined)
                    capture(body);
                this.settled = true;
                this.cleanup();
                this.resolve(body);
            }).catch(fail);
        };
        /* The deadline includes time spent awaiting readers. Cleanup removes
         * listeners without destroying the socket before an error can flush. */
        this.deadline.start(this.timeout);
        let declarationCheck;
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
            if (this.settled)
                return;
            try {
                this.validateDeclaration();
            }
            catch (error) {
                fail(error);
            }
        });
        this.incoming.on('data', data);
        this.incoming.on('end', end);
        if (this.incoming.readableEnded)
            end();
    }
    stop(error) {
        if (this.settled)
            return;
        this.bodyError = error;
        this.settled = true;
        this.cleanup();
        this.incoming.pause();
        this.reject(error);
        if (this.prioritized)
            this.controller.abort(error);
    }
}
//# sourceMappingURL=request-body.js.map