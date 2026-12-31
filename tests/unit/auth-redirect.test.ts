/**
 * Credentials and redirects: the LLM request (API key in `authorization` or `x-api-key`) follows no
 * redirect, and the scan's own requests carry no credential to anyone. The keys here are made up.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { afterAll, describe, expect, it } from 'vitest';
import { safeFetch } from '../../src/net/fetch.js';
import { createNetworkPolicy } from '../../src/net/policy.js';
import { normaliseInputUrl } from '../../src/scanner.js';
import { createProvider } from '../../src/tasks/llm-provider.js';

const KEY = 'fake-key-for-tests';
const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

/** A server that records the headers of every request it receives. */
async function serve(status = 200, location?: (seen: number) => string | undefined) {
  const seen: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    const to = location?.(seen.length);
    res.writeHead(to ? status : 200, to ? { location: to } : {});
    res.end('{}');
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}

const CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'proxy-authorization', 'cookie'];
const complete = (provider: 'openai' | 'anthropic', baseUrl: string) =>
  createProvider({ provider, model: 'm', apiKey: KEY, baseUrl }).complete('s', [], []);

describe.each([
  ['openai', 'authorization', `Bearer ${KEY}`],
  ['anthropic', 'x-api-key', KEY],
] as const)('%s provider', (provider, header, value) => {
  it.each([301, 302, 303, 307, 308])(
    'sends the key to the configured endpoint only when it answers %d',
    async (status) => {
      const other = await serve();
      const endpoint = await serve(status, () => `${other.url}/steal`);
      const error = await complete(provider, endpoint.url).then(
        () => '',
        (e: Error) => e.message,
      );
      expect(error).toContain('redirect');
      expect(error).not.toContain(KEY);
      expect(endpoint.seen).toHaveLength(1);
      expect(endpoint.seen[0]?.[header]).toBe(value);
      expect(other.seen).toHaveLength(0);
    },
  );

  it('does not follow a redirect on the same origin either', async () => {
    const endpoint = await serve(307, (n) => (n === 1 ? '/again' : undefined));
    await expect(complete(provider, endpoint.url)).rejects.toThrow('redirect');
    expect(endpoint.seen).toHaveLength(1);
  });

  it('sends no other credential header', async () => {
    const endpoint = await serve();
    await complete(provider, endpoint.url);
    for (const name of CREDENTIAL_HEADERS.filter((n) => n !== header))
      expect(endpoint.seen[0]?.[name]).toBeUndefined();
  });
});

describe('the scan', () => {
  it('drops credentials written in the start URL', () => {
    expect(normaliseInputUrl('https://user:word@example.test/a')).toBe('https://example.test/a');
  });

  it('sends no credential header along a redirect to another authority', async () => {
    const other = await serve();
    const site = await serve(302, () => `${other.url}/next`);
    await safeFetch(site.url, {
      policy: createNetworkPolicy({ startUrl: site.url, allowPrivateOrigins: [other.url] }),
      headers: { 'user-agent': 'test', accept: '*/*' },
      maxBytes: 100,
      timeoutMs: 5000,
    });
    expect(other.seen).toHaveLength(1);
    for (const name of CREDENTIAL_HEADERS) expect(other.seen[0]?.[name]).toBeUndefined();
  });
});
