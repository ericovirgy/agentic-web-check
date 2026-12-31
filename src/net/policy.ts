import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { isPublicAddress } from './address.js';

/**
 * Where a scan may connect. Public addresses are allowed. Anything else is refused unless its exact
 * host and port were authorised: the start URL when it is `localhost` or an IP literal, the start
 * URL with a DNS name when `allowPrivateNetwork` is set, and the origins the user listed.
 * Redirects and subresources never widen that list.
 *
 * Each host name is resolved once per policy (one per scan) and every connection uses those
 * checked addresses, so a later DNS answer (rebinding) cannot change the destination.
 */
export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface NetworkPolicyOptions {
  startUrl?: string;
  /** Let the start URL's DNS name resolve to a non-public address. */
  allowPrivateNetwork?: boolean;
  /** Additional origins (scheme://host:port) that may be non-public. */
  allowPrivateOrigins?: string[];
  /** DNS resolver, replaceable in tests. */
  resolver?: (host: string) => Promise<ResolvedAddress[]>;
}

export interface BlockedDestination {
  host: string;
  port: number;
  reason: string;
}

export class BlockedDestinationError extends Error {
  constructor(readonly destination: BlockedDestination) {
    super(
      `blocked by network policy: ${destination.host}:${destination.port} (${destination.reason})`,
    );
  }
}

export interface NetworkPolicy {
  /** Addresses a connection to `host:port` may use; throws BlockedDestinationError otherwise. */
  resolve(host: string, port: number): Promise<ResolvedAddress[]>;
  /** Refused destinations, oldest first (the last 100 are kept). */
  readonly blocked: BlockedDestination[];
}

const DNS_TIMEOUT_MS = 10_000;

export function canonicalHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/(?<!\.)\.$/, '');
}

export function portOf(url: URL): number {
  return Number(url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80));
}

const isLocalName = (host: string) => host === 'localhost' || host.endsWith('.localhost');

async function systemResolver(host: string): Promise<ResolvedAddress[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`DNS lookup timed out for ${host}`)), DNS_TIMEOUT_MS);
  });
  try {
    const found = await Promise.race([lookup(host, { all: true, verbatim: true }), timeout]);
    return found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
  } finally {
    clearTimeout(timer);
  }
}

export function createNetworkPolicy(options: NetworkPolicyOptions = {}): NetworkPolicy {
  const resolver = options.resolver ?? systemResolver;
  const exceptions = new Set<string>();
  const key = (url: URL) => `${canonicalHost(url.hostname)}|${portOf(url)}`;
  if (options.startUrl) {
    const start = new URL(options.startUrl);
    const host = canonicalHost(start.hostname);
    if (isIP(host) || isLocalName(host) || options.allowPrivateNetwork) exceptions.add(key(start));
  }
  for (const origin of options.allowPrivateOrigins ?? []) {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw new Error(`Invalid private origin "${origin}": expected http(s)://host[:port]`);
    exceptions.add(key(url));
  }

  const cache = new Map<string, Promise<ResolvedAddress[]>>();
  const addressesOf = (host: string): Promise<ResolvedAddress[]> => {
    const family = isIP(host);
    if (family) return Promise.resolve([{ address: host, family: family === 6 ? 6 : 4 }]);
    let found = cache.get(host);
    if (!found) {
      // RFC 6761: localhost names are loopback and are not looked up.
      found = isLocalName(host)
        ? Promise.resolve([
            { address: '127.0.0.1', family: 4 },
            { address: '::1', family: 6 },
          ])
        : resolver(host);
      cache.set(host, found);
      found.catch(() => cache.delete(host));
    }
    return found;
  };

  const blocked: BlockedDestination[] = [];
  const refuse = (host: string, port: number, reason: string): never => {
    const destination = { host, port, reason };
    blocked.push(destination);
    if (blocked.length > 100) blocked.shift();
    throw new BlockedDestinationError(destination);
  };

  return {
    blocked,
    async resolve(rawHost, port) {
      const host = canonicalHost(rawHost);
      if (!host || !Number.isInteger(port) || port < 1 || port > 65_535)
        refuse(host, port, 'invalid destination');
      const addresses = await addressesOf(host);
      if (addresses.length === 0) throw new Error(`no address for ${host}`);
      if (!exceptions.has(`${host}|${port}`)) {
        const bad = addresses.find((a) => !isPublicAddress(a.address));
        if (bad) refuse(host, port, `non-public address ${bad.address}`);
      }
      return addresses;
    },
  };
}

/** A `lookup` for node:net that answers only with the addresses the policy already checked. */
export function pinnedLookup(addresses: ResolvedAddress[]): LookupFunction {
  return (_host, options, callback) => {
    const first = addresses[0];
    if (!first) return callback(new Error('no checked address'), '', 4);
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  };
}
