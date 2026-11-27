import { trustedProxyList } from './request-origin.js';
import { deepMerge } from './tools.js';
/**
 * Default header, cookie, and query permissions for telemetry.
 * Unknown headers/cookies are denied; unknown query parameters are allowed.
 * Explicit denials survive a fallback of `allow`;
 * override individual permissions deliberately to collect sensitive values.
 * No cookie name is universally safe, so no cookies are allowed by default.
 */
export const defaultObservationFilters = {
    headers: {
        default: 'deny',
        permissions: {
            'accept-encoding': 'allow',
            'access-control-allow-credentials': 'allow',
            'access-control-allow-methods': 'allow',
            'access-control-max-age': 'allow',
            'access-control-request-method': 'allow',
            'age': 'allow',
            'api-key': 'deny',
            'apikey': 'deny',
            'authentication-info': 'deny',
            'authorization': 'deny',
            'baggage': 'deny',
            'cache-control': 'allow',
            'cf-access-jwt-assertion': 'deny',
            'cf-connecting-ip': 'allow',
            'connection': 'allow',
            'content-disposition': 'deny',
            'content-encoding': 'allow',
            'content-length': 'allow',
            'content-location': 'deny',
            'content-type': 'allow',
            'cookie': 'deny',
            'csrf-token': 'deny',
            'dnt': 'allow',
            'dpop': 'deny',
            'etag': 'allow',
            'forwarded': 'allow',
            'from': 'deny',
            'host': 'allow',
            'if-match': 'deny',
            'if-none-match': 'deny',
            'location': 'deny',
            'origin': 'allow',
            'proxy-authenticate': 'deny',
            'proxy-authentication-info': 'deny',
            'proxy-authorization': 'deny',
            'referer': 'deny',
            'remote-user': 'deny',
            'sec-fetch-dest': 'allow',
            'sec-fetch-mode': 'allow',
            'sec-fetch-site': 'allow',
            'sec-fetch-user': 'allow',
            'sentry-trace': 'deny',
            'set-cookie': 'deny',
            'ssl-client-cert': 'deny',
            'stripe-signature': 'deny',
            'traceparent': 'deny',
            'tracestate': 'deny',
            'transfer-encoding': 'allow',
            'true-client-ip': 'allow',
            'upgrade-insecure-requests': 'allow',
            'user-agent': 'deny',
            'www-authenticate': 'deny',
            'x-access-token': 'deny',
            'x-amz-security-token': 'deny',
            'x-amzn-oidc-accesstoken': 'deny',
            'x-amzn-oidc-data': 'deny',
            'x-amzn-oidc-identity': 'deny',
            'x-api-key': 'deny',
            'x-auth-key': 'deny',
            'x-auth-request-access-token': 'deny',
            'x-auth-request-email': 'deny',
            'x-auth-request-user': 'deny',
            'x-auth-token': 'deny',
            'x-authorization': 'deny',
            'x-consul-token': 'deny',
            'x-content-type-options': 'allow',
            'x-correlation-id': 'allow',
            'x-csrf-token': 'deny',
            'x-csrftoken': 'deny',
            'x-forwarded-client-cert': 'deny',
            'x-forwarded-for': 'allow',
            'x-forwarded-host': 'allow',
            'x-forwarded-port': 'allow',
            'x-forwarded-prefix': 'allow',
            'x-forwarded-proto': 'allow',
            'x-frame-options': 'allow',
            'x-global-transaction-id': 'allow',
            'x-goog-authenticated-user-email': 'deny',
            'x-goog-authenticated-user-id': 'deny',
            'x-goog-iap-jwt-assertion': 'deny',
            'x-gtid': 'allow',
            'x-hub-signature': 'deny',
            'x-hub-signature-256': 'deny',
            'x-ibm-client-secret': 'deny',
            'x-ms-client-principal': 'deny',
            'x-ms-client-principal-id': 'deny',
            'x-ms-client-principal-name': 'deny',
            'x-ms-token-aad-access-token': 'deny',
            'x-ms-token-aad-id-token': 'deny',
            'x-ms-token-aad-refresh-token': 'deny',
            'x-real-ip': 'allow',
            'x-refresh-token': 'deny',
            'x-remote-user': 'deny',
            'x-request-id': 'allow',
            'x-session-id': 'deny',
            'x-shopify-hmac-sha256': 'deny',
            'x-slack-signature': 'deny',
            'x-ssl-client-cert': 'deny',
            'x-twilio-signature': 'deny',
            'x-vault-token': 'deny',
            'x-xsrf-token': 'deny',
        },
    },
    search: {
        default: 'allow',
        permissions: Object.fromEntries([
            'access_token', 'refresh_token', 'id_token', 'token',
            'api_key', 'apikey', 'api-key', 'key', 'client_secret',
            'password', 'passwd', 'pwd', 'secret', 'authorization',
            'code', 'assertion', 'SAMLRequest', 'SAMLResponse',
            'session', 'sessionid', 'session_id', 'sid',
            'signature', 'sig', 'X-Amz-Signature', 'X-Amz-Credential',
            'X-Amz-Security-Token',
        ].map(name => [name, 'deny'])),
    },
    cookies: {
        default: 'deny',
        permissions: Object.fromEntries([
            'session', 'sessionid', 'session_id', 'sid', 'connect.sid',
            'JSESSIONID', 'PHPSESSID', 'ASP.NET_SessionId',
            '.ASPXAUTH', '.AspNet.ApplicationCookie', '.AspNetCore.Cookies',
            '.AspNetCore.Identity.Application', 'laravel_session',
            'remember_token', 'rack.session', '_session_id',
            'csrftoken', 'csrf', 'XSRF-TOKEN', '_csrf',
            'access_token', 'refresh_token', 'id_token', 'auth_token',
            'next-auth.session-token', '__Secure-next-auth.session-token',
            'authjs.session-token', '__Secure-authjs.session-token',
            'next-auth.csrf-token', '__Host-next-auth.csrf-token',
            'authjs.csrf-token', '__Host-authjs.csrf-token',
            '__session', '__client', '__clerk_db_jwt',
            'CF_Authorization', '_oauth2_proxy', 'oauth2_proxy',
            'AWSELBAuthSessionCookie-0', 'AWSELBAuthSessionCookie-1',
            'AppServiceAuthSession', 'mod_auth_openidc_session',
            '_ga', '_gid', '_fbp',
        ].map(name => [name, 'deny'])),
    },
};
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
export function defaultObservability(...overrides) {
    const layers = overrides.map(override => {
        const layer = deepMerge(override);
        if (layer.trustedProxies)
            trustedProxyList(layer.trustedProxies);
        for (const direction of ['request', 'response']) {
            const headers = layer[direction]?.headers;
            if (headers?.permissions) {
                headers.permissions = Object.fromEntries(Object.entries(headers.permissions).map(([name, permission]) => [name.toLowerCase(), permission]));
            }
        }
        return layer;
    });
    return deepMerge({
        enabled: false,
        trustedProxies: [],
        request: deepMerge(defaultObservationFilters),
        response: deepMerge(defaultObservationFilters),
        success: {
            origin: true,
            method: true,
            path: true,
            search: true,
            statusCode: true,
            trace: false,
            statusText: false,
            requestHeaders: true,
            requestBody: false,
            responseHeaders: true,
            responseBody: false,
        },
        failure: {},
    }, ...layers);
}
//# sourceMappingURL=observability-defaults.js.map