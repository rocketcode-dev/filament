import { HttpError } from './errors.js';
/** Owns one upload and its cancellation, independently of middleware. */
export class RequestBody {
    incoming;
    body;
    bodyError;
    cleanup = () => { };
    controller = new AbortController();
    failure;
    interruption;
    prioritized = false;
    reject;
    resolve;
    settled = false;
    constructor(incoming) {
        this.incoming = incoming;
        this.body = new Promise((resolve, reject) => {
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
    start(req, readers, endHandlers, limit, timeout, capture) {
        /* Stream callbacks serialise reader work and release retained data on
         * failure. Pausing during readers lets the stream apply backpressure. */
        const chunks = [];
        let length = 0;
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
                if (chunk.length > limit - length) {
                    throw new HttpError(413, 'Payload Too Large');
                }
                length += chunk.length;
                for (const reader of readers) {
                    this.controller.signal.throwIfAborted();
                    if (this.settled)
                        return;
                    await reader(chunk, req);
                }
                this.controller.signal.throwIfAborted();
                if (this.settled)
                    return;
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