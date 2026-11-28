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
import { BlockList, isIP } from 'node:net';
import type { ObservedRequestInfo } from './types.js';

type OriginInfo = Pick<
  ObservedRequestInfo, 'origin'|'peerAddress'|'originSource'
>;

/**
 * @internal Validates exact IP addresses and IPv4/IPv6 CIDR ranges.
 */
export function trustedProxyList(proxies: string[]): BlockList {
  const list = new BlockList();
  for (const proxy of proxies) {
    const [address, prefix, extra] = proxy.split('/');
    const version = isIP(address);
    const family = version === 4 ? 'ipv4' : 'ipv6';
    if (!version || extra !== undefined) {
      throw new TypeError(`Invalid trusted proxy: ${proxy}`);
    }
    if (prefix === undefined) list.addAddress(address, family);
    else {
      const bits = Number(prefix);
      if (!/^\d+$/.test(prefix) || bits > (version === 4 ? 32 : 128)) {
        throw new TypeError(`Invalid trusted proxy: ${proxy}`);
      }
      list.addSubnet(address, bits, family);
    }
  }
  return list;
}

function normalizeAddress(value: string): string | undefined {
  let address = value.trim();
  if (address.startsWith('"') && address.endsWith('"')) {
    address = address.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  const bracketed = address.match(/^\[([^\]]+)](?::\d+)?$/);
  if (bracketed) address = bracketed[1];
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped && isIP(mapped)) return mapped;
  if (isIP(address)) return address;
  const withPort = address.match(/^(\d+\.\d+\.\d+\.\d+):\d+$/)?.[1];
  return withPort && isIP(withPort) ? withPort : undefined;
}

/**
 * @internal Resolves the socket origin through explicitly trusted hops.
 */
export function requestOrigin(
  req: IncomingMessage,
  proxies: string[] = [],
): OriginInfo {
  const peerAddress = normalizeAddress(req.socket.remoteAddress ?? '');
  const result: OriginInfo = {
    origin: peerAddress,
    peerAddress,
    originSource: 'socket',
  };
  const headers = req.headers;
  const forwarded = headers.forwarded;
  const selected = forwarded ?? headers['x-forwarded-for'] ??
    headers['x-real-ip'];
  if (selected === undefined) return result;
  const list = trustedProxyList(proxies);
  const trusted = (address: string): boolean =>
    list.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
  if (!peerAddress || !trusted(peerAddress)) {
    result.originSource = 'untrusted';
    return result;
  }

  // Parse the highest-priority supplied header in full. Invalid hops cannot
  // be skipped or replaced by a lower-priority header to bypass the chain.
  const values = Array.isArray(selected) ? selected : [selected];
  const hops: string[] = [];
  for (const entry of values.join(',').split(',')) {
    let value = entry;
    if (forwarded !== undefined) {
      const matches = entry.split(';').map(part =>
        part.match(/^\s*for\s*=\s*(.*?)\s*$/i),
      ).filter(match => match !== null);
      value = matches.length === 1 ? matches[0][1] : '';
    }
    const address = normalizeAddress(value);
    if (!address) {
      result.originSource = 'invalid';
      return result;
    }
    hops.push(address);
  }
  let origin = peerAddress;
  for (let index = hops.length - 1; index >= 0; index -= 1) {
    if (!trusted(origin)) break;
    origin = hops[index];
  }
  return { origin, peerAddress, originSource: 'trusted' };
}
