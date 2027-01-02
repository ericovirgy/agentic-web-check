import { createServer, request as httpRequest, type ServerResponse } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { pipeline } from 'node:stream';
import { canonicalHost, type NetworkPolicy, pinnedLookup, portOf } from './policy.js';

/**
 * Forward proxy on 127.0.0.1 through which the browser makes every connection: navigations,
 * redirect hops, subresources and WebSockets. The policy is applied to each one, and the proxy
 * connects only to the addresses the policy checked. A refused request gets no upstream
 * connection; if the proxy is gone, the browser cannot reach the network at all (it is the only
 * proxy and no destination bypasses it).
 */
export interface GuardProxy {
  url: string;
  close(): Promise<void>;
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]);

/** Raw header list without the headers that belong to one hop. */
function endToEnd(raw: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2)
    if (!HOP_BY_HOP.has((raw[i] as string).toLowerCase()))
      out.push(raw[i] as string, raw[i + 1] as string);
  return out;
}

export async function startGuardProxy(policy: NetworkPolicy): Promise<GuardProxy> {
  const sockets = new Set<Duplex>();
  const track = (socket: Duplex) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };

  const server = createServer(async (req, res: ServerResponse) => {
    try {
      const target = new URL(req.url ?? '');
      if (target.protocol !== 'http:') throw new Error('only http is forwarded');
      const host = canonicalHost(target.hostname);
      const port = portOf(target);
      const addresses = await policy.resolve(host, port);
      // The browser, or close(), can end the connection while the name resolves.
      if (req.socket.destroyed) return;
      const upstream = httpRequest({
        host,
        port,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers: ['Host', target.host, ...endToEnd(req.rawHeaders)],
        lookup: pinnedLookup(addresses),
        agent: false,
      });
      upstream.on('socket', track);
      upstream.on('error', () => res.destroy());
      // "101 Switching Protocols" closes the request with neither a response nor an error.
      upstream.on('close', () => {
        if (!res.headersSent) res.destroy();
      });
      upstream.on('response', (answer) => {
        try {
          res.writeHead(answer.statusCode ?? 502, endToEnd(answer.rawHeaders));
          res.flushHeaders();
          pipeline(answer, res, () => {});
        } catch {
          // A status or header Node refuses to send (e.g. status 000), or a response that is
          // already destroyed, must not end the process.
          res.destroy();
        }
      });
      res.once('close', () => upstream.destroy());
      pipeline(req, upstream, () => {});
    } catch {
      // No response at all: the browser reports a failed request, not a status from the site.
      req.socket.destroy();
    }
  });

  server.on('connect', async (req, client: Socket, head: Buffer) => {
    client.on('error', () => client.destroy());
    try {
      const target = new URL(`http://${req.url}`);
      const host = canonicalHost(target.hostname);
      const port = portOf(target);
      const addresses = await policy.resolve(host, port);
      if (client.destroyed) return;
      const upstream = connect({ host, port, lookup: pinnedLookup(addresses) });
      track(upstream);
      upstream.on('error', () => client.destroy());
      client.once('close', () => upstream.destroy());
      upstream.once('connect', () => {
        try {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) upstream.write(head);
          pipeline(client, upstream, () => {});
          pipeline(upstream, client, () => {});
        } catch {
          // The browser went while the connection opened: pipeline() throws on a destroyed socket.
          client.destroy();
          upstream.destroy();
        }
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    }
  });
  // Browsers tunnel WebSockets with CONNECT; a plain Upgrade request is not forwarded.
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.on('connection', track);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}
