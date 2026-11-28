import { Headers } from './headers.js';
import type { InitHeader, ResponseDescription } from './types.js';
/**
 * An HTTP failure with optional response instructions.
 */
export declare class HttpError extends Error {
    readonly headers: Headers;
    readonly response?: ResponseDescription;
    readonly statusCode: number;
    constructor(statusCode: number, message: string, headers?: InitHeader);
    constructor(response: ResponseDescription);
}
export default HttpError;
//# sourceMappingURL=errors.d.ts.map