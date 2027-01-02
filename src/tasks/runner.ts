import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type BrowserSession, withoutQuery } from '../browser/session.js';
import type { ScanOptions, TaskDefinition, TaskResult, TaskVerdict } from '../types.js';
import { stripControl } from '../util/text.js';
import { capturePageState, evaluateAll } from './assertions.js';
import { type AgentOutcome, runBaselineAgent } from './baseline.js';
import { runLlmAgent } from './llm-agent.js';
import { createProvider, resolveLlmOptions } from './llm-provider.js';
import { BlockedError, BrowserTools } from './tools.js';

export interface RunTasksOptions extends ScanOptions {
  timeoutMs: number;
  version: string;
  log: (m: string) => void;
}

export async function runTasks(
  session: BrowserSession,
  tasks: TaskDefinition[],
  opts: RunTasksOptions,
): Promise<TaskResult[]> {
  const results: TaskResult[] = [];
  const agentKind = opts.agent ?? 'baseline';
  const provider = agentKind === 'llm' ? createProvider(resolveLlmOptions(opts.llm ?? {})) : null;
  for (const task of tasks) {
    results.push(await runTask(session, task, opts, agentKind, provider));
  }
  return results;
}

async function runTask(
  session: BrowserSession,
  task: TaskDefinition,
  opts: RunTasksOptions,
  agentKind: 'baseline' | 'llm',
  provider: ReturnType<typeof createProvider> | null,
): Promise<TaskResult> {
  const started = Date.now();
  const startUrl = task.start ? new URL(task.start, opts.url).toString() : opts.url;
  const safety = task.safety ?? 'read-only';
  const page = await session.newPage();
  const consoleErrors: string[] = [];
  page.on(
    'pageerror',
    (e) => consoleErrors.length < 20 && consoleErrors.push(String(e.message).slice(0, 200)),
  );
  let crashed = false;
  page.on('crash', () => {
    crashed = true;
  });
  // Set while the main frame shows the answer to a navigation that failed or was an HTTP error.
  let inaccessible: { status?: number; where: string } | undefined;
  const warnings = new Set<string>();
  const failedAt = (what: string, url: string, status?: number) => {
    const where = `${what} at ${withoutQuery(url).slice(0, 300)}`;
    if (warnings.size < 10) warnings.add(where);
    return { status, where };
  };
  // A success answer ends an earlier failure only once it replaces the document: a download
  // without "Content-Disposition" leaves the error page in place.
  let arriving: string | undefined;
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame() || frame.url().split('#')[0] !== arriving) return;
    inaccessible = undefined;
    arriving = undefined;
  });
  page.on('response', (res) => {
    if (!res.request().isNavigationRequest() || res.frame() !== page.mainFrame()) return;
    const status = res.status();
    const headers = res.headers();
    // These leave the document in place as it was.
    if (
      status === 204 ||
      status === 205 ||
      /^attachment/i.test(headers['content-disposition'] ?? '')
    )
      return;
    if (status >= 300 && status < 400 && headers.location) return;
    arriving = status >= 400 ? undefined : res.url().split('#')[0];
    if (status >= 400) inaccessible = failedAt(`HTTP ${status}`, res.url(), status);
  });
  page.on('requestfailed', (req) => {
    if (!req.isNavigationRequest() || req.frame() !== page.mainFrame()) return;
    const why = req.failure()?.errorText ?? 'request failed';
    // Aborted: a download, or one navigation replaced by the next. An empty error answer was
    // already recorded with its status.
    if (why !== 'net::ERR_ABORTED' && why !== 'net::ERR_HTTP_RESPONSE_CODE_FAILURE')
      inaccessible = failedAt(why, req.url());
  });
  const screenshots: { label: string; path: string }[] = [];
  const shotDir = opts.outputDir ? join(opts.outputDir, 'screenshots') : null;
  if (shotDir && opts.screenshots !== false) mkdirSync(shotDir, { recursive: true });
  const shoot = async (label: string) => {
    if (!shotDir || opts.screenshots === false) return;
    const file = join(shotDir, `${task.name.replace(/[^a-z0-9-]/gi, '_')}-${label}.png`);
    try {
      await page.screenshot({ path: file, fullPage: false });
      screenshots.push({ label, path: file });
    } catch {}
  };

  const agentMs = Math.max(60_000, opts.timeoutMs * 4);
  // Scripts run in the page have no time limit; closing the page fails whatever still waits on it.
  let stuck = false;
  const watchdog = setTimeout(
    () => {
      stuck = true;
      void page.close().catch(() => {});
    },
    agentMs + opts.timeoutMs * 2,
  );

  const tools = new BrowserTools(page, {
    safety,
    allowForms: !!opts.allowForms,
    allowConsequential: !!opts.allowConsequential,
    origin: new URL(opts.url).origin,
  });
  const base: Omit<
    TaskResult,
    'verdict' | 'reason' | 'finalUrl' | 'finalTitle' | 'assertions' | 'durationMs'
  > = {
    name: task.name,
    goal: task.goal,
    agent: agentKind,
    model: provider?.model,
    safety,
    startUrl,
    steps: tools.steps,
    screenshots,
    consoleErrors,
  };
  let outcome: AgentOutcome;
  let error: string | undefined;
  let opened = false;
  try {
    const resp = await page.goto(startUrl, { waitUntil: 'load', timeout: opts.timeoutMs });
    opened = true;
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    await shoot('start');
    if (resp && resp.status() >= 400) {
      outcome = { status: 'blocked', reason: `HTTP ${resp.status()} on start URL` };
      const r = finish(
        { ...base, warnings: [...warnings] },
        resp.status() === 429 ? 'INCONCLUSIVE' : 'BLOCKED',
        outcome.reason,
        page,
        [],
        started,
        outcome,
        resp.status() === 401 ? 'login-required' : 'http-error',
      );
      await shoot('end');
      await page.close().catch(() => {});
      clearTimeout(watchdog);
      return await r;
    }
    const runOpts = {
      maxSteps: task.max_steps ?? opts.llm?.maxSteps ?? 15,
      deadlineMs: agentMs,
      log: opts.log,
    };
    outcome = provider
      ? await runLlmAgent(tools, task, provider, runOpts)
      : await runBaselineAgent(tools, task, runOpts);
  } catch (e) {
    // Chromium fails the navigation itself when an HTTP error has no body: still an answer.
    if (!opened && inaccessible?.status) {
      const reason = `HTTP ${inaccessible.status} on start URL`;
      outcome = { status: 'blocked', reason, blocker: new BlockedError('http-error', reason) };
    } else {
      error = String((e as Error).message ?? e).split('\n')[0];
      outcome = { status: 'error', reason: error ?? 'error' };
    }
  }
  await shoot(outcome.status === 'done' ? 'end' : 'failure');

  let verdict: TaskVerdict;
  let reason: string;
  let assertions: TaskResult['assertions'] = [];
  const state = await capturePageState(page, startUrl).catch(() => null);
  // Whatever was concluded from a page that had to be closed under the agent is not a result.
  if (stuck)
    outcome = {
      status: 'error',
      reason: 'task time limit exceeded (unresponsive page or slow agent)',
    };
  if (crashed) outcome = { status: 'error', reason: 'the page crashed' };
  if (state && outcome.status !== 'error')
    assertions = evaluateAll(task.success, state, outcome.answer);
  const allHold = assertions.length > 0 && assertions.every((a) => a.holds);
  if (outcome.status === 'error') {
    verdict = 'INCONCLUSIVE';
    reason = `runner error: ${outcome.reason}`;
  } else if (outcome.status === 'blocked') {
    verdict = 'BLOCKED';
    reason = outcome.reason;
  } else if (outcome.status === 'done') {
    verdict = allHold ? 'PASS' : 'FAIL';
    reason = allHold
      ? outcome.reason
      : `agent reported done but ${assertions.filter((a) => !a.holds).length} success criteria do not hold`;
  } else {
    verdict = allHold ? 'FAIL' : 'FAIL';
    reason = allHold
      ? `success criteria hold on the final page but the agent gave up: ${outcome.reason}`
      : outcome.reason;
  }
  // A task that ends on a link that could not be used did not succeed, whatever its criteria say.
  let blocker = outcome.blocker?.kind;
  // A bot wall the agent saw stays what it is; otherwise the status of the final page decides.
  const wall = blocker === 'captcha' || blocker === 'consequential-step';
  if (inaccessible && !wall && verdict !== 'INCONCLUSIVE') {
    if (inaccessible.status === 429) {
      verdict = 'INCONCLUSIVE';
      reason = `rate limited: the task ended on ${inaccessible.where}`;
    } else if (inaccessible.status === 401) {
      verdict = 'BLOCKED';
      reason = `authentication required: the task ended on ${inaccessible.where}`;
      blocker = 'login-required';
    } else if (verdict === 'PASS' || inaccessible.status === 403) {
      // 403, like 401, is content the agent was not given: the site blocked it.
      verdict = 'BLOCKED';
      reason = `the task ended on an inaccessible page (${inaccessible.where})`;
      blocker = 'http-error';
    }
  }
  const usage = provider ? { ...provider.usage } : undefined;
  const result = await finish(
    { ...base, usage, error, warnings: [...warnings] },
    verdict,
    reason,
    page,
    assertions,
    started,
    outcome,
    blocker,
  );
  clearTimeout(watchdog);
  await page.close().catch(() => {});
  opts.log(`task ${task.name}: ${verdict} (${tools.steps.length} steps) ${reason}`);
  return result;
}

async function finish(
  base: Omit<
    TaskResult,
    'verdict' | 'reason' | 'finalUrl' | 'finalTitle' | 'assertions' | 'durationMs'
  >,
  verdict: TaskVerdict,
  reason: string,
  page: { url(): string; title(): Promise<string> },
  assertions: TaskResult['assertions'],
  started: number,
  outcome: AgentOutcome,
  blocker?: TaskResult['blocker'],
): Promise<TaskResult> {
  return {
    ...base,
    verdict,
    reason: stripControl(reason).slice(0, 500),
    finalUrl: page.url(),
    finalTitle: await page.title().catch(() => ''),
    assertions,
    answer: outcome.answer,
    blocker: verdict === 'BLOCKED' ? (blocker ?? 'bot-wall') : undefined,
    durationMs: Date.now() - started,
  };
}
