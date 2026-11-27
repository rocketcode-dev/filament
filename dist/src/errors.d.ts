import { Headers } from './headers.js';
import type { InitHeader } from './types.js';
/** An HTTP failure with optional response headers. */
export declare class HttpError extends Error {
    readonly headers: Headers;
    readonly statusCode: number;
    constructor(statusCode: number, message: string, headers?: InitHeader);
}
export default HttpError;
//# sourceMappingURL=errors.d.ts.map