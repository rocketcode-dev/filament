import { Headers } from './headers.js';
/**
 * An HTTP failure with optional response instructions.
 */
export class HttpError extends Error {
    headers;
    response;
    statusCode;
    constructor(statusOrResponse, message = '', headers) {
        super(message);
        this.name = 'HttpError';
        this.headers = new Headers('response', ...(headers ? [headers] : []));
        this.statusCode = typeof statusOrResponse === 'number'
            ? statusOrResponse
            : statusOrResponse.statusCode ?? 500;
        if (typeof statusOrResponse === 'object') {
            this.response = statusOrResponse;
        }
    }
}
export default HttpError;
//# sourceMappingURL=errors.js.map