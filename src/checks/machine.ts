import {
  countMarkdownLinks,
  createRobotsBudget,
  parseRobots,
  robotsAllows,
  robotsState,
  textFromHtml,
} from '../browser/probes.js';
import type { EvidenceItem } from '../types.js';
import { type CheckDefinition, okPages, pagesOf } from './framework.js';

/** User-triggered agent fetchers (not training crawlers). See docs/research/02 §12. */
export const USER_TRIGGERED_AGENTS = [
  'ChatGPT-User',
  'Claude-User',
  'OAI-SearchBot',
  'Claude-SearchBot',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Agent',
];
export const TRAINING_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'Google-Extended',
  'CCBot',
  'Bytespider',
  'Applebot-Extended',
  'meta-externalagent',
];

const RELEVANT_TYPES = [
  'Organization',
  'WebSite',
  'WebPage',
  'Product',
  'Offer',
  'FAQPage',
  'ContactPoint',
  'BreadcrumbList',
  'Article',
  'LocalBusiness',
  'Event',
  'HowTo',
  'SearchAction',
  'ItemList',
  'Service',
  'SoftwareApplication',
];

export const machineChecks: CheckDefinition[] = [
  {
    id: 'robots-agent-access',
    title: 'robots.txt lets user-triggered agents fetch the page',
    dimension: 'machine-interfaces',
    weight: 7,
    rationale:
      'User-triggered agent fetchers (ChatGPT-User, Claude-User, search bots) honour robots.txt; disallowing them makes the site unusable to those agents regardless of its UI. Training crawler policy is a separate owner choice and is reported as info.',
    references: [
      'RFC 9309 Robots Exclusion Protocol',
      'OpenAI/Anthropic/Perplexity crawler documentation (research/02 §12)',
      'Cloudflare Content-Signal robots.txt extension',
    ],
    remediation:
      'Allow the user-triggered agent tokens (or at least * for public pages). Keep training-crawler rules separate: User-agent: GPTBot / ClaudeBot groups.',
    run(ctx) {
      const r = ctx.probes.robots;
      const at = new URL(ctx.start.finalUrl || ctx.options.url);
      const path = `${at.pathname}${at.search}` || '/';
      const state = robotsState(r);
      if (state === 'redirect-limit')
        return {
          status: 'warn',
          summary:
            'robots.txt redirects too many times: no rule could be read, so the scan requested nothing else.',
          evidence: [
            {
              url: r.url,
              observed: r.error ?? 'too many redirects',
              expected: '2xx with rules, or 4xx when there are none',
            },
          ],
          metrics: { present: false, unreachable: true },
        };
      if (state === 'unreachable') {
        const serverError = (r.status ?? 0) >= 500;
        return {
          // A server error is the site's answer; a failed request may be ours, so it only warns.
          status: serverError ? 'fail' : 'warn',
          summary: serverError
            ? `robots.txt answers HTTP ${r.status}: agents following RFC 9309 must treat the whole site as disallowed.`
            : 'robots.txt could not be fetched, so no rule could be verified; RFC 9309 treats it as disallowing everything.',
          evidence: [
            {
              url: r.url,
              observed: serverError ? `HTTP ${r.status}` : (r.error ?? `HTTP ${r.status}`),
              expected: '2xx with rules, or 4xx when there are none',
            },
          ],
          metrics: { present: false, unreachable: true },
        };
      }
      if (state === 'unavailable')
        return {
          status: 'pass',
          summary: 'No robots.txt (everything allowed by default).',
          evidence: [
            {
              url: r.url,
              observed: `HTTP ${r.status ?? 'error'}`,
              expected: 'robots.txt optional',
            },
          ],
          metrics: { present: false },
        };
      const rules = parseRobots(r.body);
      const budget = createRobotsBudget();
      const star = robotsAllows(rules, 'AgenticWebCheck', path, budget);
      const agents = USER_TRIGGERED_AGENTS.map((a) => ({
        agent: a,
        ...robotsAllows(rules, a, path, budget),
      }));
      const trainers = TRAINING_CRAWLERS.map((a) => ({
        agent: a,
        ...robotsAllows(rules, a, path, budget),
      }));
      // An undecided path is not a block that was shown, and never a pass.
      const starBlocked = !star.allowed && !star.undecided;
      const undecided = [star, ...agents, ...trainers].some((v) => v.undecided);
      const blockedAgents = agents.filter((a) => !a.allowed && !a.undecided);
      const evidence: EvidenceItem[] = [
        {
          url: r.url,
          observed: `* ${star.undecided ? 'not evaluated' : star.allowed ? 'allowed' : 'disallowed'} for ${path.slice(0, 200)}`,
          expected: 'allowed',
        },
        {
          observed: `user-triggered agents blocked: ${blockedAgents.map((a) => a.agent).join(', ') || 'none'}`,
          expected: 'none blocked',
        },
        {
          observed: `training crawlers blocked: ${
            trainers
              .filter((t) => !t.allowed)
              .map((t) => t.agent)
              .join(', ') || 'none'
          }`,
          note: "informational: training policy is the owner's choice",
        },
      ];
      if (rules.contentSignal)
        evidence.push({
          observed: `Content-Signal: ${rules.contentSignal}`,
          note: 'Cloudflare content signals present',
        });
      const cut = r.truncatedAt;
      if (cut)
        evidence.push({
          url: r.url,
          observed: `robots.txt is larger than ${cut} bytes; only the first ${cut} bytes were read`,
          note: 'rules after that point were not evaluated',
        });
      if (undecided)
        evidence.push({
          url: r.url,
          observed: 'some rules could not be evaluated within the path length or work limits',
        });
      const verdict = starBlocked
        ? 'fail'
        : blockedAgents.length === agents.length
          ? 'fail'
          : blockedAgents.length > 0
            ? 'warn'
            : 'pass';
      // Unread rules could still disallow the page, so an incomplete file never earns a pass.
      const status = (cut || undecided) && verdict === 'pass' ? 'warn' : verdict;
      return {
        status,
        summary: starBlocked
          ? `robots.txt disallows ${path.slice(0, 200)} for all agents.`
          : blockedAgents.length
            ? `${blockedAgents.length} of ${agents.length} user-triggered agent tokens are disallowed.`
            : undecided
              ? 'robots.txt rules could not all be evaluated; access is not verified.'
              : cut
                ? `No disallow found in the first ${cut} bytes of robots.txt; the rest was not read.`
                : 'User-triggered agents may fetch this page.',
        evidence,
        metrics: {
          present: true,
          starAllowed: star.allowed,
          blockedUserAgents: blockedAgents.length,
          blockedTrainers: trainers.filter((t) => !t.allowed && !t.undecided).length,
          contentSignal: rules.contentSignal ?? '',
          truncated: Boolean(cut),
        },
      };
    },
  },
  {
    id: 'server-rendered-content',
    title: 'Content is available without executing JavaScript',
    dimension: 'machine-interfaces',
    weight: 7,
    rationale:
      'Fetch-based agents and most AI crawlers read the HTML response without running scripts (INFERENCE from vendor documentation); a client-only app is empty to them.',
    references: [
      'Vendor crawler documentation (research/02)',
      'Lighthouse agentic-browsing rationale',
    ],
    remediation:
      'Server-render or pre-render the primary content; keep key text, links and forms in the initial HTML.',
    run(ctx) {
      const raw = ctx.probes.rawHtml;
      const p = ctx.start;
      if (p.error) return { status: 'na', summary: 'Start page did not load.' };
      if (!raw.ok)
        return {
          status: 'warn',
          summary: `Plain HTTP fetch of the page failed (HTTP ${raw.status ?? 'error'}), see challenge-or-bot-wall.`,
          evidence: [
            {
              url: raw.url,
              observed: raw.error ?? `HTTP ${raw.status}`,
              expected: '200 with HTML',
            },
          ],
        };
      const rawText = textFromHtml(raw.body).length;
      const rendered = Math.max(p.data.textLength, 1);
      const ratio = rawText / rendered;
      const cut = raw.truncatedAt;
      const evidence: EvidenceItem[] = [
        {
          url: p.finalUrl,
          observed: `${rawText} chars of text in raw HTML vs ${p.data.textLength} rendered (${Math.round(ratio * 100)}%)${cut ? `, raw HTML cut at ${cut} bytes` : ''}`,
          expected: '≥ 50% of the rendered text present in HTML',
        },
      ];
      const verdict =
        ratio >= 0.5 || p.data.textLength < 200 ? 'pass' : ratio >= 0.2 ? 'warn' : 'fail';
      // A cut document is never judged: an unclosed <script>, <style>, comment or <noscript> at the
      // cut makes the rest count as visible text, so even a high ratio cannot be trusted, and a
      // low one only covers the part that was read.
      if (cut)
        return {
          status: 'warn',
          summary: `Raw HTML is larger than ${cut} bytes and was cut; the share of rendered text present without JavaScript could not be judged (${Math.round(Math.min(ratio, 1) * 100)}% in the part read).`,
          evidence,
          metrics: {
            rawTextChars: rawText,
            renderedTextChars: p.data.textLength,
            ratio: Math.round(ratio * 100) / 100,
            truncated: true,
          },
          pages: [p.finalUrl],
        };
      return {
        status: verdict,
        summary: `${Math.round(Math.min(ratio, 1) * 100)}% of rendered text is present without JavaScript.`,
        evidence,
        metrics: {
          rawTextChars: rawText,
          renderedTextChars: p.data.textLength,
          ratio: Math.round(ratio * 100) / 100,
          truncated: Boolean(cut),
        },
        pages: [p.finalUrl],
      };
    },
  },
  {
    id: 'structured-data',
    title: 'Structured data (JSON-LD) describes the page',
    dimension: 'machine-interfaces',
    weight: 3,
    rationale:
      'schema.org JSON-LD gives fetch-based agents entities (organisation, products, offers, contact points, FAQs) without parsing the layout.',
    references: ['schema.org', 'Google structured data guidelines'],
    remediation:
      'Add JSON-LD for Organization/WebSite on the home page and Product/Offer, FAQPage, ContactPoint or BreadcrumbList on inner pages.',
    run(ctx) {
      const evidence: EvidenceItem[] = [];
      let blocks = 0;
      let invalid = 0;
      const types = new Set<string>();
      for (const p of okPages(ctx)) {
        for (const j of p.data.jsonLd) {
          blocks++;
          if (!j.valid) {
            invalid++;
            evidence.push({
              url: p.finalUrl,
              observed: 'invalid JSON-LD block',
              expected: 'parseable JSON',
              note: j.raw.slice(0, 80),
            });
          }
          for (const t of j.types) types.add(t);
        }
      }
      const relevant = [...types].filter((t) => RELEVANT_TYPES.includes(t));
      evidence.unshift({
        observed: `types: ${[...types].join(', ') || 'none'}`,
        expected: RELEVANT_TYPES.slice(0, 6).join(', '),
      });
      return {
        status:
          blocks === 0 ? 'fail' : invalid > 0 ? 'warn' : relevant.length > 0 ? 'pass' : 'warn',
        summary:
          blocks === 0
            ? 'No JSON-LD found.'
            : `${blocks} JSON-LD blocks (${invalid} invalid), relevant types: ${relevant.join(', ') || 'none'}.`,
        evidence,
        metrics: { blocks, invalid, relevantTypes: relevant.length },
        pages: pagesOf(ctx),
      };
    },
  },
  {
    id: 'llms-txt',
    title: 'llms.txt is published and well-formed',
    dimension: 'machine-interfaces',
    weight: 3,
    rationale:
      'llms.txt is a proposed index of a site for language models. Publication is cheap and checked by Lighthouse; actual consumption by agents is UNVERIFIED (Ahrefs: 97% of files get no requests), hence the low weight.',
    references: [
      'llmstxt.org specification',
      'Lighthouse llms-txt audit',
      'research/02 §10 adoption evidence',
    ],
    remediation:
      'Publish /llms.txt with an H1, a one-paragraph blockquote and H2 sections of markdown links to the most useful pages.',
    run(ctx) {
      const l = ctx.probes.llmsTxt;
      if (!l.ok || (/text\/html/i.test(l.contentType) && /<html/i.test(l.body)))
        return {
          status: 'warn',
          summary: 'No llms.txt published.',
          evidence: [
            {
              url: l.url,
              observed: `HTTP ${l.status ?? 'error'}`,
              expected: 'markdown file with H1',
            },
          ],
          metrics: { present: false },
        };
      const hasH1 = /^#\s+\S/m.test(l.body);
      const links = countMarkdownLinks(l.body);
      const ok = hasH1 && links >= 1;
      const cut = l.truncatedAt;
      return {
        status: ok ? 'pass' : 'warn',
        summary: ok
          ? `llms.txt published with ${links}${cut ? ' or more' : ''} links (agent usage not verified).`
          : cut
            ? `llms.txt is larger than ${cut} bytes; no H1 or markdown link found in the part read.`
            : 'llms.txt present but missing an H1 or markdown links.',
        evidence: [
          {
            url: l.url,
            observed: `H1: ${hasH1}, links: ${links}, ${l.body.length} bytes${cut ? ` (file cut at ${cut} bytes, counts are lower bounds)` : ''}`,
            expected: 'H1 + markdown link list',
          },
        ],
        metrics: { present: true, h1: hasH1, links, truncated: Boolean(cut) },
      };
    },
  },
  {
    id: 'webmcp',
    title: 'WebMCP tools are exposed',
    dimension: 'machine-interfaces',
    weight: 3,
    rationale:
      'WebMCP (W3C WebML Community Group draft, Chrome origin trial) lets a page register typed tools for agents. It is early, so absence is informational; presence is a strong signal of agent intent.',
    references: [
      'W3C WebML CG WebMCP explainer/spec (document.modelContext.registerTool, form[toolname])',
      'Lighthouse webmcp-registered-tools / webmcp-form-coverage',
    ],
    remediation:
      'Optional: register tools via document.modelContext.registerTool({ name, description, inputSchema, execute, annotations }) or annotate forms with toolname/tooldescription.',
    run(ctx) {
      const evidence: EvidenceItem[] = [];
      let imperative = 0;
      let declarative = 0;
      let polyfill = false;
      for (const p of okPages(ctx)) {
        const w = p.data.webmcp;
        imperative += w.tools.length;
        declarative += w.declarativeForms;
        polyfill = polyfill || w.polyfillFingerprint;
        for (const t of w.tools.slice(0, 10))
          evidence.push({
            url: p.finalUrl,
            element: `tool ${t.name}`,
            observed: `${t.description.slice(0, 80)} (via ${t.via}${t.annotations ? `, annotations ${JSON.stringify(t.annotations)}` : ''})`,
            expected: 'name, description, inputSchema, execute',
          });
        if (w.declarativeForms)
          evidence.push({
            url: p.finalUrl,
            observed: `${w.declarativeForms} declarative tool forms (form[toolname])`,
          });
      }
      const total = imperative + declarative;
      if (total === 0)
        return {
          status: 'info',
          summary: `No WebMCP tools detected${polyfill ? ' (polyfill fingerprint present)' : ''}.`,
          evidence: [
            {
              observed: 'no document.modelContext.registerTool calls, no form[toolname]',
              note: 'WebMCP is an origin trial; absence is not penalised',
            },
          ],
          metrics: { tools: 0, declarativeForms: 0, polyfill },
        };
      return {
        status: 'pass',
        summary: `${imperative} registered tools and ${declarative} declarative tool forms.`,
        evidence,
        metrics: { tools: imperative, declarativeForms: declarative, polyfill },
        pages: pagesOf(ctx),
      };
    },
  },
  {
    id: 'agent-manifests',
    title: 'Agent manifests (agent-card, UCP, ARD) are published',
    dimension: 'machine-interfaces',
    weight: 1,
    rationale:
      'Emerging discovery files: A2A agent-card.json, Universal Commerce Protocol /.well-known/ucp, Agentic Resource Discovery ai-catalog.json. All are early; presence is informational.',
    references: [
      'A2A protocol agent card',
      'UCP (Google/Shopify) /.well-known/ucp',
      'Lighthouse ard-schema audit',
    ],
    remediation:
      'Optional: publish the manifest relevant to your domain (commerce: UCP; agent services: A2A agent card).',
    run(ctx) {
      const found: string[] = [];
      const evidence: EvidenceItem[] = [];
      const isJson = (b: string) => {
        try {
          JSON.parse(b);
          return true;
        } catch {
          return false;
        }
      };
      for (const [name, pr] of [
        ['agent-card.json', ctx.probes.agentCard],
        ['ucp', ctx.probes.ucp],
        ['ai-catalog.json', ctx.probes.aiCatalog],
      ] as const) {
        const ok = pr.ok && !pr.truncatedAt && isJson(pr.body);
        if (ok) found.push(name);
        evidence.push({
          url: pr.url,
          observed: ok
            ? 'valid JSON'
            : pr.ok && pr.truncatedAt
              ? `larger than ${pr.truncatedAt} bytes, JSON validity not checked`
              : `HTTP ${pr.status ?? 'error'}`,
          expected: 'optional JSON manifest',
        });
      }
      return {
        status: found.length ? 'pass' : 'info',
        summary: found.length ? `Found ${found.join(', ')}.` : 'No agent manifests (optional).',
        evidence,
        metrics: { found: found.length },
      };
    },
  },
];
