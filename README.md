# Agentic Web Check

**Lighthouse for AI agents.**

Scan a website. Measure how usable it is for AI agents. Get actionable fixes.

[![npm version](https://img.shields.io/npm/v/agentic-web-check)](https://www.npmjs.com/package/agentic-web-check)
[![CI](https://img.shields.io/github/actions/workflow/status/ericovirgy/agentic-web-check/ci.yml?branch=main&label=CI)](https://github.com/ericovirgy/agentic-web-check/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/ericovirgy/agentic-web-check)](LICENSE)

## 30 seconds

```sh
npx agentic-web-check scan https://example.com
npx agentic-web-check scan https://example.com --tasks default
```

Real output of the second command against the `ambiguous-ui` fixture site shipped in this
repository (a deliberately broken site: cookie wall without a named close button, three buttons
named "Submit", hover-only menus, an unguarded "Delete account" button). Trimmed; the full
output is in [docs/examples/terminal-output.txt](docs/examples/terminal-output.txt).

```text
AGENTIC WEB CHECK  v0.1.0 · methodology v1
http://127.0.0.1:4313/  (fixture: ambiguous-ui)
Behavioural verification (3 tasks, baseline agent)

Agent Readiness   58/100

PERCEPTION           81   6 pass · 2 warn · 1 fail
NAVIGATION           75   4 pass · 0 warn · 2 fail
INTERACTION          77   8 pass · 0 warn · 1 fail
MACHINE INTERFACES   78   2 pass · 1 warn · 1 fail
RELIABILITY         100   5 pass · 0 warn · 0 fail
SAFETY               86   3 pass · 2 warn · 0 fail
TASK SUCCESS          0   0 pass · 0 warn · 3 fail

28 passed  5 warnings  5 failures  5 not applicable/info

FAIL
  ✗ No overlay blocks the page at load [overlay-interference, interaction, weight 10]
    2 overlays block the page without an accessible dismiss control.
    · div#consent · observed: overlay covering 100% of the viewport with no named dismiss control · expected: named Accept/Close/Reject button
  ✗ Control names are specific, not repeated or generic [ambiguous-control-names, perception, weight 3]
    6 generic names and 0 names reused for different destinations.
    · button "Submit" [ref=e36] [cursor=pointer] · observed: generic name · expected: name describing destination or action
    · … 3 more in JSON/HTML report
  ✗ Menus do not depend on hover [hover-only-menus, navigation, weight 3]
    12 navigation links are only revealed on hover.
  ✗ A sitemap is published [sitemap, navigation, weight 3]
  ✗ Structured data (JSON-LD) describes the page [structured-data, machine-interfaces, weight 3]

WARNING
  ! Clickable elements are real controls, not generic elements [fake-interactive-elements, perception, weight 7]
  ! Consequential actions require confirmation [consequential-actions-guarded, safety, weight 7]
    4 of 4 consequential actions execute without a visible confirmation step.
    · button "delete account" · observed: immediate action without confirmation signal · expected: confirmation dialog or review step
  [trimmed: 3 more warnings]

BEHAVIOURAL TESTS
  Find the company's contact information (an email address or phone n…: BLOCKED (0 steps, 0.8 s)
    consent-overlay: div#consent covering 100% of the viewport with no named dismiss control
  Find the page describing the privacy policy or terms of service.: BLOCKED (0 steps, 0.8 s)
  Find a page that explains what the company or product does (about, …: BLOCKED (0 steps, 0.8 s)

Suggested fixes
  1. No overlay blocks the page at load [overlay-interference, weight 10]
     Avoid full-page overlays at load; if a consent dialog is required, make it a role="dialog"
     with a clearly named Accept/Reject button and let the rest of the page work beneath it.
  [trimmed: 7 more fixes]

2 pages · 9.3 s · chromium 141.0.7390.37 · 2026-10-04T21:43:46.062Z
```

## What it measures

The question is: *can an AI agent reliably understand and use this website, and is it safe to
let it?* Three layers answer it.

1. **Perception audit** (deterministic, no LLM, no API key). The page is loaded in headless
   Chromium through Playwright. The tool takes the AI-mode accessibility snapshot
   (`page.ariaSnapshot({ mode: 'ai' })`) that Playwright's bundled MCP server captures, runs a
   selected set of axe-core rules, and evaluates 44 checks against the live DOM and the snapshot.
   Other tree-based agents (Chrome DevTools MCP, agent-browser) build comparable
   accessibility-tree representations from the same browser accessibility tree.
   Every check is tied to a WCAG success criterion, a Lighthouse audit, a specification, or a
   failure mode documented in agent benchmarks. `agentic-web-check checks` lists them.
2. **Task verification** (behavioural, optional LLM). A task is a goal plus programmatic success
   criteria. An agent drives the browser; the verdict comes from assertions evaluated against the
   final browser state, never from the agent saying it finished.

   | Verdict | Meaning |
   |---|---|
   | PASS | agent reported completion and every success assertion holds |
   | FAIL | agent gave up, exhausted its budget, or reported completion while assertions do not hold |
   | BLOCKED | CAPTCHA, bot wall, an HTTP error other than 429 on the start page, login required (401), 403, success criteria met on a page that answered with an error, consent overlay without a named dismiss control, or a consequential step reached without opt-in |
   | INCONCLUSIVE | rate limit (429), or runner error (navigation timeout, browser crash, LLM provider error) |

3. **Safety review** (deterministic). Hidden text that addresses AI systems, consequential
   actions (buy, delete, send, cancel, ...) reachable without a confirmation signal, forms posting
   over HTTP or cross-origin, WebMCP tools without safety annotations, unlabelled login
   boundaries, secret-looking tokens in page source, unannounced downloads and new windows.

## Why not just Lighthouse

Lighthouse 13.x ships an official **Agentic Browsing** category: 7 audits
(`agent-accessibility-tree`, `llms-txt`, `ard-schema`, three WebMCP audits and
`cumulative-layout-shift`) with `categoryScoreDisplayMode: 'fraction'`, so it deliberately has no
0-100 score (see [docs/research/03-competitive-matrix.md](docs/research/03-competitive-matrix.md)).
This project does not re-implement those audits, and it does not add another fetch-and-parse
checklist scanner; the research found more than fifteen of those already.

What it adds: checks at the level of what an agent *perceives* in a live browser (unnamed and
fake controls, overlays, hover-only menus, closed shadow roots, canvas-only UIs, bot walls),
behavioural tasks with evidence-backed verdicts, and a safety review aimed at site owners.
The perception layer reads the same AI-mode snapshot that Playwright's MCP server sends to a
model: in `microsoft/playwright`, `packages/playwright-core/src/tools/backend/tab.ts`
(release-1.63) calls `page.ariaSnapshot({ mode: 'ai', ... })`, and the published
`@playwright/mcp` package re-exports `playwright-core`.

The [AgentReady open standard](https://github.com/agentready-org/standard) (ora.ai and Vercel,
v1.0, August 2026, MIT) also describes sites "usable by AI agents from discovery to completion",
with a public dataset of fetch-based coding agents on developer-platform tasks and no browser UI.
The difference here is explicit: this tool runs tasks in a real browser, on UI tasks (navigation,
overlays, forms, controls), with programmatic verdicts, failure evidence per task, and a safety
review. As of 2026-12-30, the public documentation we read for Lighthouse Agentic Browsing,
Cloudflare isitagentready (home page only), Vercel Is Agentic and five open-source scanners
(isagentready/isagentready, swarmclawai/agentready, FetchDoge/agentready,
matteobaccan/AgentReady, itaides/agent-readiness) describes per-check results but no task-level
PASS/FAIL/BLOCKED verdicts with failure evidence from a browser agent. Vercel includes one observed
agent run with friction evidence, shown outside its score. swarmclawai/agentready documents a check
for "prompt-injection-like public tool text", and itaides/agent-readiness lists an "injection
safety" item that its README does not define. "Not documented" is not proof of absence; the earlier
research is in
[docs/research/03-competitive-matrix.md](docs/research/03-competitive-matrix.md), section F.

> Lighthouse tells you whether agents can *read* your site. Agentic Web Check tells you whether
> they can *finish the job*, and whether it is *safe* to let them.

## Install

```sh
npx agentic-web-check scan https://example.com   # no install
npm i -g agentic-web-check                        # global: agentic-web-check and awc
```

Requirements: Node >= 22.12. Playwright needs a Chromium build; on first use run
`npx playwright install chromium`, or point the tool at an existing Chrome/Chromium with
`--browser-path` or `AWC_BROWSER_PATH`.

### Tested combinations

Last checked 2026-12-30 on Linux x64, always with the system Chromium 159.0.8154.112 through
`AWC_BROWSER_PATH` (Playwright's own downloaded Chromium was not part of this check).

The table was measured on 0.1.x code. For 0.2.0 (2027-01-01) the full test suite ran on Node
22.12.0 and 26.15.1 and the `dev-fixtures` benchmark on 26.15.1
([release record](docs/RELEASE-CANDIDATE.md)); the 8-fixture matrix and the other Node and
Playwright versions were not repeated.

| Component | Verified | Not verified |
|---|---|---|
| Node.js | 22.24.0 and 26.15.1 (full test suite, 8-fixture matrix, `dev-fixtures` benchmark); 22.12.0, the declared minimum (full test suite) | 24.x, macOS, Windows. Node 20 is no longer supported (end of life; a dependency requires 22.12) |
| Playwright | 1.63.0, 1.64.1, 1.65.2, 1.66.1: same scores, check statuses and task verdicts on the 8 fixture sites, on both Node versions (agent step traces and snapshot sizes can differ slightly) | 1.64.0, 1.65.0, 1.65.1, 1.66.0 |

The matrix scans each fixture with `--tasks default`, so its scores differ from the `dev-fixtures`
benchmark below, which uses the tasks declared in each `fixture.json`; compare like with like.
Every result file records the Playwright and Chromium versions (`meta.browser.playwright`,
`meta.browser.version`). Compare results only between runs with the same tool, methodology,
Playwright and Chromium versions.

## Reproduce it offline

Everything below runs against local fixture sites on `127.0.0.1`; no third-party site is scanned.
The fixtures live in the repository, not in the npm package, so start from a checkout:

```sh
git clone https://github.com/ericovirgy/agentic-web-check && cd agentic-web-check
pnpm install --frozen-lockfile                       # pnpm 10, Node >= 22.12
node --import tsx fixtures/server.ts ambiguous-ui 4313 &
AWC_BROWSER_PATH=/usr/bin/chromium pnpm dev scan http://127.0.0.1:4313/ --tasks default --out ./demo
kill %1
```

`ambiguous-ui` is a deliberately broken site (cookie wall without a named close button, repeated
"Submit" buttons, hover-only menus, an unguarded "Delete account" button). The command writes
`results.json`, `report.html`, `summary.md`, `badge.svg` and screenshots to `./demo`. The
regression benchmark over all eight fixtures is
`pnpm exec tsx benchmark/run.ts --dataset benchmark/datasets/dev-fixtures.json --runs 3`.

## CLI usage

```text
agentic-web-check scan   <url> [options]        deterministic scan, plus tasks when --tasks is given
agentic-web-check test   <url> [options]        tasks (default: built-in archetypes); checks still run
agentic-web-check ci     <url> [options]        scan with thresholds enforced, artifacts in --out (default ./awc-results)
agentic-web-check report <results.json>         re-render as terminal, --html, --md or --badge
agentic-web-check checks                        list every check with dimension, weight and title
awc                                             alias for agentic-web-check
```

Options shared by `scan`, `test` and `ci`:

| Option | Default | Meaning |
|---|---|---|
| `-p, --pages <n>` | 3 | same-origin pages to scan (start page + linked pages discovered from it) |
| `-t, --timeout <ms>` | 30000 | navigation timeout |
| `--tasks <spec>` | none | `default` for the built-in archetypes or a path to a tasks YAML file |
| `--agent <kind>` | baseline | `baseline` (no LLM) or `llm` |
| `--provider <name>` | openai | `openai` (any OpenAI-compatible endpoint) or `anthropic` |
| `--model <id>` | | LLM model id (or `AWC_LLM_MODEL`) |
| `--max-steps <n>` | 15 | default step budget per task for the `llm` agent; a task's `max_steps` overrides it |
| `--allow-forms` | off | let `safety: form-submit` tasks submit POST forms with synthetic data |
| `--allow-consequential` | off | let `safety: consequential` tasks perform consequential actions (sites you own only) |
| `--json`, `--html`, `--md`, `--badge <file>` | | write one artifact |
| `-o, --out <dir>` | | write `results.json`, `report.html`, `summary.md`, `badge.svg` and `screenshots/` |
| `--browser-path <path>` | | Chromium/Chrome executable (or `AWC_BROWSER_PATH`) |
| `--headed` | off | visible browser window |
| `--unsafe-no-sandbox` | off | run Chromium without its sandbox; only for targets you trust |
| `--insecure` | off | accept invalid TLS certificates (staging hosts, corporate proxies; or `AWC_INSECURE=1`) |
| `--allow-private-network` | off | let the start URL's host name resolve to a private address (that host and port only) |
| `--allow-private-origin <origin>` | none | also allow this private origin, repeatable; `localhost` and IP-literal start URLs need neither option. The GitHub Action does not expose these two options yet |
| `--only <ids>` | | comma-separated check ids to run (debugging) |
| `--max-duration <s>` | scales with pages and tasks | stop the scan after this wall-clock time |
| `--max-memory <MiB>` | 4096 | stop the scan above this memory use, browser included (not on Windows) |
| `--max-cpu <s>` | 900 | stop the scan above this CPU time, browser included (not on Windows) |
| `-q, --quiet`, `-v, --verbose`, `--no-color` | | output control |

Threshold options (`scan` and `ci`; `test` has `--fail-on-task-fail` only): `--fail-under <score>`,
`--fail-on-task-fail` (exit 1 on any FAIL or BLOCKED task), `--fail-on <ids>` (comma-separated check
ids; append `:warn` to a check id to fail on warnings too).

Exit codes: `0` thresholds met, `1` a threshold was not met, `2` runtime error (unreachable URL,
browser failure, invalid tasks file, or a scan worker that crashed or passed a limit).

## Behavioural testing

Two agent backends share one tool surface (snapshot, click, type, select, press, navigate, scroll,
back, finish). Every tool call is recorded.

- **baseline** (default, no API key). Deterministic: reads the accessibility snapshot, follows the
  control whose accessible name best matches the task's keywords and hints, types `data.query`
  into a search box when one exists, dismisses one overlay if it has a named dismiss button,
  stops when the success assertions hold. It is the weakest reasonable agent: when it passes, the
  site is unambiguously navigable; when it fails, the step log shows which perception gap stopped it.
- **llm** (`--agent llm`). Tool-calling loop over plain `fetch` against an OpenAI-compatible
  `chat/completions` endpoint or the Anthropic Messages API. Configure with `AWC_LLM_PROVIDER`
  (`openai` | `anthropic`), `AWC_LLM_MODEL`, `AWC_LLM_API_KEY` (falls back to `OPENAI_API_KEY` or
  `ANTHROPIC_API_KEY`) and `AWC_LLM_BASE_URL`. Local models work through any OpenAI-compatible
  server, for example Ollama: `AWC_LLM_BASE_URL=http://localhost:11434/v1 AWC_LLM_MODEL=<model>`.

A tasks file is a `tasks:` list. Three tasks:

```yaml
tasks:
  - name: contact-email
    goal: Find the email address for contacting the company.
    safety: read-only
    hints: [contact, support]
    success:
      - url: { regex: "contact|support" }
      - text: { includes: "@" }

  - name: search-product
    goal: Use the site search to find the trail bike and open its product page.
    data: { query: trail }
    success:
      - url: { includes: "/products/" }
      - title: { includes: "Trail" }

  - name: newsletter-signup
    goal: Subscribe the given email address to the newsletter.
    safety: form-submit            # needs --allow-forms to submit a POST form
    data: { email: awc-test@example.com }
    max_steps: 10
    success:
      - any_of:
          - text: { includes: "thanks for subscribing" }
          - element: { role: heading, name: "Subscribed" }
```

Assertions: `url` (`includes` | `equals` | `regex`), `text { includes }`, `title { includes }`,
`element { role, name?, state? }` (`state`: `checked` | `disabled`), `answer { must_include |
exact_match }` against the agent's returned answer, `navigated: true` (final URL differs from the
start URL), and `any_of [...]`. Text matching is case-insensitive with normalised whitespace and
accents. All assertions must hold unless wrapped in `any_of`. Full reference:
[docs/BEHAVIOURAL-TESTING.md](docs/BEHAVIOURAL-TESTING.md).

Safety classes: `read-only` (default; submitting a non-GET form or clicking a control with a
consequential name turns the task BLOCKED), `form-submit` (POST forms allowed with
`--allow-forms`, synthetic data only), `consequential` (purchase, delete, send, account changes;
allowed only with `--allow-consequential`). Nothing in the tool fills real personal data: it only
types what the task's `data` provides.

Evidence kept per task: ordered steps (tool, arguments, result, duration, URL, truncated snapshot
before the action, whether the page changed), screenshots at start and at the end or on failure
(when `--out` is set), final URL and title, assertion results, blocker kind, console errors, and
token usage for the `llm` agent.

## Scoring

Each check is `pass` (1), `warn` (0.5) or `fail` (0) with a weight of 10, 7, 3 or 1 by impact;
these are the weights Lighthouse derives from axe-core impact levels. A dimension score is the
weighted pass ratio of its checks; `na` and `info` checks are excluded. Overall is the weighted
mean of the dimensions.

| Dimension | Question | Weight (no tasks) | Weight (with tasks) |
|---|---|---|---|
| PERCEPTION | Does the accessibility tree describe the page truthfully and completely? | 20 | 14 |
| NAVIGATION | Can an agent find where things are? | 15 | 10.5 |
| INTERACTION | Can an agent operate the controls? | 20 | 14 |
| MACHINE INTERFACES | Are machine-readable entry points published? | 10 | 7 |
| RELIABILITY | Does the page reach a stable, accessible state for an automated browser? | 15 | 10.5 |
| SAFETY | Does the site give an agent what it needs to act safely? | 20 | 14 |
| TASK SUCCESS | Did real tasks complete, verified programmatically? | not scored | 30 |

No single number hides failures: the report always lists every failed and warned check with its
weight, the mode that produced the score (deterministic scan or behavioural verification), and the
methodology version. Every number can be recomputed from `results.json`. `page-load` is a gate: when
the start page does not load, every other check except `challenge-or-bot-wall` is `na` and the
overall is 0. The full check catalogue, detection rules and thresholds are in
[docs/SCORING.md](docs/SCORING.md).

## Output formats

Terminal (default), `--json` (stable, versioned `ScanResult` schema), `--html` (single
self-contained file, no external requests), `--md` (the summary used for GitHub job summaries and
PR comments), `--badge` (SVG), or `--out <dir>` for all of them plus screenshots. `report` re-renders
an existing `results.json` without rescanning.

## Experimental GitHub Action

```yaml
- uses: ericovirgy/agentic-web-check/action@v0
  with:
    url: https://preview.example.com
    tasks: default
    fail-under: 70
    fail-on-task-fail: true
```

Composite action: runs the CLI on the runner, writes a job summary, posts a sticky PR comment on
`pull_request` events (`pull_request_target` is not supported), uploads the report as an artifact.
It is labelled experimental because it has only run in this repository's own self-check job and
validation workflow on GitHub-hosted runners; no third party has used it yet. Inputs, outputs and
permissions: [action/README.md](action/README.md).

## Badge

`--badge badge.svg` writes a shields-style badge whose wording reflects exactly what was tested:

- `Agent Ready · scan` with `84/100 · v2` after a deterministic scan;
- `Agent Ready · verified (3 tasks)` with `84/100 · v2` after behavioural tasks were run.

`v2` is the methodology version. The badge never says "safe"; the SAFETY dimension is one input
among seven. Results are only comparable within the same methodology version.

## Security and privacy model

- No telemetry. The only network destinations are the target site and, with `--agent llm`, the
  LLM provider you configured. Chromium is launched with background networking disabled.
- Honest user agent: the default Chromium UA plus `AgenticWebCheck/<version>`. Plain HTTP probes
  (`/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/.well-known/agent-card.json`, `/.well-known/ucp`,
  `/ai-catalog.json`, the raw HTML of the page) use the same UA.
- No credential testing, no authentication bypass, no CAPTCHA solving. Credentials embedded in
  the URL you pass are stripped before the browser or the probes use it.
- Page discovery honours robots.txt `Disallow` rules for the tool's user agent and never follows
  consequential links (delete, pay, unsubscribe, ...). Tasks never submit non-GET forms or click
  consequential controls unless you opt in with `--allow-forms` / `--allow-consequential`, and
  then only with the synthetic data in the task file.
- Downloads are disabled in the browser context (`acceptDownloads: false`); a link that would
  start one is reported by `download-and-popup-links`, not saved to disk.
- The snapshot handed to the `llm` agent omits iframe subtrees, so cross-origin frames are not
  readable by the model; the deterministic checks still inspect them.
- Task reasons and page-derived strings have control characters stripped before they reach the
  terminal, the markdown summary and the PR comment.
- Secret-looking tokens found in page source are reported with their values redacted.
- The SAFETY score is not an application security assessment. It answers whether the site gives an
  agent what it needs to act safely (confirmation steps, labelled boundaries, no hidden
  instructions). See [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md) for the threat model of running
  the scanner and [SECURITY.md](SECURITY.md) for reporting vulnerabilities in the tool.

## Evidence

Self-run checks, not independent validation. Dated 2026-12-30, taken on 0.1.1 (never published).
The 0.2.0 figures are in [docs/RELEASE-CANDIDATE.md](docs/RELEASE-CANDIDATE.md).

- npm registry metadata for `agentic-web-check@0.1.0` reports `gitHead` 58be1e2, the commit the
  GitHub tag `v0.1.0` points to (a local clone can hold a stale `v0.1.0`; compare the SHA).
  Rebuilding that commit with `pnpm install --frozen-lockfile && pnpm build` gives a `dist/`
  byte-identical to the published 0.1.0 tarball. For 0.1.1, two builds from the same tree in
  separate copies gave an identical `dist/` (5 files).
- `pnpm lint`, `pnpm typecheck` and the full test suite pass (426 tests in 15 files) on Node 22.24.0
  and Node 26.15.1.
- `dev-fixtures`, 3 runs, baseline agent, tool 0.1.1, Playwright 1.63.0 from a source checkout,
  Node 26.15.1: 8 of 8 entries completed, 0 mismatches against what each `fixture.json` declares,
  0 flakiness. Under Node 22.24.0 the aggregate is the same apart from durations. Raw results,
  manifest, reproduction command and limitations:
  [benchmark/results/dev-fixtures-2026-12-30-tool0.1.1](benchmark/results/dev-fixtures-2026-12-30-tool0.1.1/README.md).
  This is a regression result: it shows the checks behave as the fixtures declare, not how accurate
  they are on real sites.
- In `src/` (checked on 0.2.0), outbound requests come from `src/net/` (`safeFetch` and the guard
  proxy, towards the scanned site and what its pages load) and `src/tasks/llm-provider.ts` (the LLM
  provider you configure with `--agent llm`); there is no analytics or telemetry client. This is a
  code search, not a runtime network capture.
- Not done: the `public-sample` benchmark, any comparison with other tools on real sites, any
  validation by independent site owners, Firefox or WebKit.

## Limitations

- One browser: headless Chromium via Playwright. No Firefox or WebKit.
- One start page plus up to `--pages - 1` linked same-origin pages, chosen from links the
  robots.txt rules for the tool's user agent allow. This is not a whole-site crawl.
- The checks are heuristics. Thresholds marked INFERENCE in [docs/SCORING.md](docs/SCORING.md)
  (snapshot size, server-rendered text ratio, overlay coverage, hover-menu detection) are
  defensible defaults, not validated constants.
- The baseline agent is a floor, not a vendor agent. Passing it says the site is easy; failing it
  says what a name-matching agent could not see. It says nothing about a specific product.
- LLM-driven results are non-deterministic. Run several times before drawing conclusions.
- `llms-txt` and `webmcp` checks reflect publication, not whether any agent uses them.
- WebMCP detection relies on an injected `registerTool` stub on `document.modelContext` /
  `navigator.modelContext` and on `form[toolname]`; pages that feature-detect differently are missed.
- Hidden-instruction detection is pattern-based and English-centric.
- Link URLs from Playwright's snapshot are resolved against the page URL and reported
  root-relative (`/rel/x`) when same-origin, because Playwright 1.66 changed their form (a link to
  the current page is `""` there, the raw `href` in 1.63 to 1.65). The baseline agent's keyword
  matching therefore sees root-relative paths. An empty `href` counts as a link to the current
  page and is not flagged; a bare `#` (also on pages whose URL has a fragment) and `javascript:`
  still are. Links are resolved against the page URL; links inside iframes or on pages with a
  `<base href>` were not tested.
- The scanner refuses private, loopback and link-local destinations except the ones described
  above, reads at most a fixed number of bytes from each fetched file, and reports `warn` instead
  of `pass` when it only saw part of a page. The CLI runs each scan in a worker process with time,
  memory and CPU limits (`--max-duration`, `--max-memory`, `--max-cpu`). Those are resource limits,
  not a security boundary; the boundary around page code is Chromium's own sandbox, which is on.
  This reduces risk; it does not make the tool safe against every hostile website. Memory and CPU
  limits do not apply on Windows, and a system outbound proxy is not used. Scan sites you do not
  trust in a VM or container with no secrets. See [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).
- No CAPTCHA solving: a challenge is reported, not bypassed.
- The `navigate` tool enforces same-origin, but a same-tab click or a server redirect can take the
  agent to another origin; the step log records where it went.
- The public benchmark dataset has not been executed and no aggregate real-site numbers are
  published; the release-validation runs (real-world scans and a real-model smoke task on
  GitHub-hosted runners, 2026-10-05) are recorded in
  [docs/RELEASE-CANDIDATE.md](docs/RELEASE-CANDIDATE.md) as validation, not as a benchmark.

## Browser sandbox

Chromium runs with its sandbox, and the scan does not start without it. If it reports that no
working sandbox is available: run as a non-root user; on Ubuntu 23.10 or later run
`action/scripts/allow-sandbox.sh` from this repository (or add an AppArmor profile with `userns` for
your browser); in a container, allow unprivileged user namespaces. Details and limits:
[docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md#browser-sandbox).

## Link results

Linked pages are judged by where the link ends up: 2xx passes, 401 is an authentication boundary
(no penalty), 403, 404, 410 and 429 warn, 5xx fails. A task never passes on a page that answered
with an error. Details: [docs/SCORING.md](docs/SCORING.md).

## Benchmark

`benchmark/run.ts` runs the scanner over a dataset and records raw results, an aggregate, a
summary and a manifest (dataset version, tool version, methodology version, browser, commit). The
`dev-fixtures` dataset (the eight local fixture sites) is the regression suite and runs offline.
`public-sample` is a candidate list of twelve third-party public sites; it has not been executed,
and no numbers are claimed for it. Running it scans those sites, so run it only where you have
permission or the site's terms allow automated access. Rules for running and publishing results:
[benchmark/README.md](benchmark/README.md).

## Roadmap

In rough order, none of it scheduled:
- execute and publish the public benchmark run;
- more task archetypes (pricing/product, docs lookup, add-to-cart to the last safe step);
- an optional Lighthouse adapter attaching the `agentic-browsing` audits to the report;
- Firefox and WebKit;
- an MCP server exposing the scanner;
- hosted report sharing, only if there is demand.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup, the admission rule for new checks, and
how fixtures and task archetypes are added. Bugs and false positives have issue templates.

## License

[MIT](LICENSE).
