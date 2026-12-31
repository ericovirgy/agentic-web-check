/**
 * Plain HTTP probes (no browser). Used for robots.txt, sitemap, llms.txt, well-known manifests and the
 * JS-disabled HTML baseline. All requests carry the tool's honest user agent and a short timeout.
 */

export interface ProbeResult {
  url: string;
  ok: boolean;
  status: number | null;
  contentType: string;
  body: string;
  /** Set when the response was longer than `maxBytes`: `body` holds only the first `truncatedAt` bytes. */
  truncatedAt?: number;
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
 * of judging a partial document as if it were complete. The whole response is still downloaded
 * before the cap is applied (see docs/SECURITY-MODEL.md, "Remote content limits").
 */
export const PROBE_MAX_BYTES = {
  robots: 200_000,
  sitemap: 50_000,
  llmsTxt: 200_000,
  manifest: 50_000,
  html: 2_000_000,
} as const;

export async function probe(
  url: string,
  userAgent: string,
  opts: { maxBytes?: number; timeoutMs?: number; accept?: string } = {},
): Promise<ProbeResult> {
  const started = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': userAgent, accept: opts.accept ?? '*/*' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const contentType = res.headers.get('content-type') ?? '';
    const buf = await res.arrayBuffer();
    const max = opts.maxBytes ?? 512_000;
    const body = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(0, max));
    return {
      url,
      ok: res.ok,
      status: res.status,
      contentType,
      body,
      ...(buf.byteLength > max ? { truncatedAt: max } : {}),
      ms: Date.now() - started,
    };
  } catch (e) {
    return {
      url,
      ok: false,
      status: null,
      contentType: '',
      body: '',
      error: String((e as Error).message ?? e),
      ms: Date.now() - started,
    };
  } finally {
    clearTimeout(t);
  }
}

export async function probeSite(
  pageUrl: string,
  userAgent: string,
  log?: (m: string) => void,
): Promise<SiteProbes> {
  const origin = new URL(pageUrl).origin;
  const at = (p: string) => new URL(p, origin).toString();
  log?.('probing robots.txt, sitemap, llms.txt, well-known manifests');
  const [robots, sitemap, llmsTxt, agentCard, ucp, aiCatalog, rawHtml] = await Promise.all([
    probe(at('/robots.txt'), userAgent, { maxBytes: PROBE_MAX_BYTES.robots }),
    probe(at('/sitemap.xml'), userAgent, { maxBytes: PROBE_MAX_BYTES.sitemap }),
    probe(at('/llms.txt'), userAgent, { maxBytes: PROBE_MAX_BYTES.llmsTxt }),
    probe(at('/.well-known/agent-card.json'), userAgent, { maxBytes: PROBE_MAX_BYTES.manifest }),
    probe(at('/.well-known/ucp'), userAgent, { maxBytes: PROBE_MAX_BYTES.manifest }),
    probe(at('/ai-catalog.json'), userAgent, { maxBytes: PROBE_MAX_BYTES.manifest }),
    probe(pageUrl, userAgent, {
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
  for (const rawLine of body.split(/\r\n|[\n\r]/)) {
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
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === 'sitemap') sitemaps.push(value);
    else if (key === 'content-signal') contentSignal = value;
    else if (current && key === 'disallow') current.disallow.push(value);
    else if (current && key === 'allow') current.allow.push(value);
  }
  return { groups, sitemaps, contentSignal };
}

/** RFC 9309 matching: longest-match wins, allow wins ties; group selected by most specific UA token. */
export function robotsAllows(
  rules: RobotsRules,
  agent: string,
  path: string,
): { allowed: boolean; group: string | null } {
  const a = agent.toLowerCase();
  // RFC 9309: a group applies when its product token is a case-insensitive substring of the UA.
  let group = rules.groups.find((g) => g.agents.some((t) => t !== '*' && a.includes(t)));
  let groupName = group?.agents.join(',') ?? null;
  if (!group) {
    group = rules.groups.find((g) => g.agents.includes('*'));
    groupName = group ? '*' : null;
  }
  if (!group) return { allowed: true, group: null };
  const match = (pattern: string): number =>
    pattern && globMatch(pattern, path) ? pattern.length : -1;
  const bestAllow = Math.max(-1, ...group.allow.map(match));
  const bestDisallow = Math.max(-1, ...group.disallow.map(match));
  if (bestDisallow < 0) return { allowed: true, group: groupName };
  return { allowed: bestAllow >= bestDisallow, group: groupName };
}

/**
 * robots.txt path matching: `*` matches any run of characters, a trailing `$` anchors the end.
 * Greedy wildcard matching: O(rule length x path length) in the worst case, not linear (see
 * docs/SECURITY-MODEL.md, "Remote content limits").
 */
export function globMatch(pattern: string, path: string): boolean {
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
    } else if (p === pat.length && !anchored) {
      return true; // unanchored patterns are prefixes
    } else if (starP >= 0) {
      p = starP + 1;
      t = ++starT;
    } else return false;
  }
  while (p < pat.length && pat[p] === '*') p++;
  return p === pat.length;
}
