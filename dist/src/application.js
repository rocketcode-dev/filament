import http from 'node:http';
import https from 'node:https';
import { Deadline, validateTimeout } from './deadline.js';
import { HttpError } from './errors.js';
import { defaultObservability } from './observability-defaults.js';
import { registeredPolicyName, RequestIdFactory, RequestObserver, routePolicyName, } from './observability.js';
import { RequestBody } from './request-body.js';
import { requestOrigin } from './request-origin.js';
import { Response } from './response.js';
import { matchPath, parseRequestTarget, pathToRegex } from './router.js';
import { assertJsonLike, deepMerge, normalizeByteSize, serializeJsonResponse, } from './tools.js';
import { Headers, } from './types.js';
const supportedMethods = new Set([
    'DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT',
]);
/**
 * Main Application class for Filament.
 *
 * The `Application` class is the core of the Filament framework. It manages routes,
 * middleware, error handling, and the HTTP server lifecycle.
 * Use {@link createApp} to instantiate an application.
 *
 * @template T - The application metadata type that extends FrameworkMeta
 * @template C - The mutable, request-local context type
 *
 * @example
 * ```typescript
 * // Connect typed route metadata to authentication middleware and start HTTP.
 * interface AppMeta extends FrameworkMeta {
 *   requiresAuth: boolean;
 * }
 *
 * const app = createApp<AppMeta>(
 *   {
 *     application: { maxRequestSize: '2MiB' },
 *     requiresAuth: false,
 *   },
 *   {},
 * );
 *
 * app.get('/users/:id', { requiresAuth: true }, async (req, res) => {
 *   res.json({ id: req.params.id, auth: req.endpointMeta.requiresAuth });
 * });
 *
 * const port = await app.listen(3000);
 * console.log(`Server running on port ${port}`);
 * ```
 */
export class Application {
    bodyReaders = [];
    routes = [];
    middlewares = [];
    bodyEndHandlers = [];
    errorHandlers = [];
    finalizers = [];
    transformers = [];
    defaultMeta;
    defaultContext;
    server;
    serverReady = false;
    requestIdFactory;
    activeResponses = new Map();
    closing;
    requests = new Set();
    sockets = new Set();
    constructor(defaultMeta, defaultContext) {
        this.defaultMeta = this.mergeMeta(defaultMeta);
        this.defaultContext = deepMerge(defaultContext);
    }
    /**
     * Register a route. Supports multiple paths, metadata, and a single handler.
     */
    route(method, ...pmh) {
        const paths = [];
        const metas = [];
        let handler = null;
        for (const p of pmh) {
            if (typeof p === 'string') {
                paths.push(p);
            }
            else if (typeof p === 'function') {
                if (null === handler) {
                    handler = p;
                }
                else {
                    throw new Error('Multiple handlers provided for route');
                }
            }
            else if (typeof p === 'object') {
                metas.push(p);
            }
        }
        if (!handler) {
            throw new Error('No handler provided for route');
        }
        const mergedMeta = this.mergeMeta(this.defaultMeta, ...metas);
        for (const path of paths) {
            let compiled;
            try {
                compiled = pathToRegex(path);
            }
            catch (error) {
                console.error('Fault: Invalid route path:', path, error);
                process.exit(1);
            }
            const { pattern, paramNames } = compiled;
            this.routes.push({
                method,
                path,
                pattern,
                paramNames,
                meta: mergedMeta,
                handler,
            });
        }
    }
    /**
     * Merge metadata into a new, normalized, deeply frozen object.
     */
    mergeMeta(defaultMeta, ...sources) {
        assertJsonLike(defaultMeta);
        for (const source of sources)
            assertJsonLike(source);
        // Normalise permission keys before merging so casing cannot defeat an
        // explicit override inherited from an earlier metadata layer.
        const layers = [defaultMeta, ...sources].map(source => {
            const layer = deepMerge(source);
            const observability = layer.application?.observability;
            for (const direction of ['request', 'response']) {
                const headers = observability?.[direction]?.headers;
                if (headers?.permissions) {
                    headers.permissions = Object.fromEntries(Object.entries(headers.permissions).map(([name, permission]) => [name.toLowerCase(), permission]));
                }
            }
            return layer;
        });
        const result = deepMerge(layers[0], ...layers.slice(1));
        const automatic405 = result.application.automaticMethodNotAllowed;
        if (automatic405 !== undefined && typeof automatic405 !== 'boolean') {
            throw new TypeError('automaticMethodNotAllowed must be a boolean');
        }
        result.application.automaticMethodNotAllowed ??= true;
        const mode = result.application.requestBodyMode;
        if (mode !== undefined && mode !== 'buffered' && mode !== 'streaming') {
            throw new TypeError('requestBodyMode must be buffered or streaming');
        }
        for (const name of [
            'requestBodyTimeout',
            'requestExecutionTimeout',
            'gracefulShutdownTimeout',
        ]) {
            const timeout = result.application[name];
            if (timeout !== undefined)
                validateTimeout(timeout, name);
        }
        result.application.observability = defaultObservability(result.application.observability ?? {});
        result.application.maxRequestSize = normalizeByteSize(result.application.maxRequestSize);
        return deepMerge(result, true);
    }
    // HTTP method helpers
    get(...pmh) {
        this.route('GET', ...pmh);
    }
    post(...pmh) {
        this.route('POST', ...pmh);
    }
    put(...pmh) {
        this.route('PUT', ...pmh);
    }
    patch(...pmh) {
        this.route('PATCH', ...pmh);
    }
    delete(...pmh) {
        this.route('DELETE', ...pmh);
    }
    /**
     * Register middleware
     */
    use(handler) {
        this.middlewares.push(handler);
    }
    /**
     * Register an asynchronous listener for each incoming body chunk.
     */
    onRequestBody(reader) {
        this.bodyReaders.push(reader);
    }
    /**
     * Register an asynchronous listener after all incoming body chunks.
     */
    onRequestBodyEnd(handler) {
        this.bodyEndHandlers.push(handler);
    }
    /**
     * Register error handler
     */
    onError(handler) {
        this.errorHandlers.push(handler);
    }
    /**
     * Register finalizer
     */
    onFinalize(handler) {
        this.finalizers.push(handler);
    }
    /**
     * Register response transformer
     */
    onTransform(handler) {
        this.transformers.push(handler);
    }
    /**
     * Execute middleware chain
     */
    async executeMiddlewareChain(req, res, middlewares, observer, body, onTerminal) {
        for (const [index, middleware] of middlewares.entries()) {
            if (res.closed)
                return false;
            // Each invocation owns its body-access boundary until it finishes.
            let active = true;
            const middlewareRequest = new Proxy(req, {
                get(target, property, receiver) {
                    if (property === 'body') {
                        if (active)
                            body.prioritize();
                        return body.body;
                    }
                    return Reflect.get(target, property, receiver);
                },
            });
            try {
                req.signal.throwIfAborted();
                // Retain upload errors until body access; always honor disconnects.
                const result = await Promise.race([
                    Promise.resolve().then(() => middleware(middlewareRequest)),
                    body.interruption,
                ]);
                req.signal.throwIfAborted();
                if (result) {
                    if (result.statusCode !== undefined) {
                        if (result.statusCode >= 400) {
                            console.warn('Middleware returned a failure status code');
                        }
                        onTerminal();
                        body.cancel();
                        await this.applyResponse(result, res);
                        return false;
                    }
                    await this.applyResponse(result, res);
                }
            }
            finally {
                active = false;
                observer.policyEnded('middleware', registeredPolicyName(middleware, 'middleware', index), res);
            }
            if (res.closed)
                return false;
        }
        return !res.closed;
    }
    /**
     * Apply instructions only after the coordinator accepts their owner.
     */
    async applyResponse(result, res) {
        for (const name of result.headers?.remove ?? [])
            res.headers.remove(name);
        for (const [name, value] of Object.entries(result.headers?.set ?? {})) {
            res.headers.set(name, value);
        }
        for (const [name, value] of Object.entries(result.headers?.add ?? {})) {
            res.headers.add(name, value);
        }
        const hasContent = 'body' in result || 'json' in result;
        if (result.statusCode !== undefined)
            res.statusCode = result.statusCode;
        if ('json' in result) {
            res.headers.set('Content-Type', 'application/json');
            res.body = serializeJsonResponse(result.json);
        }
        else if (result.body !== undefined) {
            res.body = result.body;
        }
        if (result.statusCode === undefined) {
            if (hasContent)
                console.warn('Response content requires a status code');
            return;
        }
        await res.end();
    }
    /**
     * Execute error handlers
     */
    async executeErrorHandlers(err, req, res, observer) {
        const responseHasEscaped = () => res.disconnected || res.committed || res.headers.frozen;
        const logLateError = (error) => {
            console.error('Error after response started:', error);
            res.destroy();
        };
        const defaultHandler = async (error) => {
            try {
                // Once headers have escaped, the status and body can no longer be
                // replaced. Abort incomplete delivery and log the failure.
                if (responseHasEscaped()) {
                    logLateError(error);
                    return;
                }
                const statusCode = error instanceof HttpError ? error.statusCode : 500;
                const message = statusCode < 500
                    ? error.message
                    : 'Internal Server Error';
                if (error instanceof HttpError && error.response) {
                    await this.applyResponse({
                        ...error.response, statusCode,
                    }, res);
                    return;
                }
                res.status(statusCode);
                if (error instanceof HttpError) {
                    res.headers.addMany(error.headers.headerPairs.map(pair => [pair[0], pair[1]]));
                }
                res.headers.set('Content-Type', 'application/json');
                res.body = JSON.stringify({ error: message });
                await res.end();
            }
            finally {
                observer.policyEnded('error', 'default', res);
            }
        };
        const warnError = (error) => {
            if (!(error instanceof HttpError))
                return;
            if (error.statusCode < 400) {
                console.warn('HttpError thrown with a success status code');
            }
            const result = error.response;
            if (result && result.statusCode === undefined &&
                ('body' in result || 'json' in result)) {
                console.warn('Response content requires a status code');
            }
        };
        let currentError = err;
        warnError(currentError);
        if (responseHasEscaped()) {
            logLateError(currentError);
            return;
        }
        for (const [index, handler] of this.errorHandlers.entries()) {
            let replacementThrown = false;
            try {
                await handler(currentError, req, res);
            }
            catch (caught) {
                currentError = caught instanceof Error
                    ? caught
                    : new Error(String(caught));
                warnError(currentError);
                replacementThrown = true;
            }
            finally {
                observer.policyEnded('error', registeredPolicyName(handler, 'error', index), res);
            }
            if (responseHasEscaped()) {
                if (replacementThrown) {
                    logLateError(currentError);
                }
                return;
            }
            // A returned, closed response handles the error. A thrown replacement
            // continues through the chain while a buffered response is uncommitted.
            if (res.closed && !replacementThrown)
                return;
        }
        await defaultHandler(currentError);
    }
    /**
     * Execute response transformers
     */
    async executeTransformers(req, res, observer) {
        for (const [index, transformer] of this.transformers.entries()) {
            if (res.committed) {
                break;
            }
            try {
                await transformer(req, res);
            }
            finally {
                observer.policyEnded('transformer', registeredPolicyName(transformer, 'transformer', index), res);
            }
        }
    }
    /**
     * Execute finalizers
     */
    async executeFinalizers(req, res) {
        for (const finalizer of this.finalizers) {
            try {
                await finalizer(req, res);
            }
            catch (err) {
                console.error('Error in finalizer:', err);
                // Finalizers should not block response
            }
        }
    }
    /**
     * Handle incoming HTTP request
     */
    async handleRequest(nodeReq, nodeRes) {
        const startTime = Date.now();
        const body = new RequestBody(nodeReq);
        let handlingError = false;
        let middlewareResponded = false;
        const method = (nodeReq.method || 'GET').toUpperCase();
        let path = nodeReq.url?.split('?', 1)[0] || '/';
        const query = Object.create(null);
        let requestTargetError;
        let parsedUrl;
        try {
            const url = parsedUrl = parseRequestTarget(nodeReq.url || '/');
            path = url.pathname;
            // Parse query parameters
            url.searchParams.forEach((value, key) => {
                if (Object.hasOwn(query, key)) {
                    const existing = query[key];
                    if (Array.isArray(existing)) {
                        existing.push(value);
                    }
                    else {
                        query[key] = [existing, value];
                    }
                }
                else {
                    query[key] = value;
                }
            });
        }
        catch {
            requestTargetError = new HttpError(400, 'Bad Request');
        }
        // Parse headers
        const headers = {};
        Object.entries(nodeReq.headers).forEach(([key, value]) => {
            if (value !== undefined) {
                headers[key] = value;
            }
        });
        // Create a base request before routing so routing failures can use the
        // standard error and finalizer flow.
        let context = body.bindContext(deepMerge(this.defaultContext));
        let updateControls = () => { };
        const req = {
            get body() {
                body.prioritize();
                return body.body;
            },
            signal: body.controller.signal,
            method,
            path,
            params: {},
            query,
            headers: new Headers('request', headers),
            get context() { return context; },
            set context(value) {
                context = body.bindContext(value);
                updateControls();
            },
            endpointMeta: this.defaultMeta,
            _startTime: startTime,
        };
        // Create response object
        const res = new Response(nodeRes, {
            hasTransformers: !!this.transformers.length,
            omitBody: method === 'HEAD',
            signal: req.signal,
            beforeSend: () => {
                if (handlingError || res.disconnected || middlewareResponded)
                    return;
                if (res.statusCode >= 400) {
                    closeUploadConnection();
                    return;
                }
                if (req.signal.aborted) {
                    return Promise.reject(req.signal.reason);
                }
                if (!body.settled)
                    return body.body;
            },
        });
        const observer = new RequestObserver(req, this.requestIdFactory, startTime);
        body.onStreaming = () => { delete observer.observed.requestInfo?.body; };
        /* The execution clock starts at body settlement and ends at headers. Its
         * failure races policies and flushes a response if a policy stalls. */
        let executionTimeout = 30_000;
        let executionStarted = false;
        let executionExpired = false;
        let finished = false;
        let rejectExecution;
        const executionFailure = new Promise((_resolve, reject) => {
            rejectExecution = reject;
        });
        void executionFailure.catch(() => { });
        const executionDeadline = new Deadline(() => {
            executionExpired = true;
            const error = new HttpError(503, 'Request execution deadline exceeded');
            console.error('Request execution deadline exceeded:', error);
            handlingError = true;
            body.cancel(error);
            rejectExecution(error);
            if (nodeRes.headersSent || res.disconnected)
                return;
            try {
                res.status(503);
                res.headers.set('Content-Type', 'application/json');
                res.body = JSON.stringify({ error: 'Service Unavailable' });
                void res.end().then(() => res.commit()).catch(() => res.destroy());
            }
            catch {
                res.destroy();
            }
        });
        const startExecution = () => {
            if (finished || executionStarted || nodeRes.headersSent ||
                res.disconnected)
                return;
            executionStarted = true;
            executionDeadline.start(executionTimeout);
        };
        void body.body.then(startExecution, startExecution);
        res.once('headers', () => executionDeadline.stop());
        res.onDisconnect(() => executionDeadline.stop());
        updateControls = () => {
            const defaults = req.endpointMeta.application;
            const overrides = req.context.application;
            try {
                body.configureLimits(normalizeByteSize(overrides?.maxRequestSize ?? defaults.maxRequestSize), validateTimeout(overrides?.requestBodyTimeout ??
                    defaults.requestBodyTimeout ?? 30_000, 'requestBodyTimeout'));
                executionTimeout = validateTimeout(overrides?.requestExecutionTimeout ??
                    defaults.requestExecutionTimeout ?? 30_000, 'requestExecutionTimeout');
                executionDeadline.update(executionTimeout);
            }
            catch (error) {
                if (!(error instanceof HttpError)) {
                    console.error('Invalid request controls:', error);
                }
                throw error;
            }
        };
        body.onContextChange(updateControls);
        this.activeResponses.set(res, () => {
            body.cancel(new HttpError(503, 'Server shutting down'));
            res.destroy();
        });
        const closeUploadConnection = () => {
            if (nodeReq.complete)
                return;
            nodeRes.shouldKeepAlive = false;
            if (!res.headers.frozen)
                res.headers.set('Connection', 'close');
            // Node closes non-keep-alive connections after flushing the response.
        };
        res.once('end', () => {
            if (!body.settled && !nodeReq.complete) {
                body.cancel();
                closeUploadConnection();
            }
        });
        res.onDisconnect(() => body.cancel());
        try {
            if (requestTargetError)
                throw requestTargetError;
            let matchedRoute;
            let params = {};
            // Explicit HEAD registrations take priority over GET fallback routes.
            for (const candidate of method === 'HEAD' ? ['HEAD', 'GET'] : [method]) {
                for (const route of this.routes) {
                    if (route.method !== candidate)
                        continue;
                    const match = matchPath(path, route.pattern, route.paramNames);
                    if (match) {
                        matchedRoute = route;
                        params = match.params;
                        break;
                    }
                }
                if (matchedRoute)
                    break;
            }
            if (!matchedRoute) {
                if (this.defaultMeta.application.automaticMethodNotAllowed &&
                    (supportedMethods.has(method) ||
                        this.routes.some(route => route.method === method))) {
                    const allowed = new Set();
                    for (const route of this.routes) {
                        if (route.pattern.test(path)) {
                            allowed.add(route.method);
                            if (route.method === 'GET')
                                allowed.add('HEAD');
                        }
                    }
                    if (allowed.size) {
                        throw new HttpError(405, 'Method Not Allowed', {
                            Allow: [...allowed].sort().join(', '),
                        });
                    }
                }
                throw new HttpError(404, 'Not Found');
            }
            req.params = params;
            req.endpointMeta = matchedRoute.meta;
            updateControls();
            body.configureMode(matchedRoute.meta.application.requestBodyMode ?? 'buffered', req.context);
            observer.configure(matchedRoute.meta.application.observability, requestOrigin(nodeReq, matchedRoute.meta.application.observability?.trustedProxies), parsedUrl?.search ?? '', res);
            observer.finishSystem(res);
            // Start middleware before ingestion so synchronous control overrides
            // apply even when Node already has the complete upload available.
            const middleware = this.executeMiddlewareChain(req, res, this.middlewares, observer, body, () => {
                middlewareResponded = true;
                closeUploadConnection();
            });
            await Promise.resolve().then(() => body.start(req, this.bodyReaders, this.bodyEndHandlers, value => observer.captureRequestBody(value)));
            const shouldContinue = await middleware;
            if (shouldContinue && !res.closed) {
                try {
                    body.validateDeclaration();
                    body.prioritize();
                    req.signal.throwIfAborted();
                    await Promise.race([
                        matchedRoute.handler(req, res), body.failure, body.interruption,
                        executionFailure,
                    ]);
                    await body.body;
                }
                finally {
                    observer.policyEnded('route', routePolicyName(matchedRoute.handler, method, matchedRoute.path), res);
                }
                // The application owns the route boundary: it supplies an implicit end
                // when needed, transforms buffered route responses, and commits them.
                // Responses closed by middleware never reach this block.
                await res.end();
                if (!res.disconnected && !res.streaming && !res.committed) {
                    await Promise.race([
                        this.executeTransformers(req, res, observer), executionFailure,
                        body.interruption,
                    ]);
                }
            }
            // make sure the response is over.
            await res.commit();
        }
        catch (caught) {
            handlingError = true;
            const bodyFailed = req.signal.aborted;
            body.cancel(caught instanceof Error ? caught : new Error(String(caught)));
            closeUploadConnection();
            if (!observer.isConfigured) {
                observer.configure(this.defaultMeta.application.observability, requestOrigin(nodeReq, this.defaultMeta.application.observability?.trustedProxies), parsedUrl?.search ?? '', res);
            }
            observer.finishSystem(res);
            const err = caught instanceof URIError
                ? new HttpError(400, 'Bad Request')
                : caught instanceof Error
                    ? caught
                    : new Error(String(caught));
            if (!(bodyFailed && res.closed)) {
                await Promise.race([
                    this.executeErrorHandlers(err, req, res, observer), executionFailure,
                ]).catch(error => {
                    if (!executionExpired)
                        throw error;
                });
            }
        }
        finally {
            handlingError = true;
            if (!body.settled)
                body.cancel();
            closeUploadConnection();
            // Finalization starts by closing and committing the response. Finalizers
            // still always run, including when native response completion fails.
            try {
                await res.end();
                await res.commit();
            }
            finally {
                try {
                    observer.prepareForFinalizers(res);
                    await this.executeFinalizers(req, res);
                }
                finally {
                    finished = true;
                    executionDeadline.stop();
                    this.activeResponses.delete(res);
                }
            }
        }
    }
    async listen(protocol, ip, port, options) {
        if (this.server) {
            console.error('Fault: Application.listen() called while already active');
            process.exit(1);
        }
        const parameters = [protocol, ip, port, options];
        if (typeof protocol === 'number') {
            parameters.unshift('http');
        }
        if (typeof parameters[1] !== 'string' && parameters[1] !== undefined) {
            parameters.splice(1, 0, undefined);
        }
        parameters[3] ??= {};
        protocol = parameters[0];
        ip = parameters[1];
        port = parameters[2];
        switch (protocol) {
            case 'http':
                options = parameters[3];
                break;
            case 'https':
                options = parameters[3];
                break;
        }
        // One identifier namespace is shared by every request for this
        // application's server lifetime, including a close/listen cycle.
        this.requestIdFactory ??= new RequestIdFactory(process.env.POD_NAME);
        return new Promise((resolve, reject) => {
            const listener = (req, res) => {
                if (this.closing) {
                    res.writeHead(503, { Connection: 'close' });
                    res.end();
                    return;
                }
                const request = this.handleRequest(req, res).catch((err) => {
                    console.error('Unhandled error in request handler:', err);
                    if (!res.headersSent) {
                        res.statusCode = 500;
                        res.end(JSON.stringify({ error: 'Internal Server Error' }));
                    }
                    else {
                        res.destroy();
                    }
                });
                this.requests.add(request);
                void request.then(() => this.requests.delete(request));
            };
            let server;
            switch (protocol) {
                case 'http':
                    server = http.createServer(options, listener);
                    break;
                case 'https':
                    server = https.createServer(options, listener);
                    break;
            }
            server.on('connection', socket => {
                this.sockets.add(socket);
                socket.once('close', () => this.sockets.delete(socket));
            });
            server.on('error', (err) => {
                if (!server.listening && this.server === server) {
                    this.server = undefined;
                }
                if (err.code === 'EADDRINUSE') {
                    reject(new Error(`Port ${port} is already in use`));
                }
                else if (err.code === 'EACCES') {
                    reject(new Error(`Permission denied: cannot listen on port ${port}`));
                }
                else {
                    reject(new Error(`Failed to start server on port ${port}: ${err.message}`));
                }
            });
            const listenListener = () => {
                if (this.server === server)
                    this.serverReady = true;
                const address = server.address();
                if (address) {
                    if (typeof address === 'string') {
                        resolve(parseInt(address.split(':').pop()));
                    }
                    else {
                        resolve(address.port);
                    }
                }
                else {
                    reject(new Error('Failed to get server port'));
                }
            };
            this.server = server;
            this.serverReady = false;
            try {
                if (ip) {
                    server.listen(port, ip, listenListener);
                }
                else {
                    server.listen(port, listenListener);
                }
            }
            catch (error) {
                this.server = undefined;
                reject(error);
            }
        });
    }
    /**
     * Stop the server
     */
    close() {
        if (this.closing)
            return this.closing;
        const server = this.server;
        if (!server)
            return Promise.resolve();
        const controls = this.defaultMeta.application;
        const timeout = controls.gracefulShutdownTimeout ??
            (controls.requestBodyTimeout ?? 30_000) +
                (controls.requestExecutionTimeout ?? 30_000);
        console.info('Closing server; shutdown deadline:', new Date(Date.now() + timeout).toISOString());
        /* Stop admission immediately, then wait for sockets and finalisers. Force
         * cancellation at the deadline even when application work ignores abort. */
        let resolveClose;
        let rejectClose;
        const closing = new Promise((resolve, reject) => {
            resolveClose = resolve;
            rejectClose = reject;
        });
        this.closing = closing;
        let finished = false;
        const finish = (error) => {
            if (finished)
                return;
            finished = true;
            deadline.stop();
            server.off('error', failedStart);
            if (this.server === server) {
                this.server = undefined;
                this.serverReady = false;
            }
            if (this.closing === closing)
                this.closing = undefined;
            if (error)
                rejectClose(error);
            else
                resolveClose();
        };
        const deadline = new Deadline(() => {
            for (const cancel of this.activeResponses.values()) {
                try {
                    cancel();
                }
                catch (error) {
                    console.error('Error canceling request during shutdown:', error);
                }
            }
            for (const socket of this.sockets)
                socket.destroy();
            finish();
        }, true);
        const failedStart = () => finish();
        server.once('error', failedStart);
        const pending = [...this.requests];
        const stopListening = () => {
            server.close(error => {
                if (error)
                    finish(error);
                else
                    void Promise.allSettled(pending).then(() => finish());
            });
            server.closeIdleConnections();
        };
        deadline.start(timeout);
        if (this.serverReady)
            stopListening();
        else
            server.once('listening', stopListening);
        return closing;
    }
}
/**
 * Factory function to create a new Filament application.
 *
 * Creates an Application instance with the specified metadata type and default
 * metadata values. The metadata type extends {@link FrameworkMeta} and defines
 * the shape of metadata available to all route handlers and middleware.
 *
 * @template T - The application metadata type that extends FrameworkMeta
 * @template C - The mutable, request-local context type
 * @param defaultMeta - Default metadata object shared across all routes.
 *                      Route-specific metadata merges with these defaults.
 * @param defaultContext - Baseline context cloned for each request.
 * @returns A new Application instance with the specified metadata type
 *
 * @example
 * ```typescript
 * // Supply complete policy defaults when creating a typed application.
 * interface AppMeta extends FrameworkMeta {
 *   requiresAuth: boolean;
 *   rateLimit: number;
 * }
 *
 * interface AppContext extends ContextMeta {
 *   requestId: string;
 * }
 *
 * const app = createApp<AppMeta, AppContext>(
 *   {
 *     application: { maxRequestSize: '2MiB' },
 *     requiresAuth: false,
 *     rateLimit: 100,
 *   },
 *   { requestId: '' },
 * );
 *
 * app.get('/public', {}, async (req, res) => {
 *   res.json({ auth: req.endpointMeta.requiresAuth });
 * });
 * ```
 */
export function createApp(defaultMeta, defaultContext) {
    return new Application(defaultMeta, defaultContext);
}
export class RouteContext {
    app;
    bases;
    metas;
    constructor(app, ...basesAndMetas) {
        this.app = app;
        this.bases = [];
        this.metas = [];
        for (const item of basesAndMetas) {
            if (typeof item === 'string') {
                this.bases.push(item);
            }
            else if (typeof item === 'object') {
                this.metas.push(item);
            }
        }
        if (this.bases.length === 0) {
            this.bases.push('');
        }
    }
    route(method, ...pmh) {
        const paths = [];
        const metas = Array.from(this.metas);
        let handler = null;
        for (const item of pmh) {
            if (typeof item === 'string') {
                for (const base of this.bases) {
                    const fullPath = `${base}${item}`;
                    paths.push(fullPath);
                }
            }
            else if (typeof item === 'function') {
                if (handler) {
                    throw new Error('Multiple handlers provided for route');
                }
                handler = item;
            }
            else if (typeof item === 'object') {
                metas.push(item);
            }
        }
        if (null === handler) {
            throw new Error('No handler provided for route');
        }
        for (const m of Array.isArray(method) ? method : [method]) {
            this.app.route(m, ...paths, ...metas, handler);
        }
    }
    // HTTP method helpers
    get(...pmh) {
        this.route('GET', ...pmh);
    }
    post(...pmh) {
        this.route('POST', ...pmh);
    }
    put(...pmh) {
        this.route('PUT', ...pmh);
    }
    patch(...pmh) {
        this.route('PATCH', ...pmh);
    }
    delete(...pmh) {
        this.route('DELETE', ...pmh);
    }
}
export function createRouteContext(app, ...basesAndMetas) {
    return new RouteContext(app, ...basesAndMetas);
}
//# sourceMappingURL=application.js.map