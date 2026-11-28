/**
 * Attribute a request to its client address through explicitly trusted proxies.
 *
 * Keep the socket peer separately and trust forwarding headers only when that
 * peer is trusted. Prefer Forwarded, then X-Forwarded-For, then X-Real-IP; parse
 * the chosen chain in full and walk backwards through trusted hops to the first
 * untrusted address. Invalid chains fall back to the socket peer and report why.
 * Without configured proxies, forwarding headers cannot change the origin.
 */
import type { IncomingMessage } from 'node:http';
import { BlockList } from 'node:net';
import type { ObservedRequestInfo } from './types.js';
type OriginInfo = Pick<ObservedRequestInfo, 'origin' | 'peerAddress' | 'originSource'>;
/**
 * @internal Validates exact IP addresses and IPv4/IPv6 CIDR ranges.
 */
export declare function trustedProxyList(proxies: string[]): BlockList;
/**
 * @internal Resolves the socket origin through explicitly trusted hops.
 */
export declare function requestOrigin(req: IncomingMessage, proxies?: string[]): OriginInfo;
export {};
//# sourceMappingURL=request-origin.d.ts.map