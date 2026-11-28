import { Headers } from './headers.js';
import type { InitHeader, ResponseDescription } from './types.js';

/**
 * An HTTP failure with optional response instructions.
 */
export class HttpError extends Error {
  readonly headers: Headers;
  readonly response?: ResponseDescription;
  readonly statusCode: number;

  constructor(statusCode: number, message: string, headers?: InitHeader);
  constructor(response: ResponseDescription);
  constructor(
    statusOrResponse: number | ResponseDescription,
    message = '',
    headers?: InitHeader,
  ) {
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
