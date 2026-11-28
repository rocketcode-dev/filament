const HEADER_SPECIAL_TOKENS = {
    alpn: 'ALPN',
    amp: 'AMP',
    api: 'API',
    caldav: 'CalDAV',
    cdn: 'CDN',
    ch: 'CH',
    cmcd: 'CMCD',
    cmsd: 'CMSD',
    ct: 'CT',
    cta: 'CTA',
    dasl: 'DASL',
    dav: 'DAV',
    dns: 'DNS',
    dnt: 'DNT',
    dpop: 'DPoP',
    ediint: 'EDIINT',
    entityid: 'EntityId',
    etag: 'ETag',
    getprofile: 'GetProfile',
    gpc: 'GPC',
    http2: 'HTTP2',
    id: 'ID',
    im: 'IM',
    jws: 'JWS',
    maxversion: 'MaxVersion',
    md5: 'MD5',
    mime: 'MIME',
    nel: 'NEL',
    odata: 'OData',
    oscore: 'OSCORE',
    oslc: 'OSLC',
    p3p: 'P3P',
    pep: 'PEP',
    pics: 'PICS',
    profileobject: 'ProfileObject',
    ratelimit: 'RateLimit',
    setprofile: 'SetProfile',
    slug: 'SLUG',
    soapaction: 'SoapAction',
    tcn: 'TCN',
    te: 'TE',
    ttl: 'TTL',
    ua: 'UA',
    udp: 'UDP',
    uri: 'URI',
    websocket: 'WebSocket',
    www: 'WWW',
    xss: 'XSS',
};
function isObject(value) {
    return value !== null && typeof value === 'object';
}
function getOwnPath(root, segments) {
    let value = root;
    for (const segment of segments) {
        if (!isObject(value) ||
            !Object.prototype.hasOwnProperty.call(value, segment)) {
            return { found: false };
        }
        value = value[segment];
    }
    return { found: true, value };
}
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
export function contextGet(req, path) {
    const segments = path.split('.');
    if (!path || segments.some(segment => !segment)) {
        throw new TypeError('Context path must contain non-empty dot-separated keys');
    }
    const contextResult = getOwnPath(req.context, segments);
    if (contextResult.found)
        return contextResult.value;
    return getOwnPath(req.endpointMeta, segments).value;
}
function isPlainObject(value) {
    if (!isObject(value))
        return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}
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
export function assertJsonLike(value, path = 'metadata', ancestors = new WeakSet()) {
    if (value === null || typeof value === 'string' ||
        typeof value === 'boolean') {
        return;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw new TypeError(`${path} must contain only finite numbers`);
        }
        return;
    }
    if (!isObject(value)) {
        throw new TypeError(`${path} contains unsupported ${typeof value}`);
    }
    if (ancestors.has(value)) {
        throw new TypeError(`${path} contains a circular reference`);
    }
    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            for (const key of Reflect.ownKeys(value)) {
                if (key === 'length')
                    continue;
                if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) ||
                    Number(key) >= value.length) {
                    throw new TypeError(`${path} contains a non-index array property`);
                }
            }
            for (let index = 0; index < value.length; index++) {
                if (!Object.prototype.hasOwnProperty.call(value, index)) {
                    throw new TypeError(`${path}[${index}] is a sparse array entry`);
                }
                assertDataProperty(value, String(index), `${path}[${index}]`);
                assertJsonLike(value[index], `${path}[${index}]`, ancestors);
            }
            return;
        }
        if (!isPlainObject(value)) {
            const name = Object.getPrototypeOf(value)?.constructor?.name ?? 'object';
            throw new TypeError(`${path} contains unsupported ${name}`);
        }
        for (const key of Reflect.ownKeys(value)) {
            if (typeof key !== 'string') {
                throw new TypeError(`${path} contains a symbol key`);
            }
            const childPath = `${path}.${key}`;
            assertDataProperty(value, key, childPath);
            assertJsonLike(value[key], childPath, ancestors);
        }
    }
    finally {
        ancestors.delete(value);
    }
}
function assertDataProperty(object, key, path) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor || !('value' in descriptor)) {
        throw new TypeError(`${path} must be a data property`);
    }
    if (!descriptor.enumerable) {
        throw new TypeError(`${path} must be enumerable`);
    }
}
function deepClone(value, seen = new WeakMap()) {
    if (!isObject(value))
        return value;
    const existing = seen.get(value);
    if (existing)
        return existing;
    if (value instanceof Date) {
        return new Date(value.getTime());
    }
    if (value instanceof RegExp) {
        return new RegExp(value.source, value.flags);
    }
    if (value instanceof Map) {
        const clone = new Map();
        seen.set(value, clone);
        for (const [key, item] of value) {
            clone.set(deepClone(key, seen), deepClone(item, seen));
        }
        return clone;
    }
    if (value instanceof Set) {
        const clone = new Set();
        seen.set(value, clone);
        for (const item of value) {
            clone.add(deepClone(item, seen));
        }
        return clone;
    }
    const clone = Array.isArray(value)
        ? []
        : Object.create(Object.getPrototypeOf(value));
    seen.set(value, clone);
    for (const key of Reflect.ownKeys(value)) {
        if (Array.isArray(value) && key === 'length')
            continue;
        Object.defineProperty(clone, key, {
            value: deepClone(value[key], seen),
            enumerable: true,
            writable: true,
            configurable: true,
        });
    }
    return clone;
}
function mergeInto(result, source) {
    for (const key of Reflect.ownKeys(source)) {
        const sourceValue = source[key];
        // avoid reading inherited properties
        const resultValue = Object.hasOwn(result, key)
            ? result[key]
            : undefined;
        if (isPlainObject(sourceValue) && isPlainObject(resultValue)) {
            mergeInto(resultValue, sourceValue);
        }
        else {
            Object.defineProperties(result, {
                [key]: {
                    value: deepClone(sourceValue),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                },
            });
        }
    }
}
function deepFreeze(value, seen = new WeakSet()) {
    if (!isObject(value) || seen.has(value))
        return value;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
        deepFreeze(value[key], seen);
    }
    return Object.freeze(value);
}
export function deepMerge(defaultMeta, ...sourcesAndDeepFreeze) {
    const finalArgument = sourcesAndDeepFreeze.at(-1);
    const shouldFreeze = typeof finalArgument === 'boolean'
        ? sourcesAndDeepFreeze.pop()
        : false;
    const result = deepClone(defaultMeta);
    for (const source of sourcesAndDeepFreeze) {
        mergeInto(result, source);
    }
    return shouldFreeze ? deepFreeze(result) : result;
}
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
export function normalizeByteSize(value) {
    if (typeof value === 'number') {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new TypeError('Byte size must be a non-negative safe integer');
        }
        return value;
    }
    const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*([kmgtp]?)(?:i)?b?\s*$/i);
    if (!match) {
        throw new TypeError(`Invalid byte size: ${value}`);
    }
    const unitPowers = {
        '': 0,
        k: 1,
        m: 2,
        g: 3,
        t: 4,
        p: 5,
    };
    const result = Number(match[1]) * 1024 ** unitPowers[match[2].toLowerCase()];
    if (!Number.isSafeInteger(result)) {
        throw new TypeError(`Byte size must resolve to a safe integer: ${value}`);
    }
    return result;
}
/**
 * Apply conventional header casing, including common acronyms and compound
 * tokens. Preserve every non-casing distinction, including separators.
 * Returns a display name without validating HTTP header-name syntax.
 *
 * @example
 * // Preserve the conventional acronym when preparing a header for display.
 * const name = normalizeHeaderName('x-request-id'); // X-Request-ID
 */
export function normalizeHeaderName(name) {
    // Casing exceptions from the IANA HTTP Field Name Registry, including
    // provisional and legacy fields: https://www.iana.org/assignments/http-fields
    return name.toLowerCase().split('-').map(token => (Object.hasOwn(HEADER_SPECIAL_TOKENS, token)
        ? HEADER_SPECIAL_TOKENS[token]
        : token.charAt(0).toUpperCase() + token.slice(1))).join('-');
}
/** Serialise a JSON response, logging defects before the error flow runs. */
export function serializeJsonResponse(value) {
    try {
        const result = JSON.stringify(value);
        if (result === undefined) {
            throw new TypeError('Response value has no JSON representation');
        }
        return result;
    }
    catch (error) {
        console.error('JSON response serialization failed:', error);
        throw error;
    }
}
//# sourceMappingURL=tools.js.map