import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { INJECTION_PATTERNS, SECRET_PATTERNS } from '../../src/browser/page-data.js';
import { createProvider } from '../../src/tasks/llm-provider.js';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});
async function serve(handler: RequestListener, host: string) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, host, r));
  return `http://${host}:${(server.address() as AddressInfo).port}`;
}

describe('LLM requests never follow a redirect', () => {
  it.each(['anthropic', 'openai'] as const)(
    '%s: the key reaches no other server',
    async (provider) => {
      for (const status of [301, 302, 303, 307, 308]) {
        const received: IncomingHttpHeaders[] = [];
        const other = await serve((q, res) => {
          received.push(q.headers);
          res.end('{}');
        }, '127.0.0.2');
        const endpoint = await serve((_q, res) => {
          res.writeHead(status, { location: `${other}/v1` });
          res.end();
        }, '127.0.0.1');
        const llm = createProvider({ provider, model: 'm', apiKey: 'test-key', baseUrl: endpoint });
        await expect(llm.complete('s', [{ role: 'user', text: 'u' }], [])).rejects.toThrow(
          /LLM provider request failed: .*redirect/,
        );
        expect(received, String(status)).toEqual([]);
      }
    },
  );
});

describe('in-page patterns stay linear on hostile text', () => {
  const units = [
    '-eyJ',
    'eyJ.',
    '-sk',
    '-sk-ant-',
    '-xoxb-',
    'visit ',
    'ignore ',
    'a model ',
    "don't tell ",
  ];
  const inputs = units.flatMap((u) => {
    const run = u.repeat(Math.ceil(400_000 / u.length));
    return [run, `${run}${'-'.repeat(100_000)}`];
  });

  it.each([...SECRET_PATTERNS.map((p) => p.regex), ...INJECTION_PATTERNS])('%s', (source) => {
    for (const input of inputs) {
      const started = performance.now();
      const re = new RegExp(source, 'g');
      for (let i = 0; i < 3 && re.exec(input); i++);
      expect(performance.now() - started, input.slice(0, 12)).toBeLessThan(1500);
    }
  });

  it('still detects ordinary tokens', () => {
    const find = (name: string, text: string) =>
      new RegExp(SECRET_PATTERNS.find((p) => p.name === name)?.regex ?? '(?!)').test(text);
    expect(find('openai-key', `k=sk-proj-${'A1b2'.repeat(40)};`)).toBe(true);
    expect(find('anthropic-key', `"sk-ant-api03-${'A1b2'.repeat(25)}"`)).toBe(true);
    expect(find('slack-token', 'xoxb-123456789012-abcdefghij')).toBe(true);
    expect(find('jwt', `Bearer eyJ${'a'.repeat(30)}.eyJ${'b'.repeat(900)}.${'c'.repeat(43)}`)).toBe(
      true,
    );
  });
});
