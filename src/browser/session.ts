import { existsSync, readFileSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import type { AxeResults } from 'axe-core';
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Frame,
  type Page,
  type Request,
  type Response,
} from 'playwright';
import {
  type BlockedDestination,
  canonicalHost,
  createNetworkPolicy,
  type NetworkPolicy,
  portOf,
} from '../net/policy.js';
import { startGuardProxy } from '../net/proxy.js';
import type { PageSummary } from '../types.js';
import { INIT_SCRIPT } from './init-script.js';
import { PAGE_DATA_ARGS, PAGE_DATA_SCRIPT, type PageData } from './page-data.js';
import { buildSnapshot, type Snapshot } from './snapshot.js';

export const TOOL_USER_AGENT_SUFFIX = 'AgenticWebCheck';

export interface BrowserOptions {
  browserPath?: string;
  headless?: boolean;
  userAgent?: string;
  version: string;
  ignoreHttpsErrors?: boolean;
  /** Run Chromium without its sandbox. Only for targets that are trusted. */
  unsafeNoSandbox?: boolean;
  /** Where the browser may connect. Without one, only public addresses are reachable. */
  network?: NetworkPolicy;
}

export function resolveBrowserPath(explicit?: string): string | undefined {
  const candidates = [explicit, process.env.AWC_BROWSER_PATH].filter(Boolean) as string[];
  for (const c of candidates) {
    if (existsSync(c)) return c;
    throw new Error(`Browser executable not found: ${c}`);
  }
  return undefined;
}

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  userAgent: string;
  browserVersion: string;
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

const SANDBOX_HELP = [
  'The scan did not start: Chromium cannot be run with a working sandbox on this system.',
  '- Running as root (common in containers): run the scan as an unprivileged user.',
  '- Ubuntu 23.10 or later: give the browser binary an AppArmor profile with "userns" (https://github.com/ericovirgy/agentic-web-check/blob/main/docs/SECURITY-MODEL.md#browser-sandbox).',
  '- Container: the seccomp profile and the kernel must allow unprivileged user namespaces.',
  'For targets you trust, and only those, --unsafe-no-sandbox runs without the sandbox.',
].join('\n');

/**
 * The flag alone proves nothing: a wrapper script can add --no-sandbox behind it. On Linux, read
 * what the kernel says about the renderers: a seccomp filter, and a PID namespace below the
 * browser's.
 */
async function assertRendererSandbox(browser: Browser): Promise<void> {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  await cdp.detach();
  const read = (pid: number) => {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    return {
      seccomp: /^Seccomp:\s+(\d)/m.exec(status)?.[1],
      depth: /^NSpid:(.*)$/m.exec(status)?.[1]?.trim().split(/\s+/).length ?? 0,
    };
  };
  const main = processInfo.find((p) => p.type === 'browser');
  const renderers = processInfo.filter((p) => p.type === 'renderer');
  if (!main || renderers.length === 0) throw new Error('no renderer process to verify');
  const depth = read(main.id).depth;
  for (const { id } of renderers) {
    const r = read(id);
    if (r.seccomp !== '2' || r.depth <= depth)
      throw new Error(`renderer ${id} is not sandboxed (seccomp mode ${r.seccomp})`);
  }
}

export async function launchBrowser(opts: BrowserOptions): Promise<BrowserSession> {
  const executablePath = resolveBrowserPath(opts.browserPath);
  const proxy = await startGuardProxy(opts.network ?? createNetworkPolicy());
  const launching = chromium.launch({
    headless: opts.headless ?? true,
    executablePath,
    // Playwright's default is false, which adds --no-sandbox.
    chromiumSandbox: !opts.unsafeNoSandbox,
    // Every connection goes through the guard proxy; "<-loopback>" removes Chromium's implicit
    // bypass for localhost and link-local addresses.
    proxy: { server: proxy.url, bypass: '<-loopback>' },
    args: [
      // UDP would not pass through the proxy: no QUIC, and no WebRTC UDP outside it.
      '--disable-quic',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-dev-shm-usage',
      // No background traffic to Google services: the only network calls are to the target site.
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-sync',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-domain-reliability',
      '--disable-client-side-phishing-detection',
      '--metrics-recording-only',
      '--disable-features=OptimizationHints,OptimizationGuideModelDownloading,MediaRouter,Translate,InterestFeedContentSuggestions,CalculateNativeWinOcclusion,AutofillServerCommunication',
    ],
  });
  const browser = await launching.catch(async (e) => {
    await proxy.close();
    // Chromium's own words, and Playwright's rewording of them. A path may contain "sandbox".
    const refused = /No usable sandbox|without --no-sandbox|chromiumSandbox/i;
    if (!opts.unsafeNoSandbox && refused.test(String((e as Error).message)))
      throw new Error(`${SANDBOX_HELP}\n\n${(e as Error).message}`);
    throw e;
  });
  const probe = await browser.newContext({ serviceWorkers: 'block' });
  const probePage = await probe.newPage();
  const defaultUa = await probePage.evaluate(() => navigator.userAgent);
  if (!opts.unsafeNoSandbox && process.platform === 'linux')
    await assertRendererSandbox(browser).catch(async (e) => {
      await browser.close().catch(() => {});
      await proxy.close();
      throw new Error(`${SANDBOX_HELP}\n\n${(e as Error).message}`);
    });
  await probe.close();
  // Honest UA: default Chromium UA plus our token, as crawlers conventionally do.
  const userAgent =
    opts.userAgent ??
    `${defaultUa.replace(/HeadlessChrome/, 'Chrome')} ${TOOL_USER_AGENT_SUFFIX}/${opts.version}`;
  const context = await browser.newContext({
    userAgent,
    viewport: { width: 1280, height: 800 },
    locale: 'en-US',
    ignoreHTTPSErrors: opts.ignoreHttpsErrors ?? false,
    acceptDownloads: false,
    // Service worker requests are not tied to a page and would hide them from the scan.
    serviceWorkers: 'block',
  });
  await context.addInitScript(INIT_SCRIPT);
  return {
    browser,
    context,
    userAgent,
    browserVersion: browser.version(),
    newPage: () => context.newPage(),
    close: async () => {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
      await proxy.close();
    },
  };
}

export interface LoadedPage {
  page: Page;
  url: string;
  finalUrl: string;
  status: number | null;
  headers: Record<string, string>;
  loadMs: number;
  networkIdle: boolean;
  consoleErrors: string[];
  failedScripts: string[];
  snapshot: Snapshot;
  data: PageData;
  axe: AxeResults | null;
  summary: PageSummary;
  error?: string;
  /** Main-frame responses that were not a followed redirect: what the site itself served. */
  documents?: string[];
  /** Addresses of the document in place before and after it was inspected. */
  documentUrls?: string[];
  /** HTTP error status the page moved on to after its first answer. */
  movedTo?: number;
  /** Status the last main-frame navigation answered with, redirects followed. */
  finalStatus?: number;
  /** The last main-frame navigation got no answer at all. */
  unanswered?: boolean;
  /** Every main-frame answer in order, redirects included (no query strings). */
  chain?: string[];
  /** Loaded, then found to have gone off-origin or to a path robots.txt disallows. */
  movedAway?: boolean;
  /** Loaded, then left out on purpose (off-origin or disallowed redirect). */
  skipped?: boolean;
}

export interface LoadOptions {
  timeoutMs: number;
  settleMs?: number;
  axe?: boolean;
  log?: (m: string) => void;
  /** The policy's list of refused destinations, to name the reason of a failed navigation. */
  blocked?: BlockedDestination[];
}

export const AXE_RULES = [
  'button-name',
  'link-name',
  'label',
  'select-name',
  'input-button-name',
  'image-alt',
  'svg-img-alt',
  'role-img-alt',
  'input-image-alt',
  'document-title',
  'html-has-lang',
  'html-lang-valid',
  'aria-allowed-attr',
  'aria-required-attr',
  'aria-required-children',
  'aria-required-parent',
  'aria-roles',
  'aria-valid-attr',
  'aria-valid-attr-value',
  'aria-hidden-body',
  'aria-hidden-focus',
  'aria-prohibited-attr',
  'aria-command-name',
  'aria-input-field-name',
  'aria-toggle-field-name',
  'label-content-name-mismatch',
  'page-has-heading-one',
  'heading-order',
  'empty-heading',
  'landmark-one-main',
  'bypass',
  'region',
  'form-field-multiple-labels',
  'autocomplete-valid',
  'tabindex',
  'target-size',
  'duplicate-id-aria',
  'nested-interactive',
  'presentation-role-conflict',
  'frame-title',
  'scrollable-region-focusable',
];

class PageDeadlineError extends Error {}

/** Playwright puts no time limit on scripts run in the page, and a busy page never answers. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PageDeadlineError()), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function snapshotPage(page: Page): Promise<Snapshot> {
  let failed = false;
  const orEmpty =
    <T>(empty: T) =>
    () => {
      failed = true;
      return empty;
    };
  const [json, text] = await Promise.all([
    page.ariaSnapshotJSON({ mode: 'ai', timeout: 10_000 }).catch(orEmpty([])),
    page.ariaSnapshot({ mode: 'ai', timeout: 10_000 }).catch(orEmpty('')),
  ]);
  return { ...buildSnapshot(json, text, page.url()), ...(failed ? { failed } : {}) };
}

export async function collectPageData(page: Page): Promise<PageData> {
  const raw = await page.evaluate(`(${PAGE_DATA_SCRIPT})(${JSON.stringify(PAGE_DATA_ARGS)})`);
  // The page can forge what comes back: keep only what survives as JSON (no BigInt, no cycles),
  // within a size limit. Shared references are cheap to send and expand exponentially here.
  let values = 2_000_000;
  let chars = 50_000_000;
  const json = JSON.stringify(raw ?? null, (key, value) => {
    values -= 1;
    chars -= key.length;
    if (typeof value === 'string') chars -= value.length;
    if (values < 0 || chars < 0) throw new Error('page data is too large');
    return value;
  });
  const data = JSON.parse(json) as PageData | null;
  if (typeof data?.title !== 'string') throw new Error('page data script returned nothing');
  return data;
}

export async function runAxe(page: Page): Promise<AxeResults | null> {
  try {
    return await new AxeBuilder({ page }).withRules(AXE_RULES).analyze();
  } catch {
    return null;
  }
}

/**
 * Navigate, wait for the page to settle (load + network idle up to a budget + settle window),
 * then collect snapshot, DOM data and axe results.
 */
export async function loadPage(page: Page, url: string, opts: LoadOptions): Promise<LoadedPage> {
  const consoleErrors: string[] = [];
  const failedScripts: string[] = [];
  const onConsole = (msg: { type(): string; text(): string }) => {
    // Resource failures are tracked through responses (with URLs); console only keeps script errors.
    if (
      msg.type() === 'error' &&
      consoleErrors.length < 50 &&
      !/^Failed to load resource/.test(msg.text())
    )
      consoleErrors.push(msg.text().slice(0, 300));
  };
  // Type of the last main-frame response, for a navigation that turns into a download.
  let documentType = '';
  const documents: string[] = [];
  // Kept for a navigation that then fails (empty error body) and for a page that moves on.
  const documentStatuses: number[] = [];
  const chain: string[] = [];
  // The main-frame navigation still waiting for an answer, or that ended without one.
  let pending: Request | undefined;
  // A later success answer is where the page ends up only once it replaces the document: a 204 or
  // a download leaves the one in place.
  let arriving: Response | undefined;
  const count = (res: Response) => {
    documents.push(res.url());
    documentStatuses.push(res.status());
  };
  const onNavigated = (frame: Frame) => {
    if (frame !== page.mainFrame() || !arriving) return;
    if (frame.url().split('#')[0] !== arriving.url().split('#')[0]) return;
    count(arriving);
    arriving = undefined;
  };
  const onResponse = (res: Response) => {
    if (res.request().isNavigationRequest() && res.frame() === page.mainFrame()) {
      pending = undefined;
      arriving = undefined;
      chain.push(`${res.status()} ${withoutQuery(res.url()).slice(0, 300)}`);
      // Too long: drop from the middle, so that the start and the destination stay.
      if (chain.length > 25) chain.splice(12, 1);
      documentType = res.headers()['content-type'] ?? '';
      // A 3xx without "Location" is rendered like any other document.
      const followed = [301, 302, 303, 307, 308].includes(res.status()) && !!res.headers().location;
      if (!followed) {
        // The first answer and an error count as they come; so does any download of the first.
        if (documentStatuses.length === 0 || res.status() >= 400) count(res);
        else arriving = res;
      }
    }
    const type = res.request().resourceType();
    if (
      res.status() >= 400 &&
      failedScripts.length < 20 &&
      /^(script|stylesheet|document|fetch|xhr)$/.test(type) &&
      !/favicon|apple-touch-icon/i.test(res.url())
    )
      failedScripts.push(`${res.url()} (HTTP ${res.status()}, ${type})`);
  };
  const onPageError = (err: Error) => {
    if (consoleErrors.length < 50)
      consoleErrors.push(`Uncaught: ${String(err.message ?? err).slice(0, 300)}`);
  };
  const onRequestFailed = (req: Request) => {
    // Cancelled (window.stop, a download): nothing is left waiting, the document stays.
    if (req === pending && req.failure()?.errorText === 'net::ERR_ABORTED') pending = undefined;
    if (req.resourceType() === 'script' && failedScripts.length < 20) failedScripts.push(req.url());
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);
  page.on('framenavigated', onNavigated);

  const started = Date.now();
  let status: number | null = null;
  let headers: Record<string, string> = {};
  let error: string | undefined;
  let networkIdle = false;
  // Where this page's main frame tried to navigate, redirect hops included.
  const navigated = new Set<string>();
  const onRequest = (req: Request) => {
    if (!req.isNavigationRequest() || req.frame() !== page.mainFrame()) return;
    pending = req;
    const u = new URL(req.url());
    navigated.add(`${canonicalHost(u.hostname)}|${portOf(u)}`);
  };
  page.on('request', onRequest);
  let crashed = false;
  const onCrash = () => {
    crashed = true;
  };
  page.on('crash', onCrash);
  try {
    const resp = await page.goto(url, { waitUntil: 'load', timeout: opts.timeoutMs });
    status = resp?.status() ?? null;
    headers = resp?.headers() ?? {};
    try {
      await page.waitForLoadState('networkidle', { timeout: Math.min(10_000, opts.timeoutMs) });
      networkIdle = true;
    } catch {
      networkIdle = false;
    }
  } catch (e) {
    error = String((e as Error).message ?? e).split('\n')[0];
  }
  const loadMs = Date.now() - started;
  const refused = () => {
    // Other requests (subresources, the browser's own) are refused too: match the destination.
    const last = opts.blocked
      ?.slice()
      .reverse()
      .find((b) => navigated.has(`${b.host}|${b.port}`));
    return last && `blocked by network policy: ${last.host}:${last.port} (${last.reason})`;
  };
  if (error) error = refused() ?? error;
  // The worst answer of the chain: moving on to a 401 that never finishes must not replace a 500.
  const failedWith = worstError(documentStatuses);
  if (error && failedWith) status = failedWith;
  // A plain HTTP agent ignores "attachment" and reads the document.
  // With no type at all a client guesses, so it counts as a document too.
  if (error?.includes('Download is starting') && (!documentType || /html/i.test(documentType)))
    error = 'an HTML document was served as a download';

  // A page that stops answering counts as not loaded: nothing on it can be read or used.
  const unresponsive = (e: unknown) => {
    if (e instanceof PageDeadlineError)
      error ??= `the page stopped responding (no script answer within ${opts.timeoutMs} ms)`;
    return e instanceof PageDeadlineError;
  };

  // Mark settle point for mutation counting, then wait the settle window.
  await within(
    page.evaluate(() => {
      const s = (window as unknown as { __awc?: { settled: boolean } }).__awc;
      if (s) s.settled = true;
    }),
    opts.timeoutMs,
  ).catch(unresponsive);
  await page.waitForTimeout(opts.settleMs ?? 2000).catch(() => {
    crashed = true;
  });
  // A later navigation (script, meta refresh) that failed leaves Chromium's error page behind.
  if (!error && page.url().startsWith('chrome-error:'))
    error = refused() ?? 'the page navigated to an unreachable address';

  // Where the document in place was loaded from. The page can redefine what evaluating this
  // returns, so the value only counts for an address of the page's own origin.
  const documentUrls: string[] = [];
  const readDocumentUrl = async () => {
    if (error) return;
    const value: unknown = await within(page.evaluate('window.__awcUrl'), opts.timeoutMs).catch(
      unresponsive,
    );
    if (
      typeof value === 'string' &&
      URL.canParse(value) &&
      new URL(value).origin === new URL(page.url()).origin
    )
      documentUrls.push(value);
  };
  // Read before and after the collection, so that a move in either direction shows.
  await readDocumentUrl();

  let snapshot = error ? buildSnapshot([], '') : await snapshotPage(page);
  let data = error
    ? emptyPageData()
    : await within(collectPageData(page), opts.timeoutMs).catch((e) => {
        if (unresponsive(e)) return emptyPageData();
        opts.log?.(`page data collection failed: ${String(e)}`);
        return { ...emptyPageData(), truncated: ['*'] };
      });
  if (error) snapshot = buildSnapshot([], '');
  // An axe run that takes too long is a missing sample, like one that failed.
  const axe =
    error || opts.axe === false
      ? null
      : await within(runAxe(page), opts.timeoutMs).catch(() => null);
  await readDocumentUrl();
  // about:blank, blob: or data: in place of the page: what the site served was not inspected.
  const replaced = !error && !/^https?:/.test(page.url());
  // Whatever was read before or after the renderer died is not the page.
  if (crashed || replaced || error) {
    error ??= crashed ? 'the page crashed' : 'the page replaced itself with another document';
    snapshot = buildSnapshot([], '');
    data = emptyPageData();
  }
  // The page runs in the same world as the script: an answer without the list is not trusted.
  if (!Array.isArray(data.truncated)) data.truncated = ['*'];
  if (snapshot.failed) data.truncated.push('snapshot');
  if (!error && opts.axe !== false && !axe) data.truncated.push('axe');
  // The page moved on to an HTTP error. What is in place is inspected, but it is not all the site
  // served: an empty answer raises no error and leaves a blank document.
  const movedTo = worstError(documentStatuses.slice(1));
  if (!error && movedTo) data.truncated.push('*', 'snapshot', 'axe');

  page.off('console', onConsole);
  page.off('pageerror', onPageError);
  page.off('requestfailed', onRequestFailed);
  page.off('response', onResponse);
  page.off('framenavigated', onNavigated);
  page.off('request', onRequest);
  page.off('crash', onCrash);

  const finalUrl = error || page.url() === 'about:blank' ? url : page.url();
  const summary: PageSummary = {
    url,
    finalUrl,
    status,
    title: data.title,
    loadMs,
    interactiveCount: snapshot.nodes.filter((n) => n.ref && isInteractiveRole(n.role)).length,
    snapshotChars: snapshot.chars,
    consoleErrors: consoleErrors.length,
    error,
  };
  return {
    page,
    url,
    finalUrl,
    status,
    headers,
    loadMs,
    networkIdle,
    consoleErrors,
    failedScripts,
    snapshot,
    data,
    axe,
    summary,
    error,
    documents,
    documentUrls,
    movedTo,
    finalStatus: documentStatuses.at(-1),
    unanswered: pending !== undefined,
    chain,
  };
}

/** Origin and path: query strings can carry session or sign-in tokens. */
export function withoutQuery(url: string): string {
  return url.split(/[?#]/)[0] ?? url;
}

/** The worst HTTP error among answers; a 401 (the login boundary) counts only when alone. */
export function worstError(statuses: number[]): number | undefined {
  const errors = statuses.filter((s) => s >= 400);
  const broken = errors.filter((s) => s !== 401);
  return broken.length ? broken.reduce((worst, s) => Math.max(worst, s)) : errors[0];
}

function isInteractiveRole(role: string): boolean {
  return (
    role === 'button' ||
    role === 'link' ||
    role === 'textbox' ||
    role === 'searchbox' ||
    role === 'combobox' ||
    role === 'checkbox' ||
    role === 'radio' ||
    role === 'switch' ||
    role === 'slider' ||
    role === 'spinbutton' ||
    role === 'tab' ||
    role === 'menuitem' ||
    role === 'listbox'
  );
}

export function emptyPageData(): PageData {
  return {
    title: '',
    lang: '',
    textLength: 0,
    htmlLength: 0,
    hiddenBlocks: [],
    htmlComments: [],
    forms: [],
    links: [],
    overlays: [],
    nonSemanticClickables: [],
    landmarks: { main: 0, nav: 0, search: 0, banner: 0, contentinfo: 0 },
    headings: [],
    jsonLd: [],
    canvas: { coverage: 0, count: 0 },
    iframes: [],
    passwordFieldsOutsideForms: 0,
    looseFields: { count: 0, unnamed: 0 },
    inputTypeSearch: 0,
    customWidgets: [],
    draggables: 0,
    contentEditable: 0,
    positiveTabindex: 0,
    consequentialControls: [],
    secretHits: [],
    webmcp: {
      api: null,
      native: false,
      tools: [],
      declarativeForms: 0,
      polyfillFingerprint: false,
    },
    closedShadowRoots: 0,
    closedShadowHosts: [],
    clickListenerCount: 0,
    mutations: 0,
    mutationsAfterSettle: 0,
    cls: 0,
    runtimeErrors: [],
    challengeMarkers: [],
    viewport: { width: 0, height: 0 },
    truncated: [],
  };
}
