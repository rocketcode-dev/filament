import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpError } from './errors.js';
/** Owns one upload and its cancellation, independently of middleware. */
export class RequestBody {
    incoming;
    body;
    cleanup = () => { };
    controller = new AbortController();
    failure;
    readerContext = new AsyncLocalStorage();
    readerResponded = false;
    reject;
    resolve;
    settled = false;
    constructor(incoming) {
        this.incoming = incoming;
        this.body = new Promise((resolve, reject) => {
            this.resolve = resolve;
            this.reject = reject;
        });
        this.failure = this.body.then(() => new Promise(() => { }));
        // Uploads can fail before application code awaits either promise.
        void this.body.catch(() => { });
        void this.failure.catch(() => { });
    }
    cancel(error = new HttpError(400, 'Request body canceled')) {
        if (!this.settled) {
            this.settled = true;
            this.cleanup();
            this.incoming.pause();
            this.reject(error);
        }
        if (!this.controller.signal.aborted)
            this.controller.abort(error);
    }
    start(req, res, readers, limit, timeout, capture) {
        /* Stream callbacks serialise reader work and release retained data on
         * failure. Pausing during readers lets the stream apply backpressure. */
        const chunks = [];
        let length = 0;
        let processing = Promise.resolve();
        const fail = (error) => {
            chunks.length = 0;
            this.cancel(error instanceof Error ? error : new Error(String(error)));
        };
        const aborted = () => {
            // A reader can finish its own response before throwing its chosen error.
            if (this.readerResponded && res.closed)
                return;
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
        const end = () => {
            void processing.then(() => {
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
}
//# sourceMappingURL=request-body.js.map