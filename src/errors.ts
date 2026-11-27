import { Headers } from './headers.js';
import type { InitHeader } from './types.js';

/** An HTTP failure with optional response headers. */
export class HttpError extends Error {
  readonly headers: Headers;
  readonly statusCode: number;

  constructor(statusCode: number, message: string, headers?: InitHeader) {
    super(message);
    this.name = 'HttpError';
    this.headers = new Headers('response', ...(headers ? [headers] : []));
    this.statusCode = statusCode;
  }
}

export default HttpError;
