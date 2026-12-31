import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  createRobotsBudget,
  globMatch,
  PROBE_MAX_BYTES,
  parseRobots,
  probeSite,
  ROBOTS_MAX_PATH,
  robotsAllows,
  robotsState,
} from '../../src/browser/probes.js';
import { ALL_CHECKS, type CheckContext, runChecks } from '../../src/checks/index.js';
import { createNetworkPolicy } from '../../src/net/policy.js';
import { MAX_CANDIDATES, pickPagesToScan } from '../../src/scanner.js';

const allows = (txt: string, path: string, agent = 'ClaudeBot') =>
  robotsAllows(parseRobots(txt), agent, path);
const star = (rules: string) => `User-agent: *\n${rules}\n`;

describe('RFC 9309 section 2.2.1: groups', () => {
  it('combines every group that matches', () => {
    const txt = 'User-agent: claudebot\nAllow: /a\n\nUser-agent: claudebot\nDisallow: /\n';
    expect(allows(txt, '/x').allowed).toBe(false);
    expect(allows(txt, '/a/1').allowed).toBe(true);
  });

  it('matches the token as a case-insensitive substring of the agent', () => {
    expect(
      allows('User-agent: a\nAllow: /\n\nUser-agent: *\nDisallow: /\n', '/x', 'AgenticWebCheck'),
    ).toEqual({ allowed: true, group: 'a' });
    expect(allows('User-agent: bot\nDisallow: /\n', '/x')).toEqual({
      allowed: false,
      group: 'bot',
    });
    expect(allows('User-agent: CLAUDEBOT\nDisallow: /\n', '/x', 'claudebot').allowed).toBe(false);
  });

  it('merges "claude" and "claude-user"; allow wins the tie between equal rules', () => {
    const txt = 'User-agent: claude\nAllow: /\n\nUser-agent: claude-user\nDisallow: /\n';
    expect(allows(txt, '/x', 'Claude-User')).toEqual({
      allowed: true,
      group: 'claude,claude-user',
    });
  });

  it('uses "*" only when no specific group matches', () => {
    const txt = 'User-agent: *\nDisallow: /\n\nUser-agent: claudebot\nDisallow: /only\n';
    expect(allows(txt, '/x').allowed).toBe(true);
    expect(allows(txt, '/x', 'GPTBot').allowed).toBe(false);
  });

  it('ignores empty user-agent values and cuts a version off the token', () => {
    const empty = 'User-agent: *\nDisallow: /\n\nUser-agent:\nDisallow:\nAllow: /\n';
    expect(allows(empty, '/x')).toEqual({ allowed: false, group: '*' });
    const versioned = 'User-agent: *\nAllow: /\n\nUser-agent: ClaudeBot/1.0\nDisallow: /\n';
    expect(allows(versioned, '/x')).toEqual({ allowed: false, group: 'claudebot' });
  });

  it('other records do not split a group, and a BOM is ignored', () => {
    const txt =
      '\uFEFFUser-agent: a\nSitemap: https://x.test/s.xml\nCrawl-delay: 1\nUser-agent: b\nDisallow: /x\n';
    expect(parseRobots(txt).groups).toEqual([{ agents: ['a', 'b'], disallow: ['/x'], allow: [] }]);
  });
});

describe('RFC 9309 section 2.2.2: paths', () => {
  it.each([
    ['/a%62', '/ab', false],
    ['/ab', '/a%62', false],
    ['/café', '/caf%C3%A9', false],
    ['/caf%c3%a9', '/café', false],
    ['/a%2Fb', '/a/b', true],
    ['/a/b', '/a%2Fb', true],
    ['/a%2fb', '/a%2Fb', false],
    ['/*?session=', '/page?session=1', false],
    ['/page$', '/page?x=1', true],
    ['/file%2A', '/file*', false],
    ['/file%2A', '/fileX', true],
    ['/price$usd', '/price$usd', false],
    ['/price%24', '/price$', false],
    ['/a b', '/a%20b', false],
  ])('Disallow: %s against %s is allowed=%s', (rule, path, allowed) => {
    expect(allows(star(`Disallow: ${rule}`), path).allowed).toBe(allowed);
  });

  it('the most specific rule wins', () => {
    const txt = star('Allow: /p\nDisallow: /p/secret');
    expect(allows(txt, '/p/secret/1').allowed).toBe(false);
    expect(allows(txt, '/p/other').allowed).toBe(true);
  });
});

describe('bounded matching', () => {
  // The previous greedy matcher, kept as an oracle.
  function greedy(pattern: string, path: string): boolean {
    const anchored = pattern.endsWith('$');
    const pat = anchored ? pattern.slice(0, -1) : pattern;
    let p = 0;
    let t = 0;
    let starP = -1;
    let starT = -1;
    while (t < path.length) {
      if (p < pat.length && pat[p] === '*') {
        starP = p++;
        starT = t;
      } else if (p < pat.length && pat[p] === path[t]) {
        p++;
        t++;
      } else if (p === pat.length && !anchored) return true;
      else if (starP >= 0) {
        p = starP + 1;
        t = ++starT;
      } else return false;
    }
    while (p < pat.length && pat[p] === '*') p++;
    return p === pat.length;
  }

  it('agrees with the previous matcher on 60,000 random pairs', () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const word = (alphabet: string, max: number) =>
      Array.from({ length: rand(max) }, () => alphabet[rand(alphabet.length)]).join('');
    for (let i = 0; i < 60_000; i++) {
      const pattern = `${word('ab/*', 9)}${rand(3) === 0 ? '$' : ''}`;
      const path = word('ab/', 14);
      expect(globMatch(pattern, path), `${pattern} ~ ${path}`).toBe(greedy(pattern, path));
    }
  });

  const hostile = (rule: string, count: number) =>
    parseRobots(star(Array(count).fill(`Disallow: ${rule}`).join('\n')));

  it.each([
    ['many rules', '/*b', 36_000],
    ['long repeated prefix', `/*${'a'.repeat(1000)}b`, 500],
    ['many wildcards', `/${'*a'.repeat(500)}b`, 400],
  ])('%s stays within the work budget', (_label, rule, count) => {
    const rules = hostile(rule, count);
    const path = `/${'a'.repeat(ROBOTS_MAX_PATH - 1)}`;
    const budget = createRobotsBudget();
    const started = performance.now();
    let last = robotsAllows(rules, 'x', path, budget);
    for (let i = 0; i < MAX_CANDIDATES; i++) last = robotsAllows(rules, 'x', path, budget);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(last).toMatchObject({ allowed: false, undecided: true });
  });

  it('an exhausted budget is never "allowed"', () => {
    const rules = parseRobots(star('Disallow: /zzz'));
    expect(robotsAllows(rules, 'x', '/a', { left: 0 })).toMatchObject({
      allowed: false,
      undecided: true,
    });
  });

  it('checks at most 200 unique candidates, best first', () => {
    const nodes = Array.from({ length: 1000 }, (_, i) => ({
      role: 'link',
      name: i === 999 ? 'Contact' : 'x',
      url: `/p${i}`,
      ref: `e${i}`,
    }));
    const start = {
      finalUrl: 'https://site.test/',
      snapshot: { nodes },
    } as unknown as Parameters<typeof pickPagesToScan>[0];
    const asked: string[] = [];
    pickPagesToScan(start, 5, (u) => {
      asked.push(u);
      return false;
    });
    expect(asked).toHaveLength(MAX_CANDIDATES);
    expect(asked[0]).toBe('https://site.test/p999');
  });
});

async function probes(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    return await probeSite(url, 'ua', { policy: createNetworkPolicy({ startUrl: url }) });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function runCheck(id: string, p: Awaited<ReturnType<typeof probes>>, url?: string) {
  const def = ALL_CHECKS.find((c) => c.id === id);
  if (!def) throw new Error(id);
  const ctx = {
    options: { url: url ?? p.robots.url },
    start: { finalUrl: url ?? p.rawHtml.url, data: {} },
    probes: p,
  } as unknown as CheckContext;
  return def.run(ctx);
}

describe('RFC 9309 section 2.3: access results', () => {
  const status = (code: number) =>
    probes((q, res) => {
      res.statusCode = q.url === '/robots.txt' ? code : 404;
      res.end('User-agent: *\nDisallow: /\nSitemap: https://x.test/s.xml\n');
    });

  it.each([400, 401, 403, 404, 410, 429])('%d means no rules', async (code) => {
    const p = await status(code);
    expect(robotsState(p.robots)).toBe('unavailable');
    expect(await runCheck('robots-agent-access', p)).toMatchObject({ status: 'pass' });
  });

  it.each([500, 502, 503])('%d means complete disallow', async (code) => {
    const p = await status(code);
    expect(robotsState(p.robots)).toBe('unreachable');
    expect(await runCheck('robots-agent-access', p)).toMatchObject({ status: 'fail' });
    // the body of an error response is not read for a Sitemap line
    expect(await runCheck('sitemap', p)).toMatchObject({ status: 'warn' });
  });

  it('a network error means complete disallow and only warns in the check', async () => {
    const p = await probes((q, res) => {
      if (q.url === '/robots.txt') return q.socket.destroy();
      res.statusCode = 404;
      res.end();
    });
    expect(robotsState(p.robots)).toBe('unreachable');
    expect(await runCheck('robots-agent-access', p)).toMatchObject({ status: 'warn' });
  });

  it('follows five redirects; more warns and requests nothing else', async () => {
    const chain = (n: number) =>
      probes((q, res) => {
        const hop = q.url === '/robots.txt' ? 0 : Number(q.url?.match(/^\/r(\d+)$/)?.[1] ?? -1);
        if (hop >= 0 && hop < n) res.writeHead(301, { location: `/r${hop + 1}` });
        res.end(hop === n ? 'User-agent: *\nDisallow: /\n' : '');
      });
    const five = await chain(5);
    expect(robotsState(five.robots)).toBe('rules');
    expect(parseRobots(five.robots.body).groups[0]?.disallow).toEqual(['/']);
    const six = await chain(6);
    expect(robotsState(six.robots)).toBe('redirect-limit');
    expect(await runCheck('robots-agent-access', six)).toMatchObject({ status: 'warn' });
    for (const probe of [six.sitemap, six.llmsTxt, six.agentCard, six.rawHtml])
      expect(probe.skipped).toBe(true);
    // A challenge the browser saw is still reported, although the plain copy was not requested.
    const challenge = ALL_CHECKS.find((c) => c.id === 'challenge-or-bot-wall');
    const start = {
      url: 'http://x.test/',
      finalUrl: 'http://x.test/',
      status: 200,
      data: { title: 'Just a moment...', challengeMarkers: ['cf-challenge'] },
    };
    const [result] = await runChecks([challenge as (typeof ALL_CHECKS)[number]], {
      options: { url: start.url },
      pages: [start],
      start,
      probes: six,
    } as unknown as Parameters<typeof runChecks>[1]);
    expect(result?.status).toBe('fail');
  });

  it('a redirect the network policy refuses is unreachable, not "no rules"', async () => {
    const p = await probes((q, res) => {
      res.writeHead(q.url === '/robots.txt' ? 302 : 404, { location: 'http://127.0.0.2:1/r' });
      res.end();
    });
    expect(robotsState(p.robots)).toBe('unreachable');
  });

  it('reads at least 500 KiB', async () => {
    expect(PROBE_MAX_BYTES.robots).toBeGreaterThanOrEqual(500 * 1024);
    const pad = `# ${'x'.repeat(98)}\n`.repeat(4990);
    const p = await probes((_q, res) => res.end(`${pad}User-agent: *\nDisallow: /late\n`));
    expect(p.robots.truncatedAt).toBeUndefined();
    expect(parseRobots(p.robots.body).groups[0]?.disallow).toEqual(['/late']);
  });

  it('a path that cannot be evaluated never passes the check', async () => {
    const p = await probes((_q, res) => res.end(star('Disallow: /nothing')));
    const long = `${p.rawHtml.url}${'a'.repeat(ROBOTS_MAX_PATH + 1)}`;
    expect(await runCheck('robots-agent-access', p, long)).toMatchObject({ status: 'warn' });
  });
});
