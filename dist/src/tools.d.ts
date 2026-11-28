import type { ContextMeta, FrameworkMeta, Request } from './types.js';
/**
 * Read request policy state using the mutable request context as an overlay on
 * the immutable endpoint metadata.
 *
 * The complete dotted path is resolved against `req.context` first. If that
 * path is not present there, it is resolved against `req.endpointMeta`.
 * Existing context values such as `undefined`, `null`, or `false` take
 * precedence over endpoint metadata. Only own properties are traversed.
 *
 * @example
 * ```typescript
 * // Prefer a request-local override, falling back to endpoint policy.
 * const enabled = contextGet(req, 'trace.enabled');
 * ```
 */
export declare function contextGet<T extends FrameworkMeta, C extends ContextMeta>(req: Pick<Request<T, C>, 'context' | 'endpointMeta'>, path: string): unknown;
type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | {
    [key: string]: JsonValue;
};
/**
 * Assert that a value consists only of data that can be deeply frozen:
 * finite JSON primitives, dense arrays, and plain data objects.
 *
 * This is intentionally stricter than JSON.stringify(), which silently
 * changes or omits several unsupported JavaScript values. Rejects cycles,
 * accessors, symbol keys, sparse arrays, and non-enumerable properties with a
 * TypeError whose message identifies the offending path. Does not mutate value.
 * The path and ancestors arguments carry diagnostic and recursion state.
 *
 * @example
 * // Validate user metadata before freezing it; errors identify metadata paths.
 * assertJsonLike({ roles: ['reader'], limit: 10 });
 */
export declare function assertJsonLike(value: unknown, path?: string, ancestors?: WeakSet<object>): asserts value is JsonValue;
/**
 * Deeply clones default metadata, then merges zero or more sources into the
 * clone. Nested plain objects merge; arrays and other values replace.
 *
 * Sources apply from left to right without mutating their inputs. Only own
 * properties participate; nested plain objects merge recursively, while arrays
 * replace rather than concatenate. A final boolean enables deep freezing and
 * defaults to false. Freezing object properties does not disable Map/Set methods.
 *
 * @example
 * // Override one nested default and freeze the merged metadata for sharing.
 * const meta = deepMerge({ cache: { enabled: false, ttl: 60 } },
 *   { cache: { enabled: true, ttl: 30 } }, true);
 */
export declare function deepMerge<T extends object>(defaultMeta: T, ...sources: Partial<T>[]): T;
export declare function deepMerge<T extends object>(defaultMeta: T, ...sourcesAndDeepFreeze: [...Partial<T>[], boolean]): T;
/**
 * Normalize a byte-size value. Unit suffixes are case-insensitive and use
 * binary multiples, so `2Mi`, `2MiB`, `2Mb`, and `2 MB` are all 2097152.
 * Accepts non-negative safe integer numbers or decimal strings with optional
 * K, M, G, T, or P units. Throws TypeError for invalid syntax or a result that
 * is not a non-negative safe integer number of bytes.
 *
 * @example
 * // Convert a readable upload limit into the byte count used by body readers.
 * const limit = normalizeByteSize('2 MiB'); // 2097152 bytes
 */
export declare function normalizeByteSize(value: number | string): number;
/**
 * Apply conventional header casing, including common acronyms and compound
 * tokens. Preserve every non-casing distinction, including separators.
 * Returns a display name without validating HTTP header-name syntax.
 *
 * @example
 * // Preserve the conventional acronym when preparing a header for display.
 * const name = normalizeHeaderName('x-request-id'); // X-Request-ID
 */
export declare function normalizeHeaderName(name: string): string;
/** Serialise a JSON response, logging defects before the error flow runs. */
export declare function serializeJsonResponse(value: unknown): string;
export {};
//# sourceMappingURL=tools.d.ts.map