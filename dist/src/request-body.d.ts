import type { IncomingMessage } from 'node:http';
import type { ContextMeta, FrameworkMeta, Request, RequestBodyEndHandler, RequestBodyReader } from './types.js';
/** Owns one upload and its cancellation, independently of middleware. */
export declare class RequestBody {
    private readonly incoming;
    readonly body: Promise<Buffer>;
    private bodyError?;
    private cleanup;
    readonly controller: AbortController;
    readonly failure: Promise<never>;
    readonly interruption: Promise<never>;
    private prioritized;
    private reject;
    private resolve;
    settled: boolean;
    constructor(incoming: IncomingMessage);
    cancel(error?: Error): void;
    prioritize(): void;
    start<T extends FrameworkMeta, C extends ContextMeta>(req: Request<T, C>, readers: RequestBodyReader<T, C>[], endHandlers: RequestBodyEndHandler<T, C>[], limit: number, timeout: number, capture: (body: Buffer) => void): void;
    private stop;
}
//# sourceMappingURL=request-body.d.ts.map