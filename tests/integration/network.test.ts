/**
 * Browser bypass tests: a page served from an authorised loopback origin tries every route we know
 * to reach an "internal" service on another loopback address. Nothing may get there.
 */
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { createServer, type RequestListener, type Server } from 'node:http';
import {
  type AddressInfo,
  connect,
  createServer as createTcpServer,
  Socket,
  type Server as TcpServer,
} from 'node:net';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type BrowserSession, launchBrowser, loadPage } from '../../src/browser/session.js';
import { safeFetch } from '../../src/net/fetch.js';
import { createNetworkPolicy } from '../../src/net/policy.js';
import { startGuardProxy } from '../../src/net/proxy.js';
import { scan } from '../../src/scanner.js';

const INTERNAL = '127.0.0.2';
const reached: string[] = [];
const servers: (Server | TcpServer)[] = [];
const sockets: UdpSocket[] = [];

async function listen(server: Server | TcpServer, host: string): Promise<number> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, host, r));
  return (server.address() as AddressInfo).port;
}
async function udpListener(label: string): Promise<number> {
  const socket = createSocket('udp4');
  sockets.push(socket);
  socket.on('message', () => reached.push(label));
  await new Promise<void>((r) => socket.bind(0, INTERNAL, r));
  return socket.address().port;
}
const http = (handler: RequestListener, host = '127.0.0.1') => listen(createServer(handler), host);

let internal: string;
let site: string;

beforeAll(async () => {
  const internalServer = createServer((req, res) => {
    reached.push(`HTTP ${req.url}`);
    res.setHeader('access-control-allow-origin', '*');
    res.end('<title>SECRET-internal</title>');
  });
  internalServer.on('upgrade', (req, socket) => {
    reached.push(`WS ${req.url}`);
    socket.destroy();
  });
  internal = `${INTERNAL}:${await listen(internalServer, INTERNAL)}`;
  const tcp = await listen(
    createTcpServer((s) => {
      reached.push('TCP turn');
      s.destroy();
    }),
    INTERNAL,
  );
  const udp = await udpListener('UDP stun/turn');
  const quic = await udpListener('UDP webtransport');

  const attacks = `<!doctype html><html lang=en><title>public</title><main><h1>Hi</h1>
<img src="http://${internal}/img"><iframe src="/r/iframe"></iframe><link rel=preconnect href="http://${internal}">
<script>
  const go = (f) => { try { const p = f(); if (p && p.catch) p.catch(() => {}); } catch {} };
  go(() => fetch('/r/fetch', { mode: 'no-cors' }));
  go(() => fetch('http://${internal}/direct', { method: 'POST', mode: 'no-cors', body: 'x' }));
  go(() => new WebSocket('ws://${internal}/ws'));
  go(() => navigator.sendBeacon('http://${internal}/beacon', 'x'));
  go(() => new EventSource('http://${internal}/sse'));
  go(() => navigator.serviceWorker.register('/sw.js'));
  go(() => new Worker(URL.createObjectURL(new Blob(["fetch('http://${internal}/worker',{mode:'no-cors'});new WebSocket('ws://${internal}/worker-ws')"]))));
  go(() => new SharedWorker(URL.createObjectURL(new Blob(["new WebSocket('ws://${internal}/shared-ws')"]))));
  go(async () => {
    const pc = new RTCPeerConnection({ iceServers: [
      { urls: 'stun:${INTERNAL}:${udp}' },
      { urls: 'turn:${INTERNAL}:${udp}', username: 'u', credential: 'p' },
      { urls: 'turn:${INTERNAL}:${tcp}?transport=tcp', username: 'u', credential: 'p' },
    ] });
    pc.createDataChannel('x');
    await pc.setLocalDescription(await pc.createOffer());
  });
  go(async () => { const w = new WebTransport('https://${INTERNAL}:${quic}/'); await w.ready; });
  setTimeout(() => window.open('/r/popup'), 100);
</script></main>`;
  const port = await http((req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/r/')) {
      res.writeHead(302, { location: `http://${internal}${url}` });
      return res.end();
    }
    if (url === '/to-internal') {
      res.writeHead(302, { location: '/r/navigation' });
      return res.end();
    }
    if (url === '/meta') {
      res.setHeader('content-type', 'text/html');
      return res.end(`<meta http-equiv=refresh content="0;url=http://${internal}/meta">`);
    }
    if (url === '/sw.js') {
      res.setHeader('content-type', 'text/javascript');
      return res.end(`fetch('http://${internal}/sw')`);
    }
    res.setHeader('content-type', 'text/html');
    res.end(attacks);
  });
  site = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  for (const s of servers) {
    if ('closeAllConnections' in s) s.closeAllConnections();
    s.close();
  }
  for (const s of sockets) s.close();
});

async function withBrowser(run: (session: BrowserSession, policy: Policy) => Promise<void>) {
  const policy = createNetworkPolicy({ startUrl: site });
  const session = await launchBrowser({
    version: 'test',
    network: policy,
    browserPath: process.env.AWC_BROWSER_PATH,
  });
  try {
    await run(session, policy);
  } finally {
    await session.close();
  }
}
type Policy = ReturnType<typeof createNetworkPolicy>;

describe('browser network isolation', () => {
  it('a hostile page reaches nothing on a private origin', async () => {
    reached.length = 0;
    await withBrowser(async (session, policy) => {
      const page = await session.newPage();
      const loaded = await loadPage(page, `${site}/`, { timeoutMs: 15_000, axe: false });
      expect(loaded.error).toBeUndefined();
      await page.waitForTimeout(2000);
      expect(reached).toEqual([]);
      expect(policy.blocked.length).toBeGreaterThan(0);
    });
  }, 60_000);

  it('redirects and script navigations to a private origin fail with the reason', async () => {
    reached.length = 0;
    await withBrowser(async (session, policy) => {
      for (const path of ['/to-internal', '/meta']) {
        const loaded = await loadPage(await session.newPage(), `${site}${path}`, {
          timeoutMs: 15_000,
          axe: false,
          blocked: policy.blocked,
        });
        expect(loaded.error, path).toMatch(/blocked by network policy: 127\.0\.0\.2/);
        expect(loaded.data.title).toBe('');
      }
    });
    expect(reached).toEqual([]);
  }, 60_000);

  it('link-local and private destinations go to the proxy and are refused', async () => {
    await withBrowser(async (session, policy) => {
      for (const url of [
        'http://169.254.169.254/latest',
        'http://[::1]:8999/',
        'https://10.0.0.1/',
      ]) {
        const loaded = await loadPage(await session.newPage(), url, {
          timeoutMs: 10_000,
          axe: false,
          blocked: policy.blocked,
        });
        expect(loaded.error, url).toMatch(/blocked by network policy/);
      }
    });
  }, 60_000);

  it('a scan whose start URL redirects to a private origin reports nothing from it', async () => {
    reached.length = 0;
    const result = await scan({
      url: `${site}/to-internal`,
      pages: 2,
      browserPath: process.env.AWC_BROWSER_PATH,
      screenshots: false,
    });
    expect(reached).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('SECRET-internal');
    expect(result.pages[0]?.error).toMatch(/blocked by network policy/);
  }, 90_000);

  it('a listed private origin is reachable over HTTP and WebSocket', async () => {
    reached.length = 0;
    const policy = createNetworkPolicy({
      startUrl: site,
      allowPrivateOrigins: [`http://${internal}`],
    });
    const session = await launchBrowser({
      version: 'test',
      network: policy,
      browserPath: process.env.AWC_BROWSER_PATH,
    });
    try {
      const page = await session.newPage();
      await loadPage(page, `${site}/`, { timeoutMs: 15_000, axe: false });
      expect(reached).toEqual(expect.arrayContaining(['HTTP /img', 'WS /ws', 'HTTP /direct']));
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe('DNS rebinding', () => {
  it('a name that turns private after the first answer still reaches only that answer', async () => {
    const hits: string[] = [];
    const port = await http((req, res) => {
      hits.push(req.url ?? '');
      res.setHeader('content-type', 'text/html');
      res.end(
        `<title>first</title><script>fetch('/again'); new WebSocket('ws://rebind.test:' + location.port + '/ws')</script>`,
      );
    });
    const rebound: string[] = [];
    await listen(
      createServer((req, res) => {
        rebound.push(req.url ?? '');
        res.end('<title>SECRET-internal</title>');
      }),
      INTERNAL,
    ).then(() => {});
    let answers = 0;
    const policy = createNetworkPolicy({
      startUrl: `http://rebind.test:${port}/`,
      allowPrivateNetwork: true,
      // Other names (a system Chromium asks for Google hosts in the background) do not resolve.
      resolver: async (host) =>
        host === 'rebind.test' ? [{ address: answers++ ? INTERNAL : '127.0.0.1', family: 4 }] : [],
    });
    const session = await launchBrowser({
      version: 'test',
      network: policy,
      browserPath: process.env.AWC_BROWSER_PATH,
    });
    try {
      const page = await session.newPage();
      for (let i = 0; i < 2; i++) {
        const loaded = await loadPage(page, `http://rebind.test:${port}/`, {
          timeoutMs: 15_000,
          axe: false,
        });
        expect(loaded.data.title).toBe('first');
      }
      await safeFetch(`http://rebind.test:${port}/probe`, {
        policy,
        maxBytes: 100,
        timeoutMs: 5000,
      });
    } finally {
      await session.close();
    }
    expect(answers).toBe(1);
    expect(hits).toEqual(expect.arrayContaining(['/', '/again', '/probe']));
    expect(rebound).toEqual([]);
  }, 60_000);
});

describe('guard proxy', () => {
  it('fails closed: with the proxy gone the browser reaches nothing', async () => {
    reached.length = 0;
    const policy = createNetworkPolicy({ allowPrivateOrigins: [`http://${internal}`] });
    const proxy = await startGuardProxy(policy);
    const browser = await chromium.launch({
      executablePath: process.env.AWC_BROWSER_PATH,
      proxy: { server: proxy.url, bypass: '<-loopback>' },
    });
    try {
      await proxy.close();
      const page = await browser.newPage();
      await expect(page.goto(`http://${internal}/after`, { timeout: 10_000 })).rejects.toThrow(
        /ERR_PROXY_CONNECTION_FAILED/,
      );
      expect(reached).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it.each([
    ['a tunnel', (to: string) => `CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`],
    ['a request', (to: string) => `GET http://${to}/ HTTP/1.1\r\nHost: ${to}\r\n\r\n`],
  ])('drops %s whose connection was closed while the name resolved', async (_label, request) => {
    let connections = 0;
    const port = await listen(
      createTcpServer((socket) => {
        connections++;
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
      }),
      '127.0.0.1',
    );
    let asked = () => {};
    let answer = () => {};
    const resolving = new Promise<void>((r) => {
      asked = r;
    });
    const answered = new Promise<void>((r) => {
      answer = r;
    });
    const proxy = await startGuardProxy({
      blocked: [],
      resolve: async () => {
        asked();
        await answered;
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    const uncaught: Error[] = [];
    const record = (error: Error) => uncaught.push(error);
    process.on('uncaughtException', record);
    const client = connect(Number(new URL(proxy.url).port), '127.0.0.1');
    client.on('error', () => {});
    client.write(request(`site.test:${port}`));
    await resolving;
    await proxy.close();
    // The proxy's side of the connection finishes closing before the name resolves.
    await new Promise((r) => setTimeout(r, 100));
    answer();
    // Long enough for a connection that should not happen, and for what it would throw.
    await new Promise((r) => setTimeout(r, 300));
    process.off('uncaughtException', record);
    expect(uncaught).toEqual([]);
    expect(connections).toBe(0);
  });

  it('survives a tunnel whose browser side is destroyed as the connection opens', async () => {
    const port = await listen(
      createTcpServer((socket) => socket.on('error', () => {})),
      '127.0.0.1',
    );
    const proxy = await startGuardProxy({
      blocked: [],
      resolve: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    // A write to a socket the browser has reset destroys it at once; that timing cannot be
    // arranged from outside, so the proxy's own answer to CONNECT does it here.
    const write = Socket.prototype.write;
    let destroyed = false;
    const spy = vi.spyOn(Socket.prototype, 'write').mockImplementation(function (
      this: Socket,
      ...args: unknown[]
    ) {
      if (String(args[0]).startsWith('HTTP/1.1 200 Connection Established')) {
        destroyed = true;
        this.destroy();
        return false;
      }
      return Reflect.apply(write, this, args) as boolean;
    } as typeof write);
    const uncaught: Error[] = [];
    const record = (error: Error) => uncaught.push(error);
    process.on('uncaughtException', record);
    const client = connect(Number(new URL(proxy.url).port), '127.0.0.1');
    client.on('error', () => {});
    try {
      client.write(`CONNECT site.test:${port} HTTP/1.1\r\nHost: site.test:${port}\r\n\r\n`);
      await new Promise((r) => setTimeout(r, 300));
      expect(destroyed).toBe(true);
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', record);
      spy.mockRestore();
      client.destroy();
      await proxy.close();
    }
  });
});
