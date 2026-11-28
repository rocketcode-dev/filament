/**
 * Filament - A TypeScript API framework with metadata-driven middleware
 */

export {
  Application,
  RouteContext,
  createApp,
  createRouteContext
} from './application.js';

export type {
  FrameworkMeta,
  ContextMeta,
  HttpMethod,
  Middleware,
  ResponseDescription,
  ResponseHeaders,
  Request,
  RequestBodyReader,
  RequestBodyMode,
  RequestBodyEndHandler,
  AsyncRequestHandler,
  ErrorHandler,
  Finalizer,
  ResponseTransformer,
  ObservationFilters,
  ObservationPermissions,
  Observability,
  ObservabilityForStatus,
  NegativeObservability,
  NegativeObservabilityForStatus,
  ObservedInfo,
  ObservedRequestInfo,
  ObservedResponseInfo,
  ObservedTraceEntry,
  PolicyType,
  ResponseEndStatus,
  ResponseMode,
} from './types.js';

export { Response } from './response.js';
export { Headers } from './headers.js';
export { HttpError } from './errors.js';
export { contextGet } from './tools.js';

export {
  defaultObservationFilters,
  defaultObservability,
} from './observability-defaults.js';
