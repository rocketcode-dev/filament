import EventEmitter from 'node:events';
import { Headers } from './headers.js';
import { serializeJsonResponse } from './tools.js';
/**
 * Response implementation for Filament.
 *
 * This class provides methods for
 * setting status codes, headers, and sending data to the client.
 * Supports method chaining for a fluent API.
 *
 * @example
 * ```typescript
 * // Set response metadata, then serialise and send a JSON result.
 * res.status(200)
 *   .headers.set('Content-Type', 'application/json');
 * await res.json({ success: true });
 * ```
 */
export class Response extends EventEmitter {
    /**
     * The NodeJS native HTTP(S) response
     */
    serverResponse;
    context;
    _statusCode = 200;
    _body = null;
    _headers = new Headers('response');
    _headersSent = false;
    /**
     * Set to `true` if a chunk has been sent in streaming mode. This will
     * prevent `send()` from calculating `Content-Length`.
     */
    _chunked = false;
    /**
     * Streaming mode. If this is `undefined` it is calculated based on the
     * application context.
     */
    _streaming;
    /**
     * Set to `true` when the streaming mode cannot be changed anymore.
     */
    _streamingModeLocked = false;
    /**
     * Set to `true` by `this.end()` and `'pending'` by `this.send()`. Whenever
     * this is truthy, the `this.json()`, `this.send()` and `this.sendChunk()`
     * send methods can no longer add data. A closed, buffered response remains
     * mutable for route response transformers until commit. Note the
     * `this.closed` accessor treats `'pending'` as `true`.
     */
    _closed = false;
    /**
     * Set to true when all data has been truly sent, no modifications are
     * possible for anything. Stops transforms.
     */
    _committed = false;
    /**
     * Set when the native response closes before it finishes.
     */
    _disconnected = false;
    /**
     * Lets pending native operations settle promptly after a disconnect.
     */
    _disconnectPromise;
    _resolveDisconnect;
    /**
     * The shared completion promises for idempotent lifecycle operations.
     */
    _pendingBodyClose;
    _endPromise;
    _commitPromise;
    /**
     * Creates a new response handler.
     *
     * @param serverResponse - The underlying server response
     */
    constructor(serverResponse, context = {}) {
        super();
        this.context = context;
        context.signal?.addEventListener('abort', () => {
            this._pendingBodyClose = undefined;
        }, { once: true });
        this.serverResponse = serverResponse;
        this._disconnectPromise = new Promise(resolve => {
            this._resolveDisconnect = resolve;
        });
        this.serverResponse.once('close', () => {
            if (!this.serverResponse.writableFinished) {
                this.markDisconnected();
            }
        });
        if (this.serverResponse.destroyed && !this.serverResponse.writableFinished) {
            this.markDisconnected();
        }
    }
    /**
     * Returns the body of the response as it stands at this moment. Only works
     * when the streaming mode is disabled and locked. Otherwise, it'll return
     * `null`
     * @returns a data buffer when streaming mode is disabled and locked, `null`
     *  when streaming mode is enabled or it hasn't been locked in yet.
     */
    get body() {
        if (!this._streamingModeLocked || this.streaming) {
            return null;
        }
        const b = this._body || [];
        let totalLength = 0;
        // compact the bodyBuffers array
        this._body = b.map(bb => {
            let result;
            if (typeof bb === 'string') {
                result = Buffer.from(bb);
            }
            else {
                result = bb;
            }
            totalLength += result.length;
            return result;
        });
        const result = Buffer.concat(this._body, totalLength);
        this._body = [result];
        return result;
    }
    /**
     * Sets or replaces a buffered response body. A closed buffered response can
     * be changed by route response transformers until it is committed. Assigning
     * the body locks the response into buffered mode.
     */
    set body(content) {
        if (this.streaming && this._streamingModeLocked) {
            throw Error('Cannot change existing body content in streaming mode.');
        }
        else {
            if (this.committed) {
                throw Error('Cannot change body after it\'s been committed');
            }
            this.lockStreamingMode(false);
        }
        if (this.headers.get('Content-Length')) {
            if (this.headers.frozen) {
                throw Error('Cannot change existing body content after headers are ' +
                    'frozen with a Content-Length header');
            }
            else {
                // automatically update the Content-Length header
                content = Buffer.from(content);
                this.headers.set('Content-Length', content.length.toString());
            }
        }
        this._body = [content];
    }
    get committed() {
        return this._committed;
    }
    /**
     * Whether the client disconnected before the response finished.
     */
    get disconnected() {
        return this._disconnected;
    }
    /** Abort incomplete delivery so clients can detect a failed response. */
    destroy() {
        if (this.committed || this.disconnected)
            return;
        this.markDisconnected();
        this.serverResponse.destroy();
    }
    /**
     * Run a callback once if the client disconnects before the response finishes.
     * If the disconnect already happened, the callback runs immediately.
     */
    onDisconnect(listener) {
        if (this.disconnected) {
            listener();
        }
        else {
            this.once('disconnect', listener);
        }
        return this;
    }
    get headers() {
        return this._headers;
    }
    get closed() {
        return !!this._closed || !!this._pendingBodyClose;
    }
    get statusCode() {
        return this._statusCode;
    }
    set statusCode(newStatusCode) {
        if (this.headers.frozen) {
            throw Error('Cannot set the status code after it\'s already been sent');
        }
        else {
            this._statusCode = newStatusCode;
        }
    }
    get streaming() {
        if (typeof this._streaming === 'boolean') {
            return this._streaming;
        }
        else {
            // calculate defaults from the application context
            if (typeof this.context.hasTransformers) {
                return !this.context.hasTransformers;
            }
            else {
                // default value is true
                return true;
            }
        }
    }
    set streaming(mode) {
        if (this._streamingModeLocked && mode !== this.streaming) {
            throw Error('Cannot change the streaming mode after data is sent');
        }
        this._streaming = mode;
    }
    /**
     * Send the complete response. Stops future transformers from operating. Only
     * callable after `end()` is called. Idempotent, only the first call has
     * any effect. Always called after the transformers are complete.
     */
    commit() {
        if (this._pendingBodyClose) {
            return this._pendingBodyClose.then(() => this.commit());
        }
        if (this.disconnected) {
            this._closed = true;
            return this._commitPromise ||= Promise.resolve();
        }
        if (!this.closed) {
            throw new Error('Cannot commit an open response');
        }
        if (this._commitPromise) {
            return this._commitPromise;
        }
        if (this.streaming) {
            this._commitPromise = (this._endPromise || Promise.resolve()).then(() => {
                if (!this.disconnected) {
                    this._committed = true;
                }
            });
            return this._commitPromise;
        }
        const b = this.body;
        this.sendHeadersIfNotSentAlready();
        this._body = null;
        const nativeCommit = new Promise((resolve, reject) => {
            const finish = () => {
                if (!this.disconnected) {
                    this._committed = true;
                }
                resolve();
            };
            if (b === null || this.context.omitBody) {
                this.serverResponse.end(finish);
            }
            else {
                this.serverResponse.write(b, (err) => {
                    if (err) {
                        reject(err);
                    }
                    else if (this.disconnected) {
                        resolve();
                    }
                    else {
                        this.serverResponse.end(finish);
                    }
                });
            }
        });
        this._commitPromise = Promise.race([
            nativeCommit,
            this._disconnectPromise,
        ]);
        return this._commitPromise;
    }
    /**
     * Close the response. If in streaming mode, this will also end the
     * serverResponse.
     * Can be called multiple times safely - subsequent calls are ignored.
     */
    end() {
        if (this.statusCode >= 400)
            this._pendingBodyClose = undefined;
        if (this._pendingBodyClose)
            return this._pendingBodyClose;
        const barrier = this.context.beforeSend?.();
        if (barrier)
            return this.deferBodyClose(barrier, () => this.end());
        if (this._endPromise) {
            return this._endPromise;
        }
        if (this.disconnected) {
            this._closed = true;
            return this._endPromise = Promise.resolve();
        }
        this.prepareToSendData(true);
        this.emit('end');
        this._closed = true;
        if (this.streaming) {
            const nativeEnd = new Promise((resolve) => {
                this.serverResponse.end(() => {
                    if (!this.disconnected) {
                        this._committed = true;
                    }
                    resolve();
                });
            });
            this._endPromise = Promise.race([
                nativeEnd,
                this._disconnectPromise,
            ]);
        }
        else {
            this._endPromise = Promise.resolve();
        }
        return this._endPromise;
    }
    /**
     * Close logically now while deferring native writes until validation.
     */
    deferBodyClose(barrier, operation) {
        const pending = barrier.then(() => {
            if (this._pendingBodyClose !== pending) {
                throw this.context.signal?.reason ?? new Error('Response canceled');
            }
            this._pendingBodyClose = undefined;
            return operation();
        }, error => {
            if (this._pendingBodyClose === pending) {
                this._pendingBodyClose = undefined;
            }
            throw error;
        });
        this._pendingBodyClose = pending;
        // The application also observes body failure and owns the error response.
        void pending.catch(() => { });
        return pending;
    }
    /**
     * Send a JSON response with Content-Type: application/json header.
     * Automatically serializes the data to JSON.
     *
     * @param data - Data to serialize as JSON
     * @throws Error if response has already been sent
     */
    json(data) {
        if (this.statusCode >= 400)
            this._pendingBodyClose = undefined;
        if (this.disconnected) {
            return Promise.resolve();
        }
        if (this.closed) {
            throw new Error('Cannot send json after the response has been closed');
        }
        this.headers.set('Content-Type', 'application/json');
        return this.send(serializeJsonResponse(data));
    }
    lockStreamingMode(enabled) {
        if (this._streamingModeLocked) {
            if (enabled !== undefined && enabled !== this.streaming) {
                throw Error('Cannot change streaming mode after it\'s locked');
            }
        }
        else {
            if (enabled !== undefined) {
                this.streaming = enabled;
            }
            else {
                // fix streaming mode in case it's calculated from defaults
                this.streaming = this.streaming;
            }
            this._streamingModeLocked = true;
        }
    }
    prepareToSendData(ending = false) {
        if ((this._closed === false) || (ending && this._closed === 'pending')) {
            if (!this._streamingModeLocked) {
                // fix streaming mode in case it's calculated from defaults
                this.lockStreamingMode();
            }
            if (this.streaming) {
                this.sendHeadersIfNotSentAlready();
            }
        }
        else {
            throw new Error('Cannot send data after the response has been closed');
        }
    }
    /**
     * Send response data to the client.
     * Once called, no more headers can be set or data sent.
     *
     * @param data - Response body as a string or buffer
     * @throws Error if response has already been sent
     */
    send(data) {
        if (this.statusCode >= 400)
            this._pendingBodyClose = undefined;
        if (this.disconnected) {
            return Promise.resolve();
        }
        if (this.closed) {
            throw new Error('Cannot send data after the response has been closed');
        }
        const barrier = this.context.beforeSend?.();
        if (barrier)
            return this.deferBodyClose(barrier, () => this.send(data));
        if (typeof data === 'string') {
            data = Buffer.from(data);
        }
        const byteLength = data.byteLength;
        if (!this.headers.frozen && !this._chunked) {
            this.headers.set('Content-Length', byteLength.toString());
        }
        this.prepareToSendData();
        // `pending` means data cannot be sent but the `end` method hasn't been
        // run yet.
        this._closed = 'pending';
        this.emit('send', data, byteLength);
        if (this.streaming) {
            if (this.context.omitBody)
                return this.end();
            const nativeWrite = new Promise((resolve, reject) => {
                this.serverResponse.write(data, err => {
                    if (err) {
                        reject(err);
                    }
                    else {
                        this.end().then(resolve);
                    }
                });
            });
            return Promise.race([nativeWrite, this._disconnectPromise]);
        }
        else {
            (this._body ||= []).push(data);
            return this.end();
        }
    }
    /**
     * Send a chunk of data to the client.
     * @param data - Response chunk
     * @throws Error if the response has already been sent
     */
    sendChunk(data) {
        const barrier = this.context.beforeSend?.();
        if (barrier)
            return barrier.then(() => this.sendChunk(data));
        if (this.disconnected) {
            return Promise.resolve();
        }
        const nativeWrite = new Promise((resolve, reject) => {
            if (typeof data === 'string') {
                data = Buffer.from(data);
            }
            this.prepareToSendData();
            this._chunked = true;
            this.emit('sendChunk', data, data.byteLength);
            if (this.streaming) {
                if (this.context.omitBody) {
                    resolve();
                }
                else {
                    this.serverResponse.write(data, (error) => {
                        if (error) {
                            reject(error);
                        }
                        else {
                            resolve();
                        }
                    });
                }
            }
            else {
                (this._body ||= []).push(data);
                resolve();
            }
        });
        return Promise.race([nativeWrite, this._disconnectPromise]);
    }
    sendHeadersIfNotSentAlready() {
        if (this._headersSent || this.disconnected) {
            return;
        }
        this.serverResponse.writeHead(this.statusCode, this.headers.headerPairs.flat());
        this._headersSent = true;
        if (!this.headers.frozen) {
            this.headers.frozen = true;
        }
        this.emit('headers');
    }
    markDisconnected() {
        if (this._disconnected)
            return;
        this._disconnected = true;
        this._closed = true;
        this._resolveDisconnect();
        this.emit('disconnect');
    }
    /**
     * Set the HTTP response status code.
     *
     * @param code - HTTP status code
     * @returns This response object for method chaining
     */
    status(code) {
        this.statusCode = code;
        return this;
    }
}
export default Response;
//# sourceMappingURL=response.js.map