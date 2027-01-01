import { mkdirSync } from 'node:fs';
import {
  createRobotsBudget,
  parseRobots,
  probeSite,
  robotsAllows,
  robotsState,
} from './browser/probes.js';
import {
  type LoadedPage,
  launchBrowser,
  loadPage,
  TOOL_USER_AGENT_SUFFIX,
  withoutQuery,
} from './browser/session.js';
import { interactiveNodes } from './browser/snapshot.js';
import { ALL_CHECKS, type CheckContext, runChecks } from './checks/index.js';
import { KEY_PAGE_VOCAB, matchesVocab } from './checks/navigation.js';
import { createNetworkPolicy } from './net/policy.js';
import { computeScores, suggestedFixes } from './scoring/index.js';
import { runTasks } from './tasks/runner.js';
import { isConsequentialName } from './tasks/tools.js';
import {
  type AgentKind,
  METHODOLOGY_VERSION,
  RESULT_SCHEMA_VERSION,
  type ScanOptions,
  type ScanResult,
  type TaskDefinition,
  type TaskResult,
} from './types.js';
import { playwrightVersion, toolVersion } from './util/version.js';

export const DEFAULT_TIMEOUT_MS = 30_000;
/** Most candidate links, best first, that are checked against robots.txt. */
export const MAX_CANDIDATES = 200;

/** Pick up to `max` same-origin pages linked from the start page, preferring agent-relevant destinations. */
export function pickPagesToScan(
  start: LoadedPage,
  max: number,
  allowed: (url: string) => boolean = () => true,
): string[] {
  const origin = new URL(start.finalUrl).origin;
  const seen = new Set<string>([normalise(start.finalUrl)]);
  const candidates: { url: string; priority: number }[] = [];
  const links = interactiveNodes(start.snapshot).filter((n) => n.role === 'link' && n.url);
  for (const l of links) {
    let abs: URL;
    try {
      abs = new URL(l.url as string, start.finalUrl);
    } catch {
      continue;
    }
    if (abs.origin !== origin || !/^https?:$/.test(abs.protocol)) continue;
    // Never follow consequential links during a scan (delete, pay, unsubscribe…).
    if (
      isConsequentialName(l.name) ||
      /[?&](confirm|delete|remove|action|do|logout|unsubscribe)=/i.test(abs.search)
    )
      continue;
    // Keep hash-router paths (#/route) as distinct pages; drop plain fragments.
    if (!abs.hash.startsWith('#/')) abs.hash = '';
    const key = normalise(abs.toString());
    if (seen.has(key)) continue;
    if (/\.(pdf|zip|png|jpe?g|gif|svg|xml|txt|css|js)$/i.test(abs.pathname)) continue;
    seen.add(key);
    let priority = 0;
    for (const vocab of Object.values(KEY_PAGE_VOCAB))
      if (matchesVocab(l.name, vocab)) priority += 2;
    if (
      /product|pricing|shop|store|docs|contact|help|about|search|login|signin|cart|checkout/i.test(
        abs.pathname,
      )
    )
      priority += 1;
    candidates.push({ url: abs.toString(), priority });
  }
  candidates.sort((a, b) => b.priority - a.priority);
  const picked: string[] = [];
  for (const c of candidates.slice(0, MAX_CANDIDATES)) {
    if (picked.length >= max) break;
    if (allowed(c.url)) picked.push(c.url);
  }
  return picked;
}

function normalise(u: string): string {
  return u.replace(/(?<!\/)\/+$/, '').replace(/^https?:\/\/www\./, 'https://');
}

export async function scan(options: ScanOptions): Promise<ScanResult> {
  const log = options.log ?? (() => {});
  const version = toolVersion();
  const startedAt = new Date();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = normaliseInputUrl(options.url);
  if (options.outputDir) mkdirSync(options.outputDir, { recursive: true });
  const insecure = options.ignoreHttpsErrors ?? process.env.AWC_INSECURE === '1';
  // One policy per scan: it holds the authorised private destinations and the pinned DNS answers.
  const policy = createNetworkPolicy({
    startUrl: url,
    allowPrivateNetwork: options.allowPrivateNetwork,
    allowPrivateOrigins: options.allowPrivateOrigins,
  });

  const session = await launchBrowser({
    browserPath: options.browserPath,
    headless: options.headless,
    userAgent: options.userAgent,
    version,
    ignoreHttpsErrors: insecure,
    unsafeNoSandbox: options.unsafeNoSandbox,
    network: policy,
  });
  const pages: LoadedPage[] = [];
  let tasks: TaskResult[] = [];
  try {
    log(`loading ${url}`);
    const page = await session.newPage();
    const start = await loadPage(page, url, { timeoutMs, log, blocked: policy.blocked });
    pages.push(start);
    log(
      start.error
        ? `start page failed: ${start.error}`
        : `loaded ${start.finalUrl} (HTTP ${start.status}, ${start.snapshot.nodes.length} nodes)`,
    );

    // robots.txt is fetched first so that additional pages are only picked where our UA may crawl.
    const probes = await probeSite(start.finalUrl || url, session.userAgent, {
      policy,
      insecure,
      log,
    });
    const state = robotsState(probes.robots);
    const robots = state === 'rules' ? parseRobots(probes.robots.body) : null;
    const disallowAll = state === 'unreachable' || state === 'redirect-limit';
    if (disallowAll) log(`robots.txt ${state}: linked pages are not scanned (complete disallow)`);
    const budget = createRobotsBudget();
    const allowedByRobots = (candidate: string) => {
      if (disallowAll) return false;
      if (!robots) return true;
      const { pathname, search } = new URL(candidate);
      return robotsAllows(robots, TOOL_USER_AGENT_SUFFIX, pathname + search, budget).allowed;
    };
    const extra = start.error
      ? []
      : pickPagesToScan(start, Math.max(0, (options.pages ?? 3) - 1), allowedByRobots);
    for (const extraUrl of extra) {
      log(`loading ${extraUrl}`);
      const p = await session.newPage();
      const loaded = await loadPage(p, extraUrl, { timeoutMs, log, blocked: policy.blocked });
      // A link that starts a download is a file, not a page.
      // An error answer is a broken link whatever it is served as.
      if (loaded.error?.includes('Download is starting') && (loaded.status ?? 0) < 400)
        loaded.skipped = true;
      // Left out without counting as unread only when the link never served one of the site's own
      // pages. A page that did and then moved on (script, meta refresh) was not inspected.
      const sameSite = (u: string) => new URL(u).origin === new URL(start.finalUrl).origin;
      const served = loaded.documents ?? [];
      // Where the inspected document came from: history.replaceState does not change it.
      const inspected = loaded.documentUrls?.length ? loaded.documentUrls : [loaded.finalUrl];
      const forbidden = () => inspected.find((u) => !allowedByRobots(u));
      const servedOwn = served.some((u) => sameSite(u) && allowedByRobots(u));
      // A linked page that redirects to another origin (SSO, external login) is not part of the site.
      if (!loaded.error && !sameSite(loaded.finalUrl)) {
        loaded.error = `redirected off-origin to ${withoutQuery(loaded.finalUrl)}`;
        loaded.movedAway = true;
        loaded.summary.error = loaded.error;
        loaded.skipped = !servedOwn;
        log(`skipping ${extraUrl}: ${loaded.error}`);
      } else if (!loaded.error && forbidden()) {
        loaded.error = `redirected to a path robots.txt disallows: ${withoutQuery(forbidden() as string)}`;
        loaded.movedAway = true;
        loaded.summary.error = loaded.error;
        loaded.skipped = !servedOwn;
        log(`skipping ${extraUrl}: ${loaded.error}`);
      }
      pages.push(loaded);
      await p.close().catch(() => {});
    }
    const ctx: CheckContext = { options, pages, start, probes, userAgent: session.userAgent, log };
    log(`running ${ALL_CHECKS.length} checks`);
    const checks = await runChecks(ALL_CHECKS, ctx);
    await page.close().catch(() => {});

    if (options.tasks && options.tasks.length > 0 && state === 'redirect-limit') {
      log('tasks not run: the scan stopped at robots.txt');
      tasks = options.tasks.map((task) =>
        notRun(task, start.finalUrl || url, options.agent ?? 'baseline'),
      );
    } else if (options.tasks && options.tasks.length > 0) {
      log(`running ${options.tasks.length} tasks with the ${options.agent ?? 'baseline'} agent`);
      tasks = await runTasks(session, options.tasks, {
        ...options,
        url: start.finalUrl || url,
        timeoutMs,
        version,
        log,
      });
    }

    const { overall, dimensions } = computeScores(checks, tasks);
    const finishedAt = new Date();
    return {
      meta: {
        tool: 'agentic-web-check',
        version,
        methodology: METHODOLOGY_VERSION,
        schema: RESULT_SCHEMA_VERSION,
        mode: tasks.length > 0 ? 'behavioural' : 'deterministic',
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        url,
        browser: {
          name: 'chromium',
          version: session.browserVersion,
          playwright: playwrightVersion(),
          userAgent: session.userAgent,
        },
        options: {
          pages: options.pages ?? 3,
          timeoutMs,
          agent: options.agent ?? null,
          model: options.llm?.model ?? null,
          tasks: options.tasks?.length ?? 0,
          allowForms: !!options.allowForms,
          allowConsequential: !!options.allowConsequential,
          ...(options.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
        },
        node: process.version,
      },
      overall,
      dimensions,
      checks,
      tasks,
      pages: pages.map((p) => p.summary),
      suggestedFixes: suggestedFixes(checks),
    };
  } finally {
    await session.close();
  }
}

function notRun(task: TaskDefinition, url: string, agent: AgentKind): TaskResult {
  return {
    name: task.name,
    goal: task.goal,
    agent,
    safety: task.safety ?? 'read-only',
    startUrl: task.start ? new URL(task.start, url).toString() : url,
    finalUrl: url,
    finalTitle: '',
    verdict: 'BLOCKED',
    reason: 'not run: robots.txt redirects too many times, so the scan stopped',
    blocker: 'http-error',
    steps: [],
    assertions: [],
    screenshots: [],
    consoleErrors: [],
    durationMs: 0,
  };
}

export function normaliseInputUrl(input: string): string {
  const trimmed = input.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  // Credentials in the URL would otherwise end up in logs, JSON, HTML and PR comments.
  const u = new URL(withScheme);
  u.username = '';
  u.password = '';
  return u.toString();
}
