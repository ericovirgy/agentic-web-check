import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { pipeline, type Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { canonicalHost, type NetworkPolicy, pinnedLookup, portOf } from './policy.js';

/**
 * HTTP GET under the network policy: every hop of a redirect chain is checked before it is
 * connected, and the body is read as a stream that stops after `maxBytes` decompressed bytes.
 */
export interface SafeFetchOptions {
  policy: NetworkPolicy;
  headers?: Record<string, string>;
  maxBytes: number;
  timeoutMs: number;
  maxRedirects?: number;
  /** Accept invalid TLS certificates. */
  insecure?: boolean;
}

export interface SafeResponse {
  status: number;
  contentType: string;
  /** At most `maxBytes` bytes. */
  body: Buffer;
  /** True when the decompressed body is longer than `maxBytes`. */
  truncated: boolean;
  finalUrl: string;
}

export class TooManyRedirectsError extends Error {}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DECODERS: Record<string, () => Transform> = {
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

async function open(
  url: URL,
  options: SafeFetchOptions,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error(`unsupported protocol ${url.protocol}`);
  const host = canonicalHost(url.hostname);
  const port = portOf(url);
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const addresses = await Promise.race([options.policy.resolve(host, port), aborted]);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          'accept-language': '*',
          'accept-encoding': 'gzip, deflate, br',
          ...options.headers,
          host: url.host,
        },
        lookup: pinnedLookup(addresses),
        // A new connection per request, so no socket is reused without going through the lookup.
        agent: false,
        signal,
        ...(url.protocol === 'https:'
          ? { rejectUnauthorized: !options.insecure, servername: isIP(host) ? '' : host }
          : {}),
      },
      resolve,
    );
    req.on('error', reject);
    // "101 Switching Protocols" closes the request with neither a response nor an error, and the
    // timeout signal cannot fail a closed request.
    req.on('close', () => reject(signal.reason ?? new Error('closed without a response')));
    req.end();
  });
}

function decoded(res: IncomingMessage): Readable {
  const encodings = String(res.headers['content-encoding'] ?? '')
    .toLowerCase()
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e && e !== 'identity');
  if (encodings.length === 0) return res;
  if (encodings.length > 2) throw new Error('too many content encodings');
  const steps = encodings.reverse().map((name) => {
    const make = DECODERS[name];
    if (!make) throw new Error(`unsupported content encoding "${name}"`);
    return make();
  });
  // Errors reach the consumer through the last stream; the callback only keeps them handled.
  pipeline([res, ...steps], () => {});
  return steps[steps.length - 1] as Transform;
}

export async function safeFetch(start: string, options: SafeFetchOptions): Promise<SafeResponse> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  const maxRedirects = options.maxRedirects ?? 5;
  let url = new URL(start);
  for (let hop = 0; ; hop++) {
    const res = await open(url, options, signal);
    try {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (REDIRECTS.has(status) && location) {
        if (hop >= maxRedirects)
          throw new TooManyRedirectsError(`more than ${maxRedirects} redirects`);
        url = new URL(location, url);
        continue;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      let truncated = false;
      try {
        // Leaving the loop destroys the stream, so nothing past the limit is read or inflated.
        for await (const chunk of decoded(res) as AsyncIterable<Buffer>) {
          const room = options.maxBytes - length;
          if (chunk.length > room) {
            chunks.push(chunk.subarray(0, room));
            truncated = true;
            break;
          }
          chunks.push(chunk);
          length += chunk.length;
        }
      } catch (e) {
        // The status of an error answer stands even when its body cannot be read to the end.
        if (status < 400) throw e;
        truncated = true;
      }
      return {
        status,
        contentType: res.headers['content-type'] ?? '',
        body: Buffer.concat(chunks),
        truncated,
        finalUrl: url.toString(),
      };
    } finally {
      res.destroy();
    }
  }
}
