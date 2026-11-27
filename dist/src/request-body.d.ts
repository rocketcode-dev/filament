import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage } from 'node:http';
import type { Response } from './response.js';
import type { ContextMeta, FrameworkMeta, Request, RequestBodyReader } from './types.js';
/** Owns one upload and its cancellation, independently of middleware. */
export declare class RequestBody {
    private readonly incoming;
    readonly body: Promise<Buffer>;
    private cleanup;
    readonly controller: AbortController;
    readonly failure: Promise<never>;
    readonly readerContext: AsyncLocalStorage<boolean>;
    readerResponded: boolean;
    private reject;
    private resolve;
    settled: boolean;
    constructor(incoming: IncomingMessage);
    cancel(error?: Error): void;
    start<T extends FrameworkMeta, C extends ContextMeta>(req: Request<T, C>, res: Response, readers: RequestBodyReader<T, C>[], limit: number, timeout: number, capture: (body: Buffer) => void): void;
}
//# sourceMappingURL=request-body.d.ts.map