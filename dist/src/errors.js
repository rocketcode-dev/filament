import { Headers } from './headers.js';
/** An HTTP failure with optional response headers. */
export class HttpError extends Error {
    headers;
    statusCode;
    constructor(statusCode, message, headers) {
        super(message);
        this.name = 'HttpError';
        this.headers = new Headers('response', ...(headers ? [headers] : []));
        this.statusCode = statusCode;
    }
}
export default HttpError;
//# sourceMappingURL=errors.js.map