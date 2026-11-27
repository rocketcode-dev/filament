import type { ObservationFilters, Observability } from './types.js';
/**
 * Default header, cookie, and query permissions for telemetry.
 * Unknown headers/cookies are denied; unknown query parameters are allowed.
 * Explicit denials survive a fallback of `allow`;
 * override individual permissions deliberately to collect sensitive values.
 * No cookie name is universally safe, so no cookies are allowed by default.
 */
export declare const defaultObservationFilters: ObservationFilters;
/**
 * Establish a secure, independently mutable FrameworkMeta baseline, then
 * override or enhance it permission by permission. Collection is opt-in.
 * Origin, method, path, filtered search, status code, and filtered headers
 * default to included. Bodies, status text, and policy traces are excluded.
 * requestId and startTime remain available even with collection disabled.
 * Failure settings inherit success settings unless explicitly overridden.
 * Unknown headers/cookies are denied, not inferred safe from their names.
 * This cannot enumerate every platform or application-specific credential.
 */
export declare function defaultObservability(...overrides: Observability[]): Observability;
//# sourceMappingURL=observability-defaults.d.ts.map