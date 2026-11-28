/**
 * Core type definitions for the Filament framework
 */
import Headers from "./headers.js";
import Response from './response.js';
interface BooleanObservabilityForStatus<B> {
    /** Included by default when observability is enabled. */
    origin?: B;
    /** Included by default when observability is enabled. */
    method?: B;
    /** Included by default when observability is enabled. */
    path?: B;
    /** Included by default when observability is enabled. */
    search?: B;
    /** Included by default when observability is enabled. */
    statusCode?: B;
    /** Excluded by default. */
    trace?: B;
    /** Excluded by default. */
    statusText?: B;
    /** Included by default when observability is enabled. */
    requestHeaders?: B;
    /** Excluded by default. */
    requestBody?: B;
    /** Included by default when observability is enabled. */
    responseHeaders?: B;
    /** Excluded by default. */
    responseBody?: B;
}
export type ObservabilityForStatus = BooleanObservabilityForStatus<boolean>;
/**
 * Field restrictions for ContextMeta.application.observability outcomes.
 * Only false is accepted: request context can disable fields, not enable them.
 */
export type NegativeObservabilityForStatus = BooleanObservabilityForStatus<false>;
/**
 * Indicates what type of policy introduced this latency. `system` is the time
 * between receiving the headers of the request and starting the first
 * middleware or error policy.
 */
export type PolicyType = 'system' | 'middleware' | 'route' | 'transformer' | 'error' | 'finalizer';
/**
 * Indicates the status of the transaction at the time the policy ended.
 * - `new` means the response hasn't been created yet
 * - `open` means headers and status code can still change
 * - `headers` means the headers have been sent and can no longer be changed.
 *    This is only possible in streaming mode.
 * - `closed` means the response is closed and middlewares and routes can no
 *    longer operate. In streaming mode, it is also no longer possible to send
 *    body data and transformers are also excluded. In buffered mode, the body
 *    and headers can still be changed by the transformers.
 * - `committed` means the response is out and nothing can change.
 */
export type ResponseEndStatus = 'new' | 'open' | 'headers' | 'closed' | 'committed';
/**
 * How the response data is handled. In streaming mode, response data chunks go
 * out as soon as they are sent and they are never stored. In buffered mode,
 * the data is held until the transforms are complete, then it all goes out as
 * a unit.
 */
export type ResponseMode = 'buffered' | 'streaming';
export type RequestBodyMode = 'buffered' | 'streaming';
export interface ObservedTraceEntry {
    type: PolicyType;
    /**
     * A registered function name when available, otherwise a stable lifecycle
     * label such as `middleware[0]` or `GET /users/:id`.
     */
    name?: string;
    endTime: number;
    endStatus: ResponseEndStatus;
    mode?: ResponseMode;
}
export interface ObservedRequestInfo {
    /** Client IP resolved through trusted proxies, otherwise the socket peer. */
    origin?: string;
    /** Direct socket peer; included and pruned together with origin. */
    peerAddress?: string;
    /** Trust describes attribution, not a guarantee of address accuracy. */
    originSource?: 'socket' | 'untrusted' | 'trusted' | 'invalid';
    method?: HttpMethod;
    path?: string;
    search?: string;
    headers?: Record<string, string | string[]>;
    body?: string;
}
export interface ObservedResponseInfo {
    statusCode?: number;
    statusText?: string;
    headers?: Record<string, string | string[]>;
    body?: string;
}
export interface ObservedInfo {
    /** Globally sortable transaction ID. */
    requestId: string;
    /** Time the transaction started, expressed as millis since the epoch */
    startTime: number;
    requestInfo?: ObservedRequestInfo;
    responseInfo?: ObservedResponseInfo;
    trace?: ObservedTraceEntry[];
}
/**
 * A named permission overrides the fallback for unspecified names.
 */
export interface ObservationPermissions<P = 'allow' | 'deny'> {
    default?: P;
    permissions?: Record<string, P>;
}
/**
 * Header names are case-insensitive; cookie and query names are case-sensitive.
 */
export interface ObservationFilters<P = 'allow' | 'deny'> {
    headers?: ObservationPermissions<P>;
    cookies?: ObservationPermissions<P>;
    /** Query parameter permissions, used for request search only. */
    search?: ObservationPermissions<P>;
}
export interface Observability {
    /** Exact IP addresses or CIDR ranges; defaults to no trusted proxies. */
    trustedProxies?: string[];
    request?: ObservationFilters;
    response?: ObservationFilters;
    /** Defaults to false. */
    enabled?: boolean;
    /** Uses the documented per-field defaults when omitted. */
    success?: ObservabilityForStatus;
    /** Defaults to the effective success settings. */
    failure?: ObservabilityForStatus;
    /** Settings for an exact HTTP status code override its outcome settings. */
    [statusCode: number]: ObservabilityForStatus | undefined;
}
/**
 * Request-local restrictions for ContextMeta.application.observability.
 * Middleware can progressively disable observability features permitted by
 * endpoint metadata; these settings cannot enable collection or grant access.
 *
 * Set enabled to false to stop further collection and remove collected details.
 * Set outcome fields to false to suppress them, or deny named headers, cookies,
 * and query parameters through request and response filters. Success settings
 * also apply to failures; failure and exact-status restrictions add to them.
 * Keep earlier restrictions when updating context so later policies only
 * tighten what earlier policies allowed.
 */
export interface NegativeObservability {
    request?: ObservationFilters<'deny'>;
    response?: ObservationFilters<'deny'>;
    /** Setting this to false stops all further collection for the request. */
    enabled?: false;
    success?: NegativeObservabilityForStatus;
    failure?: NegativeObservabilityForStatus;
    [statusCode: number]: NegativeObservabilityForStatus | undefined;
}
/**
 * Base interface for context metadata. Extend this interface to add custom
 * metadata that will be available on request handlers.
 *
 * @example
 * ```typescript
 * // Declare a typed request-local flag for middleware and handlers.
 * interface MyContext extends ContextMeta {
 *  includeWidget: true
 * }
 * ```
 */
export interface ContextMeta {
    application?: {
        /**
         * Streaming discards retained upload data and resolves body as undefined.
         * Reverting to buffered is a logged fault, including after completion.
         */
        requestBodyMode?: RequestBodyMode;
        /** Request-local upload byte limit, overriding endpoint metadata. */
        maxRequestSize?: number | string;
        /** Total upload/reader deadline from upload start, in milliseconds. */
        requestBodyTimeout?: number;
        /** Deadline from body completion to response headers, in milliseconds. */
        requestExecutionTimeout?: number;
        /**
         * This can be used to disable observability as the request progresses
         */
        observability?: NegativeObservability;
        observed?: ObservedInfo;
    };
}
/**
 * Base interface for application metadata. Extend this interface to add custom
 * metadata that will be available on request handlers.
 *
 * @example
 * ```typescript
 * // Declare the authentication policy fields carried by endpoint metadata.
 * interface AppMeta extends FrameworkMeta {
 *   requiresAuth: boolean;
 *   roles: string[];
 * }
 * ```
 */
export interface FrameworkMeta {
    /** @internal Reserved for framework use */
    _internal?: unknown;
    /** Framework-level behavior shared by endpoint metadata. */
    application: {
        /**
         * Application-wide automatic 405/Allow responses; defaults to true.
         * False preserves 404 for methods without a matching route.
         */
        automaticMethodNotAllowed?: boolean;
        /** Initial upload mode, overridden by request context when present. */
        requestBodyMode?: RequestBodyMode;
        /**
         * Maximum request body size in either mode, as bytes or a byte-size string.
         */
        maxRequestSize: number | string;
        /**
         * Total upload and reader deadline in milliseconds; defaults to 30000.
         */
        requestBodyTimeout?: number;
        /** Body completion to response headers, in milliseconds; default 30000. */
        requestExecutionTimeout?: number;
        /**
         * Server shutdown allowance; defaults to the application's upload plus
         * execution timeout. Route and request overrides do not change shutdown.
         */
        gracefulShutdownTimeout?: number;
        /**
         * Information about the observability of an endpoint.
         */
        observability?: Observability;
    };
}
export { Headers };
/**
 * Supported HTTP methods for route handling
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD';
export type InitHeader = Record<string, string | string[]> | [
    string,
    string | string[]
];
/**
 * Incoming HTTP request object passed to handlers and middleware.
 *
 * @template T - The application metadata type that extends FrameworkMeta
 * @template C - The mutable, request-local context type
 *
 * @example
 * ```typescript
 * // Read route parameters, query values, and the completed upload in a handler.
 * app.get('/users/:id', {}, async (req, res) => {
 *   console.log(req.params.id, req.query, await req.body);
 * });
 * ```
 */
export interface Request<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> {
    /** The HTTP method of the request */
    method: HttpMethod;
    /** The request path without query string */
    path: string;
    /** Path parameters extracted from the route pattern */
    params: Record<string, string>;
    /** Query string parameters */
    query: Record<string, string | string[]>;
    /** HTTP request headers */
    headers: Headers;
    /**
     * Shared eager read. First access yields middleware priority to readers,
     * even when the promise is saved without awaiting it. Resolves after EOF and
     * all readers/end handlers: a Buffer in buffered mode, otherwise undefined.
     */
    readonly body: Promise<Buffer | undefined>;
    /** Aborted on prioritised body failure, early completion, or disconnect. */
    readonly signal: AbortSignal;
    /** Endpoint-specific metadata merged with default metadata */
    endpointMeta: Readonly<T>;
    /**
     * Context object for storing data during request processing. This is mutable
     * and can be used by middleware and handlers to pass information along the
     * processing chain.
     */
    context: C;
    /** @internal Request start timestamp in milliseconds */
    _startTime?: number;
}
/**
 * Header changes are applied in remove, set, add order.
 */
export interface ResponseHeaders {
    remove?: string[];
    set?: Record<string, string | string[]>;
    add?: Record<string, string | string[]>;
}
/**
 * A response instruction; statusCode makes middleware results terminal.
 */
export type ResponseDescription = {
    headers?: ResponseHeaders;
    statusCode?: number;
} & ({
    body?: Buffer | string;
    json?: never;
} | {
    body?: never;
    json?: unknown;
});
/**
 * Middleware returns instructions; it never owns the response object.
 */
export type Middleware<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> = (req: Request<T, C>) => void | ResponseDescription | Promise<void | ResponseDescription>;
/**
 * Request handler function type for routes.
 *
 * @template T - The application metadata type
 * @template C - The request context type
 * @param req - The incoming request object
 * @param res - The response object
 *
 * @example
 * ```typescript
 * // Use typed endpoint policy in a handler before producing its response.
 * const handler: AsyncRequestHandler<AppMeta> = async (req, res) => {
 *   if (req.endpointMeta.requiresAuth) {
 *     // check auth
 *   }
 * };
 * ```
 */
export type AsyncRequestHandler<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> = (req: Request<T, C>, res: Response) => void | Promise<void>;
/**
 * An ordered chunk listener. Filament owns consumption and buffering.
 * Readers run before authentication may complete. Do not mutate chunks,
 * await req.body, or access the response from a reader.
 * A rejection stops the upload; body-access priority controls the error flow.
 */
export type RequestBodyReader<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> = (chunk: Buffer, req: Request<T, C>) => Promise<void>;
/**
 * An ordered EOF listener, called after all body readers, even for empty
 * bodies. Completion is part of req.body and the upload deadline. Throw to
 * reject the body. Do not await req.body here.
 * Like body readers, listeners may run before authentication completes.
 */
export type RequestBodyEndHandler<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> = (req: Request<T, C>) => Promise<void>;
/**
 * Error handler function type for handling exceptions in request processing.
 * Returning with an open response advances to the next registered error
 * handler; closing it marks the error as handled.
 *
 * @template T - The application metadata type
 * @template C - The request context type
 * @param err - The error that was thrown
 * @param req - The incoming request object
 * @param res - The response object
 *
 * @example
 * ```typescript
 * // Map validation failures to HTTP 400 and other errors to a server error.
 * app.onError(async (err, req, res) => {
 *   if (err instanceof ValidationError) {
 *     res.status(400).json({ error: err.message });
 *   } else {
 *     res.status(500).json({ error: 'Internal Server Error' });
 *   }
 * });
 * ```
 */
export type ErrorHandler<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> = (err: Error, req: Request<T, C>, res: Response) => void | Promise<void>;
/**
 * Finalizer function type for cleanup operations after response is sent.
 * These run regardless of success or error and should not throw.
 *
 * @template T - The application metadata type
 * @template C - The request context type
 * @param req - The request object
 * @param res - The response object
 *
 * @example
 * ```typescript
 * // Log the completed request after its final response status is known.
 * app.onFinalize(async (req, res) => {
 *   console.log(`${req.method} ${req.path} - ${res.statusCode}`);
 * });
 * ```
 */
export type Finalizer<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> = (req: Request<T, C>, res: Response) => void | Promise<void>;
/**
 * Response transformer function type for modifying buffered route responses
 * after the handler completes and before commit. Middleware-produced,
 * streaming, and error-flow responses bypass transformers.
 *
 * @template T - The application metadata type
 * @template C - The request context type
 * @param req - The request object
 * @param res - The response object
 *
 * @example
 * ```typescript
 * // Add a timing header before the buffered response is committed.
 * app.onTransform(async (req, res) => {
 *   // Add timing header
 *   const duration = Date.now() - req._startTime!;
 *   res.headers.set('X-Duration-Ms', duration.toString());
 * });
 * ```
 */
export type ResponseTransformer<T extends FrameworkMeta = FrameworkMeta, C extends ContextMeta = ContextMeta> = (req: Request<T, C>, res: Response) => void | Promise<void>;
/**
 * Internal route definition used by the application.
 * @internal
 */
export interface Route<T extends FrameworkMeta, C extends ContextMeta = ContextMeta> {
    /** HTTP method */
    method: HttpMethod;
    /** Original path pattern */
    path: string;
    /** Compiled regular expression for matching */
    pattern: RegExp;
    /** Extracted parameter names from the path */
    paramNames: string[];
    /** Merged metadata for this route */
    meta: T;
    /** Route handler function */
    handler: AsyncRequestHandler<T, C>;
}
export declare const __type_module__ = true;
//# sourceMappingURL=types.d.ts.map