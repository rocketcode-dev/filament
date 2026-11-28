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
import type { ContextMeta, FrameworkMeta, Request, RequestBodyEndHandler, RequestBodyMode, RequestBodyReader } from './types.js';
/**
 * Owns one upload and its cancellation, independently of middleware.
 */
export declare class RequestBody {
    private readonly incoming;
    private bodyError?;
    private bodyPromise;
    private cleanup;
    private controlsChanged;
    private readonly deadline;
    private defaultMode;
    private discardBuffered;
    readonly controller: AbortController;
    readonly failure: Promise<never>;
    readonly interruption: Promise<never>;
    private mode;
    private length;
    private limit;
    private prioritized;
    private reject;
    private resolve;
    settled: boolean;
    onStreaming: () => void;
    private started;
    private timeout;
    constructor(incoming: IncomingMessage);
    get body(): Promise<Buffer | undefined>;
    /** Observe mode assignments, including replacement of context/application. */
    bindContext<C extends ContextMeta>(context: C): C;
    configureMode(mode: RequestBodyMode, context: ContextMeta): void;
    configureLimits(limit: number, timeout: number): void;
    onContextChange(handler: () => void): void;
    validateDeclaration(): void;
    private contextPropertyChanged;
    private changeMode;
    private modeFault;
    cancel(error?: Error): void;
    prioritize(): void;
    start<T extends FrameworkMeta, C extends ContextMeta>(req: Request<T, C>, readers: RequestBodyReader<T, C>[], endHandlers: RequestBodyEndHandler<T, C>[], capture: (body: Buffer) => void): void;
    private stop;
}
//# sourceMappingURL=request-body.d.ts.map