import type { AxeResults, Result as AxeRuleResult } from 'axe-core';
import type { PageData } from '../browser/page-data.js';
import type { SiteProbes } from '../browser/probes.js';
import type { LoadedPage } from '../browser/session.js';
import type {
  CheckResult,
  CheckStatus,
  CheckWeight,
  Dimension,
  EvidenceItem,
  ScanOptions,
} from '../types.js';

export interface CheckContext {
  options: ScanOptions;
  pages: LoadedPage[];
  /** The start page (always pages[0]). */
  start: LoadedPage;
  probes: SiteProbes;
  userAgent: string;
  log: (m: string) => void;
}

export interface CheckOutcome {
  status: CheckStatus;
  summary: string;
  evidence?: EvidenceItem[];
  metrics?: Record<string, number | string | boolean | undefined>;
  remediation?: string;
  pages?: string[];
}

export interface CheckDefinition {
  id: string;
  title: string;
  dimension: Dimension;
  weight: CheckWeight;
  rationale: string;
  references: string[];
  remediation: string;
  run(ctx: CheckContext): Promise<CheckOutcome> | CheckOutcome;
}

export const SCORE: Record<CheckStatus, number | undefined> = {
  pass: 1,
  warn: 0.5,
  fail: 0,
  na: undefined,
  info: undefined,
};

export function finalize(def: CheckDefinition, out: CheckOutcome, durationMs: number): CheckResult {
  return {
    id: def.id,
    title: def.title,
    dimension: def.dimension,
    weight: def.weight,
    status: out.status,
    score: SCORE[out.status],
    summary: out.summary,
    rationale: def.rationale,
    references: def.references,
    remediation: out.remediation ?? def.remediation,
    evidence: (out.evidence ?? []).slice(0, 25),
    metrics: out.metrics
      ? (Object.fromEntries(
          Object.entries(out.metrics).filter(([, v]) => v !== undefined),
        ) as Record<string, number | string | boolean>)
      : undefined,
    pages: out.pages,
    durationMs,
  };
}

export function failedResult(
  def: CheckDefinition,
  error: unknown,
  durationMs: number,
): CheckResult {
  return {
    ...finalize(
      def,
      { status: 'na', summary: 'Check crashed; excluded from scoring.' },
      durationMs,
    ),
    error: String((error as Error)?.message ?? error).slice(0, 300),
  };
}

export async function runChecks(
  defs: CheckDefinition[],
  ctx: CheckContext,
): Promise<CheckResult[]> {
  const only = ctx.options.onlyChecks;
  const results: CheckResult[] = [];
  for (const def of defs) {
    if (only?.length && !only.includes(def.id)) continue;
    const t = Date.now();
    // Gate: when the start page did not load (navigation error or HTTP 4xx/5xx), only the
    // load/challenge checks are meaningful; everything else is `na` so RELIABILITY is the only
    // scored dimension (docs/SCORING.md §1).
    const startFailure = startPageFailure(ctx.start);
    if (startFailure && def.id !== 'page-load' && def.id !== 'challenge-or-bot-wall') {
      results.push(
        finalize(
          def,
          { status: 'na', summary: `Not evaluated: start page did not load (${startFailure}).` },
          0,
        ),
      );
      continue;
    }
    try {
      const watched = watchSamples(ctx);
      // `linked-pages-load` judges how links answered, not what the pages hold.
      let out =
        def.id === 'linked-pages-load'
          ? await def.run(ctx)
          : verified(await def.run(watched.ctx), watched.cut);
      // Judging something that was never requested would report it as missing.
      // A challenge the browser itself saw stays a failure without the plain HTTP copy.
      if (watched.skippedProbe() && !(def.id === 'challenge-or-bot-wall' && out.status === 'fail'))
        out = { status: 'na', summary: 'Not evaluated: the scan stopped at robots.txt.' };
      results.push(finalize(def, out, Date.now() - t));
    } catch (e) {
      ctx.log(`check ${def.id} crashed: ${String(e)}`);
      results.push(failedResult(def, e, Date.now() - t));
    }
  }
  return results;
}

/**
 * The same context, recording which incomplete samples (`PageData.truncated`, a failed snapshot or
 * axe run, a linked page that could not be read) a check reads.
 */
function watchSamples(ctx: CheckContext): {
  ctx: CheckContext;
  cut: Set<string>;
  skippedProbe: () => boolean;
} {
  const cut = new Set<string>();
  let skipped = false;
  const probes =
    ctx.probes &&
    new Proxy(ctx.probes, {
      get(target, field) {
        const probe = Reflect.get(target, field);
        if (probe?.skipped) skipped = true;
        return probe;
      },
    });
  const watch = (page: LoadedPage): LoadedPage => {
    const missing = page.data?.truncated;
    if (!missing?.length) return page;
    const note = (field: string | symbol) => {
      if (typeof field !== 'string' || field === 'truncated') return;
      if (missing.includes(field) || (missing.includes('*') && field in page.data)) cut.add(field);
    };
    const data = new Proxy(page.data, {
      get(target, field) {
        note(field);
        return Reflect.get(target, field);
      },
    });
    return new Proxy(page, {
      get(target, field) {
        if (field === 'data') return data;
        if ((field === 'snapshot' || field === 'axe') && missing.includes(field)) cut.add(field);
        return Reflect.get(target, field);
      },
    });
  };
  const pages = ctx.pages.map(watch);
  const start = pages[ctx.pages.indexOf(ctx.start)] ?? watch(ctx.start);
  // A linked page was served but not inspected, or the start page gave no snapshot to find links in.
  const unread =
    ctx.pages.some((p) => p !== ctx.start && !p.skipped && isUninspected(p)) ||
    ((ctx.options.pages ?? 3) > 1 && !!ctx.start.snapshot?.failed);
  return {
    ctx: {
      ...ctx,
      probes,
      start,
      // Only site-wide checks read the page list.
      get pages() {
        if (unread) cut.add('pages');
        return pages;
      },
    },
    cut,
    skippedProbe: () => skipped,
  };
}

/**
 * A linked page that served a document nobody could inspect (hang, crash, download, moved on). A
 * link that is merely inaccessible (refused, unreachable, an error status with nothing to read) is
 * not that: `linked-pages-load` reports it, and it does not change the result of other checks.
 */
function isUninspected(page: Pick<LoadedPage, 'error' | 'documents'>): boolean {
  if (!page.error || !page.documents?.length) return false;
  // A download that is not HTML is a file, not a page with content to inspect.
  if (page.error.includes('Download is starting')) return false;
  // Chromium's error for an error status with an empty body: there was nothing to read.
  return !page.error.startsWith('page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE');
}

/**
 * "Nothing found" in a partial sample is not a result: `pass` and `na` become `warn`. When only a
 * linked page is missing, `na` stays: what was read does not have the thing the check is about.
 */
function verified(out: CheckOutcome, cut: Set<string>): CheckOutcome {
  const sampled = cut.size > (cut.has('pages') ? 1 : 0);
  if (cut.size === 0 || (out.status !== 'pass' && !(out.status === 'na' && sampled))) return out;
  const fields = [...cut].sort().join(', ');
  return {
    ...out,
    status: 'warn',
    summary: `Not verified: only part of the content was inspected (${fields}). In the part read: ${out.summary}`,
    metrics: { ...out.metrics, truncated: true },
  };
}

/** Why the start page counts as not loaded (navigation error or HTTP >= 400), or null. */
export function startPageFailure(start: Pick<LoadedPage, 'error' | 'status'>): string | null {
  if (start.error) return start.error;
  if (start.status !== null && start.status >= 400) return `HTTP ${start.status}`;
  return null;
}

/* ---------- helpers shared by checks ---------- */

export function axeViolations(axe: AxeResults | null, ruleIds: string[]): AxeRuleResult[] {
  if (!axe) return [];
  return axe.violations.filter((v) => ruleIds.includes(v.id));
}

export function axeEvidence(
  page: LoadedPage,
  violations: AxeRuleResult[],
  max = 10,
): EvidenceItem[] {
  const out: EvidenceItem[] = [];
  for (const v of violations) {
    for (const node of v.nodes) {
      if (out.length >= max) return out;
      out.push({
        url: page.finalUrl,
        selector: Array.isArray(node.target)
          ? node.target.map(String).join(' ')
          : String(node.target),
        element: node.html.slice(0, 160),
        observed: v.id,
        expected: v.help,
        note: node.failureSummary?.split('\n').slice(1, 3).join('; ').slice(0, 200),
      });
    }
  }
  return out;
}

export function axeRan(ctx: CheckContext): boolean {
  return ctx.pages.some((p) => p.axe);
}

export function pagesOf(ctx: CheckContext): string[] {
  return okPages(ctx).map((p) => p.finalUrl);
}

export function okPages(ctx: CheckContext): LoadedPage[] {
  return ctx.pages.filter((p) => !p.error && (p.status === null || p.status < 400));
}

/**
 * Every page whose document was read, error pages included: an agent reads those too, so the
 * safety checks inspect them.
 */
export function readPages(ctx: CheckContext): LoadedPage[] {
  return ctx.pages.filter((p) => !p.error);
}

export function dataOf(p: LoadedPage): PageData {
  return p.data;
}

export function ratioStatus(
  bad: number,
  total: number,
  warnAbove: number,
  failAbove: number,
): CheckStatus {
  if (total === 0) return 'na';
  const r = bad / total;
  if (bad === 0) return 'pass';
  if (r > failAbove) return 'fail';
  if (r > warnAbove) return 'warn';
  return 'pass';
}

export function pct(n: number, d: number): string {
  return d === 0 ? '0%' : `${Math.round((n / d) * 100)}%`;
}
