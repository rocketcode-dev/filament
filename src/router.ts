/**
 * Router utilities for path matching and parameter extraction.
 * 
 * Provides functions to convert Express-style path patterns to regular expressions
 * and to match incoming request paths against route patterns.
 */

export interface PathMatch {
  params: Record<string, string>;
}

const parameterPattern = /:([A-Za-z_][A-Za-z0-9_]*)(\*)?/g;
const reservedParameterNames = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  'prototype',
]);

/** Parse a target without silently normalising the path used for routing. */
export function parseRequestTarget(target: string): URL {
  let path: string;
  if (target.startsWith('/') && !target.startsWith('//')) {
    path = target.split('?', 1)[0];
  } else {
    const absolute = target.match(
      /^https?:\/\/[^/?#]+(\/[^?#]*)?(?:\?[^#]*)?$/,
    );
    if (!absolute) throw new TypeError('Invalid request target');
    path = absolute[1] || '/';
  }
  if (/[\\#\s]/.test(target)) throw new TypeError('Invalid request target');
  const url = new URL(target, 'http://localhost');
  if (url.pathname !== path) {
    throw new TypeError('Request target requires path normalisation');
  }
  return url;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Convert Express-style path to RegExp and extract parameter names.
 * 
 * Converts path patterns like '/users/:id/posts/:postId' into a regular expression
 * and extracts the parameter names for later matching.
 * 
 * A final `:name*` parameter captures a non-empty remainder, including slashes.
 * It must occupy the entire final path segment.
 * Each segment permits one parameter; prototype-related names are reserved.
 *
 * @param path - Path pattern with named parameters such as ':id' or ':path*'
 * @returns Object with compiled regex pattern and extracted parameter names
 * 
 * @example
 * ```typescript
 * // Compile named path segments into a pattern and ordered parameter names.
 * const { pattern, paramNames } = pathToRegex('/users/:id/posts/:postId');
 * // pattern: /^\\/users\\/([^\\/]+)\\/posts\\/([^\\/]+)$/
 * // paramNames: ['id', 'postId']
 * ```
 */
export function pathToRegex(path: string): {
  pattern: RegExp;
  paramNames: string[];
} {
  if (!path.startsWith('/')) {
    throw new TypeError(`Route path must start with "/": ${path}`);
  }

  const paramNames: string[] = [];
  let regexPattern = '';
  let lastIndex = 0;

  for (const match of path.matchAll(parameterPattern)) {
    if (reservedParameterNames.has(match[1])) {
      throw new TypeError(`Reserved route parameter name: ${match[1]}`);
    }
    if (paramNames.length &&
        !path.slice(lastIndex, match.index).includes('/')) {
      throw new TypeError('Route segments must contain at most one parameter');
    }
    const catchAll = match[2] === '*';
    const endIndex = match.index! + match[0].length;
    if (catchAll && (
      path[match.index! - 1] !== '/' || endIndex !== path.length
    )) {
      throw new TypeError(
        'Catch-all parameters must occupy the entire final path segment',
      );
    }
    regexPattern += escapeRegex(path.slice(lastIndex, match.index));
    regexPattern += catchAll ? '(.+)' : '([^/]+)';
    paramNames.push(match[1]);
    lastIndex = endIndex;
  }
  regexPattern += escapeRegex(path.slice(lastIndex));

  const pattern = new RegExp(`^${regexPattern}$`);

  return { pattern, paramNames };
}

/**
 * Match a request path against a route pattern.
 * 
 * Checks if a request path matches a pre-compiled route pattern and extracts
 * parameter values if present.
 * 
 * @param requestPath - The incoming request path to match
 * @param pattern - Compiled regex pattern from {@link pathToRegex}
 * @param paramNames - Parameter names extracted from {@link pathToRegex}
 * @returns Object with extracted parameters, or null if path doesn't match
 * 
 * @example
 * ```typescript
 * // Match a concrete URL path and read its extracted id parameter.
 * const { pattern, paramNames } = pathToRegex('/users/:id');
 * const match = matchPath('/users/123', pattern, paramNames);
 * if (match) {
 *   console.log(match.params.id); // '123'
 * }
 * ```
 */
export function matchPath(
  requestPath: string,
  pattern: RegExp,
  paramNames: string[],
): PathMatch | null {
  const match = requestPath.match(pattern);
  
  if (!match) {
    return null;
  }
  
  const params: Record<string, string> = {};
  
  // Extract parameter values from capture groups
  for (let i = 0; i < paramNames.length; i++) {
    params[paramNames[i]] = decodeURIComponent(match[i + 1]);
  }
  
  return { params };
}
