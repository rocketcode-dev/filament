import type { IncomingMessage } from 'node:http';
import { BlockList } from 'node:net';
import type { ObservedRequestInfo } from './types.js';
type OriginInfo = Pick<ObservedRequestInfo, 'origin' | 'peerAddress' | 'originSource'>;
/** @internal Validates exact IP addresses and IPv4/IPv6 CIDR ranges. */
export declare function trustedProxyList(proxies: string[]): BlockList;
/** @internal Resolves the socket origin through explicitly trusted hops. */
export declare function requestOrigin(req: IncomingMessage, proxies?: string[]): OriginInfo;
export {};
//# sourceMappingURL=request-origin.d.ts.map