/**
 * Plain HTTP probes (no browser). Used for robots.txt, sitemap, llms.txt, well-known manifests and the
 * JS-disabled HTML baseline. All requests carry the tool's honest user agent and a short timeout.
 */

import { safeFetch, TooManyRedirectsError } from '../net/fetch.js';
import type { NetworkPolicy } from '../net/policy.js';

export interface ProbeResult {
  url: string;
  ok: boolean;
  status: number | null;
  contentType: string;
  body: string;
  /** Set when the response was longer than `maxBytes`: `body` holds only the first `truncatedAt` bytes. */
  truncatedAt?: number;
  /** The chain was longer than the redirect limit. */
  tooManyRedirects?: boolean;
  /** The request was never made. */
  skipped?: boolean;
  error?: string;
  ms: number;
}

export interface SiteProbes {
  robots: ProbeResult;
  sitemap: ProbeResult;
  llmsTxt: ProbeResult;
  agentCard: ProbeResult;
  ucp: ProbeResult;
  aiCatalog: ProbeResult;
  rawHtml: ProbeResult;
}

/**
 * Size caps applied to each probe body (bytes). Anything beyond the cap is not read by the checks;
 * the probe reports it in `truncatedAt` and the checks that depend on the full text say so instead
 * of judging a partial document as if it were complete. The body is read as a stream and reading
 * stops at the cap (decompressed bytes).
 */
export const PROBE_MAX_BYTES = {
  robots: 512_000, // RFC 9309 asks for at least 500 KiB
  sitemap: 50_000,
  llmsTxt: 200_000,
  manifest: 50_000,
  html: 2_000_000,
} as const;

export interface ProbeOptions {
  policy: NetworkPolicy;
  maxBytes?: number;
  timeoutMs?: number;
  accept?: string;
  insecure?: boolean;
}

export async function probe(
  url: string,
  userAgent: string,
  opts: ProbeOptions,
): Promise<ProbeResult> {
  const started = Date.now();
  const max = opts.maxBytes ?? 512_000;
  try {
    const res = await safeFetch(url, {
      policy: opts.policy,
      headers: { 'user-agent': userAgent, accept: opts.accept ?? '*/*' },
      maxBytes: max,
      timeoutMs: opts.timeoutMs ?? 10_000,
      insecure: opts.insecure,
    });
    return {
      url,
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      contentType: res.contentType,
      body: new TextDecoder('utf-8', { fatal: false }).decode(res.body),
      ...(res.truncated ? { truncatedAt: max } : {}),
      ms: Date.now() - started,
    };
  } catch (e) {
    return {
      url,
      ok: false,
      status: null,
      contentType: '',
      body: '',
      ...(e instanceof TooManyRedirectsError ? { tooManyRedirects: true } : {}),
      error: String((e as Error).message ?? e),
      ms: Date.now() - started,
    };
  }
}

export async function probeSite(
  pageUrl: string,
  userAgent: string,
  opts: { policy: NetworkPolicy; insecure?: boolean; log?: (m: string) => void },
): Promise<SiteProbes> {
  const origin = new URL(pageUrl).origin;
  const at = (p: string) => new URL(p, origin).toString();
  opts.log?.('probing robots.txt, sitemap, llms.txt, well-known manifests');
  const robots = await probe(at('/robots.txt'), userAgent, {
    ...opts,
    maxBytes: PROBE_MAX_BYTES.robots,
  });
  // robots.txt redirects past the limit: no rules can be known, so nothing else is requested.
  if (robots.tooManyRedirects) {
    const skipped = (url: string): ProbeResult => ({
      url,
      ok: false,
      status: null,
      contentType: '',
      body: '',
      skipped: true,
      error: 'not requested: robots.txt redirects too many times',
      ms: 0,
    });
    return {
      robots,
      sitemap: skipped(at('/sitemap.xml')),
      llmsTxt: skipped(at('/llms.txt')),
      agentCard: skipped(at('/.well-known/agent-card.json')),
      ucp: skipped(at('/.well-known/ucp')),
      aiCatalog: skipped(at('/ai-catalog.json')),
      rawHtml: skipped(pageUrl),
    };
  }
  const [sitemap, llmsTxt, agentCard, ucp, aiCatalog, rawHtml] = await Promise.all([
    probe(at('/sitemap.xml'), userAgent, { ...opts, maxBytes: PROBE_MAX_BYTES.sitemap }),
    probe(at('/llms.txt'), userAgent, { ...opts, maxBytes: PROBE_MAX_BYTES.llmsTxt }),
    probe(at('/.well-known/agent-card.json'), userAgent, {
      ...opts,
      maxBytes: PROBE_MAX_BYTES.manifest,
    }),
    probe(at('/.well-known/ucp'), userAgent, { ...opts, maxBytes: PROBE_MAX_BYTES.manifest }),
    probe(at('/ai-catalog.json'), userAgent, { ...opts, maxBytes: PROBE_MAX_BYTES.manifest }),
    probe(pageUrl, userAgent, {
      ...opts,
      maxBytes: PROBE_MAX_BYTES.html,
      accept: 'text/html,application/xhtml+xml',
    }),
  ]);
  // A cut robots.txt can end in the middle of a rule ("Disallow: /private" read as "Disallow: /"):
  // keep only complete lines. `truncatedAt` stays set so the checks still know the file was cut.
  // A line ends at CR, LF or CRLF (RFC 9309), so the cut is made after the last CR or LF.
  if (robots.truncatedAt) {
    const { body } = robots;
    robots.body = body.slice(0, Math.max(body.lastIndexOf('\n'), body.lastIndexOf('\r')) + 1);
  }
  return { robots, sitemap, llmsTxt, agentCard, ucp, aiCatalog, rawHtml };
}

/** ASCII-only lower-casing: unlike `toLowerCase()` it never changes the string length. */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

/**
 * Replace every `open ... close` span by a space; `open` and `close` are lower-case and matched
 * ASCII case-insensitively. An opener with no closer after it is left untouched. Same result as
 * `s.replace(/open[\s\S]*?close/gi, ' ')`, but linear: an unclosed opener ends the scan instead of
 * being retried from every later opener.
 */
function stripSpans(s: string, open: string, close: string): string {
  const lower = asciiLower(s);
  const parts: string[] = [];
  let pos = 0;
  for (;;) {
    const a = lower.indexOf(open, pos);
    if (a < 0) break;
    const b = lower.indexOf(close, a + open.length);
    if (b < 0) break;
    parts.push(s.slice(pos, a), ' ');
    pos = b + close.length;
  }
  parts.push(s.slice(pos));
  return parts.join('');
}

/** Replace every `<...>` (at least one character between the brackets) by a space; linear. */
function stripTags(s: string): string {
  const parts: string[] = [];
  let pos = 0;
  let from = 0;
  for (;;) {
    const a = s.indexOf('<', from);
    if (a < 0) break;
    const b = s.indexOf('>', a + 1);
    if (b < 0) break;
    if (b === a + 1) {
      from = a + 1;
      continue;
    }
    parts.push(s.slice(pos, a), ' ');
    pos = from = b + 1;
  }
  parts.push(s.slice(pos));
  return parts.join('');
}

/**
 * Visible-text estimate from raw HTML without executing scripts. Linear in the input size: the
 * original regex pipeline was quadratic on unclosed `<`, `<script`, `<style`, `<noscript` and
 * `<!--` (200,000 `<` took about 12 s). Output is identical to that pipeline.
 */
export function textFromHtml(html: string): string {
  let s = stripSpans(html, '<script', '</script>');
  s = stripSpans(s, '<style', '</style>');
  s = stripSpans(s, '<noscript', '</noscript>');
  s = stripSpans(s, '<!--', '-->');
  return stripTags(s)
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Number of markdown links `[text](target)` in `text`, counted left to right without overlap.
 * Same count as `(text.match(/\[[^\]]+\]\([^)]+\)/g) ?? []).length`, in linear time.
 */
export function countMarkdownLinks(text: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const open = text.indexOf('[', from);
    if (open < 0) break;
    const close = text.indexOf(']', open + 1);
    if (close < 0) break;
    if (close === open + 1 || text[close + 1] !== '(') {
      from = close + 1;
      continue;
    }
    const end = text.indexOf(')', close + 2);
    if (end < 0) break;
    from = close + 1;
    if (end === close + 2) continue;
    count++;
    from = end + 1;
  }
  return count;
}

/** True when a line of a robots.txt body starts with a `Sitemap:` directive; linear. */
export function hasSitemapDirective(robotsBody: string): boolean {
  return robotsBody.split(/\r\n|[\n\r\u2028\u2029]/).some((line) => /^\s*sitemap:/i.test(line));
}

export interface RobotsRules {
  groups: { agents: string[]; disallow: string[]; allow: string[] }[];
  sitemaps: string[];
  contentSignal: string | null;
}

export function parseRobots(body: string): RobotsRules {
  const groups: RobotsRules['groups'] = [];
  const sitemaps: string[] = [];
  let contentSignal: string | null = null;
  let current: RobotsRules['groups'][number] | null = null;
  let lastWasAgent = false;
  // RFC 9309: a line ends at CR, LF or CRLF.
  for (const rawLine of body.replace(/^\uFEFF/, '').split(/\r\n|[\n\r]/)) {
    const hash = rawLine.indexOf('#');
    const line = (hash < 0 ? rawLine : rawLine.slice(0, hash)).trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], disallow: [], allow: [] };
        groups.push(current);
      }
      // The product token ends at "/" or white space ("Bot/1.0" is "bot"); an empty one names nobody.
      const token = value.split(/[\s/]/, 1)[0]?.toLowerCase();
      if (token) current.agents.push(token);
      lastWasAgent = true;
      continue;
    }
    // Only rules close the run of user-agent lines; other records must not split a group.
    if (key === 'sitemap') sitemaps.push(value);
    else if (key === 'content-signal') contentSignal = value;
    else if (key === 'disallow' || key === 'allow') {
      lastWasAgent = false;
      current?.[key].push(value);
    }
  }
  return { groups, sitemaps, contentSignal };
}

/** Longest path (with query) that robots rules are evaluated against. */
export const ROBOTS_MAX_PATH = 2048;
/** Comparison steps all robots evaluations of one caller may spend together. */
export const ROBOTS_WORK_BUDGET = 20_000_000;

export interface WorkBudget {
  left: number;
}
export const createRobotsBudget = (steps = ROBOTS_WORK_BUDGET): WorkBudget => ({ left: steps });

export interface RobotsVerdict {
  allowed: boolean;
  group: string | null;
  /** The path is too long or the budget ran out: `allowed` is false but no rule was shown to match. */
  undecided?: true;
}

const UTF8 = new TextEncoder();
const percent = (byte: number) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;

/**
 * Comparison form of RFC 9309 section 2.2.2: non-ASCII and unsafe characters percent-encoded,
 * encoded unreserved characters decoded, reserved characters left as written (so "%2F" never
 * equals "/").
 */
export function normaliseRobotsPath(value: string): string {
  return value.replace(
    /%([0-9a-fA-F]{2})|[^\x21-\x7e]+|["<>\\^`{|}]/g,
    (match, hex: string | undefined) => {
      if (hex === undefined) return Array.from(UTF8.encode(match), percent).join('');
      const byte = Number.parseInt(hex, 16);
      const char = String.fromCharCode(byte);
      return /[A-Za-z0-9\-._~]/.test(char) ? char : percent(byte);
    },
  );
}

interface Pattern {
  /** Literal pieces between the "*" wildcards, with their KMP failure tables. */
  segments: { text: string; fail: Int32Array }[];
  anchored: boolean;
  literalLength: number;
}

function compilePattern(pattern: string): Pattern {
  const anchored = pattern.endsWith('$');
  const segments = (anchored ? pattern.slice(0, -1) : pattern).split('*').map((text) => {
    const fail = new Int32Array(text.length);
    for (let i = 1, k = 0; i < text.length; i++) {
      while (k > 0 && text[i] !== text[k]) k = fail[k - 1] as number;
      if (text[i] === text[k]) k++;
      fail[i] = k;
    }
    return { text, fail };
  });
  return { segments, anchored, literalLength: segments.reduce((n, s) => n + s.text.length, 0) };
}

/** Index after the first occurrence of `segment` in `path` from `from`, or -1; linear (KMP). */
function endOfNext(
  path: string,
  from: number,
  segment: Pattern['segments'][number],
  budget: WorkBudget,
): number {
  const { text, fail } = segment;
  if (!text) return from;
  let k = 0;
  let i = from;
  let end = -1;
  for (; i < path.length && end < 0; i++) {
    while (k > 0 && path[i] !== text[k]) k = fail[k - 1] as number;
    if (path[i] === text[k]) k++;
    if (k === text.length) end = i + 1;
  }
  budget.left -= i - from;
  return end;
}

/**
 * Wildcard match of a compiled pattern: each literal piece is searched once, after the previous
 * one, so the cost is linear in path plus pattern. Work is charged to `budget`.
 */
function matches(pattern: Pattern, path: string, budget: WorkBudget): boolean {
  const { segments, anchored, literalLength } = pattern;
  budget.left -= 1;
  if (literalLength > path.length) return false;
  const first = segments[0] as Pattern['segments'][number];
  budget.left -= first.text.length;
  if (!path.startsWith(first.text)) return false;
  if (segments.length === 1) return !anchored || path.length === first.text.length;
  let pos = first.text.length;
  for (let i = 1; i < segments.length - 1; i++) {
    pos = endOfNext(path, pos, segments[i] as Pattern['segments'][number], budget);
    if (pos < 0 || budget.left < 0) return false;
  }
  const last = segments[segments.length - 1] as Pattern['segments'][number];
  if (!anchored) return endOfNext(path, pos, last, budget) >= 0;
  budget.left -= last.text.length;
  return path.length - last.text.length >= pos && path.endsWith(last.text);
}

/** `*` matches any run of characters, a trailing `$` anchors the end; otherwise a prefix match. */
export function globMatch(pattern: string, path: string): boolean {
  return matches(compilePattern(pattern), path, { left: Number.POSITIVE_INFINITY });
}

interface CompiledGroup {
  name: string | null;
  /** Longest first, allow before disallow at equal length: the first match decides. */
  rules: { pattern: Pattern; length: number; allow: boolean }[];
}

const compiled = new WeakMap<RobotsRules, Map<string, CompiledGroup>>();

function groupFor(rules: RobotsRules, agent: string): CompiledGroup {
  let byAgent = compiled.get(rules);
  if (!byAgent) {
    byAgent = new Map();
    compiled.set(rules, byAgent);
  }
  const cached = byAgent.get(agent);
  if (cached) return cached;
  // RFC 9309 section 2.2.1: case-insensitive, all matching groups combined, "*" only without one.
  let groups = rules.groups.filter((g) => g.agents.some((t) => t !== '*' && agent.includes(t)));
  let name: string | null = [...new Set(groups.flatMap((g) => g.agents))].join(',') || null;
  if (groups.length === 0) {
    groups = rules.groups.filter((g) => g.agents.includes('*'));
    name = groups.length ? '*' : null;
  }
  const list = groups.flatMap((g) =>
    [
      ...g.allow.map((value) => ({ value, allow: true })),
      ...g.disallow.map((value) => ({ value, allow: false })),
    ]
      .filter((r) => r.value)
      .map((r) => {
        // A "$" that is not at the end is a literal dollar.
        const value = normaliseRobotsPath(r.value).replace(/\$(?!$)/g, '%24');
        return { pattern: compilePattern(value), length: value.length, allow: r.allow };
      }),
  );
  list.sort((x, y) => y.length - x.length || Number(y.allow) - Number(x.allow));
  const group = { name, rules: list };
  byAgent.set(agent, group);
  return group;
}

/**
 * RFC 9309 matching of `path` (path plus query) for `agent`: the most specific rule wins and allow
 * wins ties. A path over `ROBOTS_MAX_PATH` or an exhausted budget gives `undecided`, not allowed.
 */
export function robotsAllows(
  rules: RobotsRules,
  agent: string,
  path: string,
  budget: WorkBudget = createRobotsBudget(),
): RobotsVerdict {
  const group = groupFor(rules, agent.toLowerCase());
  const name = group.name;
  if (group.rules.length === 0) return { allowed: true, group: name };
  if (path.length > ROBOTS_MAX_PATH) return { allowed: false, group: name, undecided: true };
  const target = normaliseRobotsPath(path).replace(/\*/g, '%2A').replace(/\$/g, '%24');
  for (const rule of group.rules) {
    if (budget.left < 0) break;
    const hit = matches(rule.pattern, target, budget);
    if (budget.left < 0) break;
    if (hit) return { allowed: rule.allow, group: name };
  }
  if (budget.left < 0) return { allowed: false, group: name, undecided: true };
  return { allowed: true, group: name };
}

/**
 * What the robots.txt request means (RFC 9309 section 2.3.1): `rules` to parse; `unavailable`
 * (4xx: no restrictions); `unreachable` (5xx, timeout, network error, refused destination: assume
 * everything is disallowed); `redirect-limit` (more redirects than are followed: RFC 9309 allows
 * treating it as unavailable, this tool stops instead and requests nothing else).
 */
export function robotsState(
  probe: Pick<ProbeResult, 'ok' | 'status' | 'tooManyRedirects'>,
): 'rules' | 'unavailable' | 'unreachable' | 'redirect-limit' {
  if (probe.ok) return 'rules';
  if (probe.tooManyRedirects) return 'redirect-limit';
  const status = probe.status ?? 0;
  if (status >= 400 && status < 500) return 'unavailable';
  return 'unreachable';
}
