import { execFile } from 'node:child_process';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { probeSite } from '../../src/browser/probes.js';
import { isPublicAddress } from '../../src/net/address.js';
import { safeFetch, TooManyRedirectsError } from '../../src/net/fetch.js';
import { BlockedDestinationError, createNetworkPolicy } from '../../src/net/policy.js';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
});

async function serve(handler: RequestListener, host = '127.0.0.1') {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, host, r));
  const { port } = server.address() as AddressInfo;
  return { port, url: `http://${host}:${port}` };
}
const redirect =
  (to: string): RequestListener =>
  (_q, res) => {
    res.writeHead(302, { location: to });
    res.end();
  };
/** A server on another loopback address that records what reaches it. */
async function internalService() {
  const hits: string[] = [];
  const s = await serve((q, res) => {
    hits.push(q.url ?? '');
    res.end('SECRET');
  }, '127.0.0.2');
  return { ...s, hits };
}
const get = (url: string, policy = createNetworkPolicy({ startUrl: url }), maxBytes = 1000) =>
  safeFetch(url, { policy, maxBytes, timeoutMs: 5000 });

describe('address classification', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.100.100.200',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '168.63.129.16',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    '::ffff:8.8.8.8',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001::1',
    '2001:db8::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%eth0',
    'ff02::1',
    'not-an-address',
  ])('%s is not public', (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '93.184.215.14',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '2a00:1450:4003::200e',
  ])('%s is public', (ip) => expect(isPublicAddress(ip)).toBe(true));
});

describe('network policy', () => {
  const resolver = async (host: string) => {
    const table: Record<string, string[]> = {
      'public.test': ['93.184.215.14'],
      'intranet.test': ['10.0.0.5'],
      'mixed.test': ['93.184.215.14', '127.0.0.1'],
    };
    return (table[host] ?? []).map((address) => ({ address, family: 4 as const }));
  };
  const refused = (p: Promise<unknown>) => expect(p).rejects.toThrow(BlockedDestinationError);

  it('allows the exact start origin for localhost and IP literals, and nothing else', async () => {
    for (const startUrl of [
      'http://localhost:3000/',
      'http://127.0.0.1:3000/',
      'http://[::1]:3000/',
    ])
      await expect(
        createNetworkPolicy({ startUrl }).resolve(new URL(startUrl).hostname, 3000),
      ).resolves.toBeTruthy();
    const policy = createNetworkPolicy({ startUrl: 'http://127.0.0.1:3000/' });
    await refused(policy.resolve('127.0.0.1', 3001));
    await refused(policy.resolve('127.0.0.2', 3000));
    await refused(policy.resolve('localhost', 3000));
    await refused(policy.resolve('169.254.169.254', 80));
    await refused(policy.resolve('[::1]', 3000));
    expect(policy.blocked.map((b) => b.port)).toEqual([3001, 3000, 3000, 80, 3000]);
  });

  it('refuses a DNS name that resolves to a private address, even as the start URL', async () => {
    const policy = createNetworkPolicy({ startUrl: 'http://intranet.test/', resolver });
    await refused(policy.resolve('intranet.test', 80));
    await refused(
      createNetworkPolicy({ startUrl: 'http://mixed.test/', resolver }).resolve('mixed.test', 80),
    );
  });

  it('allowPrivateNetwork covers the start origin only', async () => {
    const policy = createNetworkPolicy({
      startUrl: 'http://intranet.test/',
      allowPrivateNetwork: true,
      resolver,
    });
    await expect(policy.resolve('intranet.test', 80)).resolves.toBeTruthy();
    await refused(policy.resolve('intranet.test', 8080));
    await refused(policy.resolve('10.0.0.5', 80));
    await refused(policy.resolve('127.0.0.1', 80));
  });

  it('listed origins are allowed by exact host and port', async () => {
    const policy = createNetworkPolicy({
      startUrl: 'https://public.test/',
      allowPrivateOrigins: ['http://10.0.0.5:8080'],
      resolver,
    });
    await expect(policy.resolve('10.0.0.5', 8080)).resolves.toBeTruthy();
    await refused(policy.resolve('10.0.0.5', 8081));
    await refused(policy.resolve('10.0.0.6', 8080));
    expect(() => createNetworkPolicy({ allowPrivateOrigins: ['file:///etc'] })).toThrow();
  });

  it('pins the first DNS answer, so a later private answer is never used', async () => {
    let calls = 0;
    const policy = createNetworkPolicy({
      resolver: async () => [{ address: calls++ ? '127.0.0.1' : '93.184.215.14', family: 4 }],
    });
    const first = await policy.resolve('rebind.test', 80);
    const second = await policy.resolve('rebind.test', 80);
    expect(second).toEqual(first);
    expect(calls).toBe(1);
  });
});

describe('safeFetch: redirects', () => {
  it('never connects to a private destination reached through a redirect chain', async () => {
    const internal = await internalService();
    let hop2 = '';
    const site = await serve((q, res) => {
      res.writeHead(302, { location: q.url === '/one' ? '/two' : hop2 });
      res.end();
    });
    hop2 = `${internal.url}/admin`;
    await expect(get(`${site.url}/one`)).rejects.toThrow(BlockedDestinationError);
    for (const to of ['http://[::ffff:127.0.0.2]/', 'http://2130706434/', 'http://localhost:1/']) {
      const s = await serve(redirect(to));
      await expect(get(s.url), to).rejects.toThrow(BlockedDestinationError);
    }
    expect(internal.hits).toEqual([]);
  });

  it('follows redirects to an authorised origin, across authorities', async () => {
    const other = await serve((_q, res) => res.end('over here'));
    const site = await serve(redirect(`${other.url}/x`));
    const policy = createNetworkPolicy({
      startUrl: site.url,
      allowPrivateOrigins: [other.url],
    });
    const out = await get(site.url, policy);
    expect(out.body.toString()).toBe('over here');
    expect(out.finalUrl).toBe(`${other.url}/x`);
  });

  it('follows five redirects and gives up after that', async () => {
    const chain = (n: number) =>
      serve((q, res) => {
        const i = Number(q.url?.slice(1) || 0);
        if (i < n) res.writeHead(302, { location: `/${i + 1}` });
        res.end('done');
      });
    await expect(get((await chain(5)).url)).resolves.toMatchObject({ status: 200 });
    await expect(get((await chain(6)).url)).rejects.toThrow(TooManyRedirectsError);
  });

  it('refuses other protocols', async () => {
    const s = await serve(redirect('file:///etc/passwd'));
    await expect(get(s.url)).rejects.toThrow(/unsupported protocol/);
  });

  it('every probe obeys the policy', async () => {
    const internal = await internalService();
    const site = await serve((q, res) => redirect(`${internal.url}${q.url}`)(q, res));
    const probes = await probeSite(`${site.url}/`, 'ua', {
      policy: createNetworkPolicy({ startUrl: site.url }),
    });
    for (const p of Object.values(probes)) {
      expect(p.status).toBeNull();
      expect(p.error).toMatch(/blocked by network policy/);
      expect(p.body).toBe('');
    }
    expect(internal.hits).toEqual([]);
  });
});

describe('safeFetch: bounded bodies', () => {
  const big = Buffer.alloc(8 * 1024 * 1024, 'a');
  const encodings: [string, Buffer][] = [
    ['gzip', gzipSync(big)],
    ['br', brotliCompressSync(big)],
    ['deflate', deflateSync(big)],
    ['gzip, br', brotliCompressSync(gzipSync(big))],
  ];

  it.each(encodings)('stops a %s expansion at the limit', async (encoding, data) => {
    const s = await serve((_q, res) => {
      res.setHeader('content-encoding', encoding);
      res.end(data);
    });
    const out = await get(s.url);
    expect(out.body.length).toBe(1000);
    expect(out.truncated).toBe(true);
  });

  it('counts decompressed bytes: exactly the limit is complete, one more is truncated', async () => {
    for (const [size, truncated] of [
      [1000, false],
      [1001, true],
    ] as const) {
      const s = await serve((_q, res) => {
        res.setHeader('content-encoding', 'gzip');
        res.end(gzipSync(Buffer.alloc(size, 'b')));
      });
      expect(await get(s.url)).toMatchObject({ truncated });
    }
  });

  it('ends an endless chunked response at the limit', async () => {
    const s = await serve((_q, res) => {
      const chunk = Buffer.alloc(16 * 1024, 'c');
      const write = () => {
        while (!res.destroyed && res.write(chunk));
        if (!res.destroyed) res.once('drain', write);
      };
      write();
    });
    const out = await get(s.url, undefined, 100_000);
    expect(out.body.length).toBe(100_000);
    expect(out.truncated).toBe(true);
  });

  it('times out a response that never produces data', async () => {
    const s = await serve((_q, res) => res.writeHead(200).flushHeaders());
    await expect(
      safeFetch(s.url, {
        policy: createNetworkPolicy({ startUrl: s.url }),
        maxBytes: 10,
        timeoutMs: 300,
      }),
    ).rejects.toThrow();
  });

  it('rejects an unknown content encoding', async () => {
    const s = await serve((_q, res) => {
      res.setHeader('content-encoding', 'zstd');
      res.end('x');
    });
    await expect(get(s.url)).rejects.toThrow(/unsupported content encoding/);
  });

  it('keeps memory flat while six probes receive 512 MiB bombs', async () => {
    const bomb = gzipSync(Buffer.alloc(512 * 1024 * 1024, 'a'), { level: 9 });
    const s = await serve((_q, res) => {
      res.setHeader('content-encoding', 'gzip');
      res.end(bomb);
    });
    const root = fileURLToPath(new URL('../..', import.meta.url));
    const script = `
      import { safeFetch } from './src/net/fetch.ts';
      import { createNetworkPolicy } from './src/net/policy.ts';
      const url = ${JSON.stringify(s.url)};
      const policy = createNetworkPolicy({ startUrl: url });
      const before = process.resourceUsage().maxRSS;
      const all = await Promise.all(Array.from({ length: 6 }, () =>
        safeFetch(url, { policy, maxBytes: 2_000_000, timeoutMs: 20_000 })));
      console.log(JSON.stringify({ sizes: all.map((r) => r.body.length),
        grownMiB: (process.resourceUsage().maxRSS - before) / 1024 }));
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--max-old-space-size=64', '--import', 'tsx', '--input-type=module', '-e', script],
      { cwd: root },
    );
    const out = JSON.parse(stdout) as { sizes: number[]; grownMiB: number };
    expect(out.sizes).toEqual(Array(6).fill(2_000_000));
    expect(out.grownMiB).toBeLessThan(200);
  }, 60_000);
});

describe('an error answer with a body that cannot be decoded', () => {
  it('keeps its status', async () => {
    const { url } = await serve((_q, res) => {
      res.writeHead(404, { 'content-encoding': 'gzip' });
      res.end();
    });
    expect((await get(url)).status).toBe(404);
  });
});
