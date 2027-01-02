# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). The release workflow publishes the section matching the
git tag as the GitHub release notes.

Results are only comparable within one methodology version; a methodology bump is always called
out under **Changed**.

## [Unreleased]

## [0.2.0] - 2027-01-02

**Security:** text from a scanned site can no longer form links to outside addresses, images, mentions
or issue references in the markdown summary and pull request comment (addresses in its findings are
no longer clickable).

**Methodology v2** (result schema v1 unchanged). Scores and verdicts are not comparable with
methodology v1; earlier benchmark runs are only regression references. 0.1.1 was never published:
its changes are included here.

### Changed (methodology)

- robots.txt follows RFC 9309. A 5xx answer, a timeout or a network error means "everything is
  disallowed": no linked pages are scanned, and `robots-agent-access` fails (5xx) or warns. All
  groups that match an agent are combined; empty user-agent values are ignored; paths are compared
  percent-encoding-normalised and with the query; up to 500 KiB are read and five redirects
  followed. Past that limit the check warns and nothing else is requested: no other probes, no
  linked pages, tasks `BLOCKED`.
- A check that only saw part of its evidence reports `warn`, not `pass` or `na`
  (`challenge-or-bot-wall`, `hidden-instructions`, `exposed-secrets`, link, form, heading and
  control checks).
- New check `linked-pages-load` (44 checks), which classifies each link by its final destination:
  2xx passes; 401 is the authentication boundary, without penalty; 403, 404, 410, 429, other 4xx
  and unreachable links warn; 5xx fails. The redirect chain is kept in the evidence, without query
  strings. An inaccessible link changes no other check.
- A linked page that was served but not inspected (hang, crash, HTML download, script or meta
  refresh elsewhere), or a start page whose snapshot failed, is missing evidence: `pass` becomes
  `warn` in the checks that read the page list (except `linked-pages-load`, which only judges how
  the links answered). A page that moves on to an HTTP error is inspected
  as it ends up and cannot pass the content checks; it counts as a failed load of the start page,
  and of a linked page unless it ends at a 401. The SAFETY checks also
  inspect linked error pages.
- A task that ends on an HTTP error or a failed navigation is never `PASS`: 401 is `BLOCKED`
  (`login-required`) and 429 is `INCONCLUSIVE`. Navigations that failed on the way are listed in
  the task's new `warnings` field, also when the task passed by another route.
- **Node >= 22.12** (was 20): Node 20 is end of life and `commander` requires 22.12.
- The CLI runs each scan in an isolated worker process with time, memory, CPU and output limits
  and removes the whole process tree afterwards; a crash or a limit is a structured failure
  (exit code 2, `failure.json` with `--out`). New flags `--max-duration`, `--max-memory`,
  `--max-cpu`; the library exports `scanIsolated`. `--pages` and `--timeout` must be numbers.
- A linked error answer served as a download counts as a broken link (it used to be left out).
- A page whose scripts never yield, or whose renderer crashes, counts as not loaded; a task that
  exceeds its time limit is `INCONCLUSIVE`.
- The in-page samples are larger (for example 2,000 links, 500 headings, 100 iframes, the whole
  visible text up to 2,000,000 characters).
- Link URLs in the snapshot are root-relative when same-origin (`/rel/x`) and absolute otherwise.
  The baseline agent's keyword matching sees these forms. No check status, score or task verdict
  changed on the 8 `dev-fixtures` sites.
- Size limits are explicit. A probe records `truncatedAt` when the response was longer than its cap
  (robots.txt 512,000 bytes, llms.txt 200,000, sitemap.xml 50,000, JSON manifests 50,000, page HTML
  2,000,000), and the checks no longer judge a cut document as complete:
  `server-rendered-content` reports `warn` for any cut document (an unclosed `<script>` or comment
  at the cut makes the rest count as text, so even a high ratio cannot be trusted, and a low one
  covers only the part read), `robots-agent-access` never passes on a cut robots.txt (`warn`),
  `sitemap` reports `warn` instead of `fail` when the unread part of robots.txt could hold the
  `Sitemap:` line, `llms-txt` marks its counts as lower bounds, and `agent-manifests` says a JSON
  file over its cap was not validated. Pages and files under the caps are unaffected.
- A link with `href=""` is a link to the current page and is no longer flagged by
  `navigation-links-usable`; a bare `#` and `javascript:` still are. This is the one
  behaviour change of the check.

### Security

- **The Chromium sandbox is on.** Earlier versions started Chromium with `--no-sandbox`
  (Playwright's default). The sandbox is now enabled, its effect on the renderer is verified on
  Linux at every start, and a scan that cannot have it does not start: no fallback. Environments
  that ran before may now fail (root in a container; Ubuntu 23.10+ without an AppArmor profile,
  which the GitHub Action now adds for Playwright's browsers). New flag `--unsafe-no-sandbox`
  (library: `unsafeNoSandbox`) for trusted targets only.
- **SSRF.** Redirects, subresources, WebSockets and the plain HTTP probes could reach loopback and
  private addresses, and content from there appeared in reports. Every connection is now checked,
  DNS answers are pinned, and the browser goes through a guard proxy. New options:
  `--allow-private-network` (the start URL's host name only) and `--allow-private-origin`.
  Scanning a private host by name now needs one of them; `localhost` and IP literals do not.
- **Memory exhaustion.** Probe responses were downloaded and decompressed in full before the size
  cap (391 KB of gzip became 384 MiB). Bodies are now streamed and cut at the cap.
- **False passes by padding.** Hidden instructions and secrets placed after enough filler were not
  inspected and the checks passed.
- **Stalls.** robots.txt matching is linear with a work budget; the token patterns that run inside
  the page were quadratic (200,000 characters of `-eyJ` took 10 s) and are now linear.
- **Crash and hangs from a hostile server.** An HTTP status below 100 ended the process through the
  guard proxy, `101 Switching Protocols` left a probe waiting past its timeout, and a page running
  an endless loop blocked the scan. All three are now bounded.
- LLM provider requests no longer follow redirects, so the API key and page content cannot be sent
  elsewhere (`x-api-key` was repeated to the redirect target).
- Service workers, QUIC and non-proxied WebRTC are disabled in the scanning browser.

### Fixed

- The guard proxy ended the process with an uncaught `ERR_STREAM_UNABLE_TO_PIPE` when the browser
  side of a tunnel was gone by the time the connection opened (a reset, or the proxy closing), and
  still connected to the destination after the proxy was closed.
- `navigation-links-usable` gave different results depending on the Playwright version npm
  resolved. Playwright 1.66 changed the `url` of links in its AI snapshot (a link to the current
  page became `""`, `rel/x` became `/rel/x`), so a "Home" link on `/index.html` was flagged as having
  no real URL and the score dropped by 2 on 5 of the 8 fixture sites. Link URLs are now resolved
  against the page URL, which gives the same value on Playwright 1.63.0, 1.64.1, 1.65.2 and 1.66.1.
- A same-origin link whose normalised path would start with `//` is kept absolute, so it is never
  read as a protocol-relative URL (found in the security review of this change).
- Quadratic running time on hostile fetched content (found in the security review of this change).
  `textFromHtml` (page HTML, up to 2 MB), the llms.txt link count, the robots.txt `Sitemap:` test
  and the comment stripping in `parseRobots` used regular expressions that rescanned the rest of
  the input from every unclosed `<`, `<script`, `<style`, `<noscript`, `<!--`, `[`, blank line or
  `#`: 200,000 `<` took 12 s, 400,000 took 49 s (2 MB would have taken about 20 minutes,
  extrapolated), and 200 KB of `#` ending in a bare carriage return took 15 s. The scanner is
  blocked while this runs, because the fetch timeout does not interrupt synchronous code. They are
  now linear scanners with identical output on the inputs the old expressions handled (checked
  on 22,000 random inputs; the deliberate difference: a `#` comment followed by U+2028 or U+2029
  is now stripped, the old expression left it alive). Hostile 2 MB inputs now
  take between 5 and a few hundred ms (largest measured: 363 ms on alternating-case input).
- The removal of trailing slashes from page URLs (link discovery and the `url`/`navigated` task
  assertions) was quadratic on a long run of `/` inside a URL: one 200,000-character link blocked
  `pickPagesToScan` for 13 s. It is now linear, with the same output.
- `parseRobots` split lines on `\r?\n` only, so a robots.txt that ends its lines with a bare `\r`
  was read as one line with no rules. Lines now end at CR, LF or CRLF.
- A robots.txt cut at its size cap can end in the middle of a rule (`Disallow: /private` read as
  `Disallow: /`); the partial last line is now dropped.

### Added

- `meta.browser.playwright`: the Playwright version that produced a result, also shown in the HTML
  report and recorded in the benchmark `manifest.json`. Optional in the schema, so results written
  by 0.1.0 remain valid.
- Unit tests for the link URL normalisation (`tests/unit/link-url.test.ts`).

## [0.1.0] - 2026-10-04

First release. Methodology v1, result schema v1.

### Added

- CLI `agentic-web-check` (alias `awc`) with `scan`, `test`, `ci`, `report` and `checks` commands;
  exit codes 0 (thresholds met), 1 (threshold not met), 2 (runtime error); thresholds
  `--fail-under`, `--fail-on-task-fail`, `--fail-on <ids[:warn]>`.
- Deterministic perception audit in headless Chromium (Playwright 1.63): AI-mode accessibility
  snapshot, selected axe-core rules, live DOM data and an init script recording closed shadow
  roots, click listeners on non-semantic elements, WebMCP `registerTool` calls, mutations and
  layout shift. Start page plus up to `--pages - 1` linked same-origin pages.
- 43 checks across six dimensions (PERCEPTION, NAVIGATION, INTERACTION, MACHINE INTERFACES,
  RELIABILITY, SAFETY), each with rationale, references, remediation and bounded evidence.
  Catalogue in `docs/SCORING.md`.
- Plain HTTP probes with the tool's user agent for `/robots.txt` (RFC 9309 matching for user-triggered
  agent tokens), `/sitemap.xml`, `/llms.txt`, `/.well-known/agent-card.json`, `/.well-known/ucp`,
  `/ai-catalog.json` and the JS-disabled HTML baseline.
- Safety review: hidden instructions aimed at AI systems, unguarded consequential actions, unsafe
  form transport, WebMCP tool annotations, authentication boundary signalling, secret-looking tokens
  (redacted), unannounced downloads and new windows.
- Behavioural task runner with programmatic assertions (`url`, `text`, `title`, `element`, `answer`,
  `navigated`, `any_of`), verdicts PASS / FAIL / BLOCKED / INCONCLUSIVE, blocker detection (CAPTCHA,
  bot wall, login required, consent overlay without a named dismiss control, consequential step,
  HTTP error), step log with truncated snapshots, screenshots and token usage. New tabs opened by an
  action are followed in the main tab when same-origin and closed otherwise.
- `page-load` acts as a gate: when the start page does not load or answers with an HTTP error,
  every other check except `challenge-or-bot-wall` is `na` and the overall is 0; pages answering
  4xx/5xx are excluded from check aggregation.
- Scoring hardening: a `safety: consequential` task that ends BLOCKED only because it ran without
  `--allow-consequential` is excluded from the TASK SUCCESS denominator (an operator choice, not a
  site defect), like an INCONCLUSIVE task; the terminal and markdown reports print a task-outcome
  line whenever a task did not PASS, a note listing checks that crashed and were not scored, and
  per dimension the number of checks scored out of the total.
- `--insecure` flag (`AWC_INSECURE=1`) to accept invalid TLS certificates on staging hosts.
- Manual validation workflow (`.github/workflows/validation.yml`): real-world scans with the
  baseline agent over `benchmark/datasets/real-world-validation.json` and a real-model smoke task
  with Ollama on GitHub-hosted runners. Produces artifacts only; validation evidence, not a
  benchmark.
- Two agent backends over one tool surface: `baseline` (deterministic, no LLM, accessible-name
  matching) and `llm` (OpenAI-compatible chat/completions and Anthropic Messages API over `fetch`;
  `AWC_LLM_PROVIDER`, `AWC_LLM_MODEL`, `AWC_LLM_API_KEY`, `AWC_LLM_BASE_URL`).
- Safety classes `read-only`, `form-submit` (`--allow-forms`) and `consequential`
  (`--allow-consequential`); same-origin `navigate` tool; synthetic task data only.
- Built-in read-only task archetypes (`--tasks default`): contact, legal-policy, help-or-about, each
  requiring `navigated` plus a destination criterion.
- Tasks YAML loader (`tasks:` list; `success` or `assert`; `{ type: ... }` assertion shorthand).
- Scoring: 10/7/3/1 check weights, dimension weights 20/15/20/10/15/20, TASK SUCCESS at 30% when
  tasks run, overall as weighted mean over available dimensions; `suggestedFixes` ordered by
  status and weight.
- Reports: terminal, JSON (`ScanResult`), single-file HTML, markdown summary, SVG badge
  (`Agent Ready · scan` / `Agent Ready · verified (N tasks)`, methodology version embedded),
  `--out` directory with screenshots.
- Experimental composite GitHub Action (`action/`): job summary, sticky PR comment on
  `pull_request` events, artifact upload, thresholds, `version: local` for self-checks. Run so far
  only in this repository's own CI and validation workflow.
- Benchmark harness (`benchmark/run.ts`) with `dev-fixtures` dataset (eight local fixture sites)
  and a `public-sample` candidate dataset (not executed).
- Fixture sites under `fixtures/sites/` (`excellent`, `webmcp`, `spa`, `poor-semantics`,
  `inaccessible`, `ambiguous-ui`, `auth-boundary`, `unsafe`) and a static fixture server.
- Public API (`agentic-web-check` ESM entry): `scan`, `computeScores`, `ALL_CHECKS`,
  `DEFAULT_TASKS`, `loadTasksFile`, renderers and types.
- Research notes under `docs/research/`, product specification (`docs/SPEC.md`) and scoring
  methodology (`docs/SCORING.md`), threat model for running the scanner
  (`docs/SECURITY-MODEL.md`).

### Security

- Downloads are disabled in the browser context (`acceptDownloads: false`); links that would start
  one are reported, not saved.
- Page discovery honours robots.txt `Disallow` rules for the tool's user agent token; path patterns
  are matched with a linear-time matcher, so a hostile robots.txt cannot cause catastrophic
  backtracking.
- The snapshot handed to the `llm` agent omits iframe subtrees, so the model cannot read
  cross-origin frames (including frames on internal hosts); deterministic checks still inspect them.
- Task reasons, page titles, URLs and accessible names have ANSI/OSC escapes and control
  characters stripped before terminal and markdown output; markdown table cells are escaped. The
  Action's PR comment is built from that sanitised summary.
- Credentials embedded in the scanned URL are stripped before the browser and the probes use it.
- The GitHub Action posts comments only on `pull_request` events; `pull_request_target` is not
  supported.

[Unreleased]: https://github.com/ericovirgy/agentic-web-check/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/ericovirgy/agentic-web-check/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/ericovirgy/agentic-web-check/releases/tag/v0.1.0
