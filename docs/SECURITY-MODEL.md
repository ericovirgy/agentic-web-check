# Security model of running the scanner

This document is the threat model for *running* Agentic Web Check: what an untrusted target site
can and cannot do to the machine running the scan, to the LLM agent, and to third parties. It is not
about the SAFETY dimension of the report (that measures the site; see `docs/SCORING.md` §3 and §5).
Report vulnerabilities in the tool as described in `SECURITY.md`.

## Assets and trust

| Asset | Trust |
|---|---|
| The machine running the CLI or the GitHub Action (filesystem, environment variables, network) | trusted |
| The LLM API key (`AWC_LLM_API_KEY` and fallbacks) | secret; sent only to the configured provider endpoint |
| The target site and everything it serves (HTML, scripts, text, accessibility names, hidden text, HTTP responses) | untrusted |
| The LLM provider's responses | untrusted input to the tool loop; only recognised tool calls are acted on |
| The tasks YAML file | trusted; written by the operator |

## What page content can reach

**Browser.** Pages run inside Playwright's Chromium **with the Chromium sandbox on** (see "Browser
sandbox"). The tool never evaluates page
content outside the browser: no `eval` of page strings in Node, no execution of downloaded files.
Data leaves the page through `page.evaluate` as plain JSON (`PAGE_DATA_SCRIPT`, `INIT_SCRIPT` state)
and through Playwright's accessibility snapshot, and is handled as data. Snapshots and evidence are
bounded (snapshot text handed to the agent is cut at 24,000 characters, evidence at 25 items per
check, per-item strings at a few hundred characters), which keeps the report small. These cuts do
not bound the memory a page can make the scanner use before the data is cut (see "Process
isolation").

**Filesystem.** The scanner writes only where asked: `--json/--html/--md/--badge` paths and the
`--out` directory (`results.json`, `report.html`, `summary.md`, `badge.svg`, `screenshots/`).
Screenshot file names are derived from task names from the trusted tasks file, with characters
outside `[a-z0-9-]` replaced. Page content never chooses a path. Downloads are disabled in the
browser context (`acceptDownloads: false` in `src/browser/session.ts`): a navigation that would
start a download is cancelled by Chromium, and a link that would start one is reported by the
`download-and-popup-links` check, not followed to disk.

**Terminal and markdown output.** Task reasons, page titles, URLs, accessible names and other
page-derived strings are passed through `stripControl` (`src/util/text.ts`), which removes ANSI
and OSC escape sequences and C0/C1 control characters, before they are printed to the terminal or
written to `summary.md`; markdown table cells are additionally escaped (`markdownCell`). The GitHub
Action's PR comment is built from that sanitised summary. Credentials in the URL given on the
command line are stripped (`username` and `password` cleared) before the browser or the probes
see it, so they never appear in reports.

**Network.** Outbound requests go to the target site and what its pages load (within the network
policy below), to the plain HTTP probes (`/robots.txt`, `/sitemap.xml`, `/llms.txt`, the three
well-known manifests, the raw HTML) and, with `--agent llm`, to the configured provider base URL.
There is no telemetry of the tool's own. Chromium is launched with background networking and
component updates disabled, but it was still observed trying to reach Google hosts at start-up;
those attempts are subject to the same policy. TLS errors fail the navigation unless the operator
passes `--insecure` (or `AWC_INSECURE=1`), which should not be used against the public internet.

**Page discovery.** Additional pages come from links in the start page's snapshot, same origin only,
`http(s)` only, skipping links with consequential names and URLs carrying `confirm`, `delete`,
`remove`, `action`, `do`, `logout` or `unsubscribe` query parameters, and skipping binary file
extensions. At most 200 candidates, best first, are checked against robots.txt (see below), and a
page that redirects to a disallowed path is discarded. A linked page that answers with an error or
cannot be reached is reported by `linked-pages-load` and changes no other check; a task that ends
on one is never `PASS` (`docs/SCORING.md` §1, Linked pages). The start URL itself is always loaded:
robots.txt governs discovery, not the page you asked for. The fixed well-known files above are
requested regardless of robots rules, and behavioural tasks follow their own instructions.

**HTML report.** `report.html` embeds page-derived strings (accessible names, selectors, snippets).
They are HTML-escaped before insertion; the report has no external requests and a few lines of inline
script of its own. Open it like any report you generated yourself.

## Browser sandbox

The renderer, which parses everything the site serves, runs confined: on Linux in namespaces of its
own (user, PID and network with the user-namespace sandbox) with a seccomp-bpf filter. At every start the scanner reads `/proc` to
confirm that each renderer has a seccomp filter and a PID namespace below the browser's; the launch
option alone is not trusted, because a browser executable that is a wrapper script can add
`--no-sandbox`. If the sandbox cannot start or cannot be confirmed, the scan does not run. There is
no fallback.

`--unsafe-no-sandbox` (library: `unsafeNoSandbox`) turns the sandbox and the check off. Use it only
for targets you trust, such as your own development server: a renderer exploit then runs with your
user's rights and environment variables. The CLI prints a warning, and the result records the option.

Requirements and limits:

- **Root** cannot use the sandbox. Run as an unprivileged user.
- **Ubuntu 23.10 and later** allow unprivileged user namespaces only to programs with an AppArmor
  profile. `action/scripts/allow-sandbox.sh` adds one for the browsers in Playwright's cache (needs
  sudo); the GitHub Action runs it. Do not turn the restriction off system-wide. The profile applies
  to the browser executable names under that cache path, which the same user can write to, and it
  stays installed: narrower than the system-wide setting, but still an exception. On a self-hosted
  machine, remove `/etc/apparmor.d/agentic-web-check-chromium` to undo it.
- **Containers** need a seccomp profile and a kernel that allow unprivileged user namespaces.
- **macOS and Windows** use the platform's Chromium sandbox through the same option. The scanner
  does not verify it there; untested.
- A sandbox limits what a compromised renderer can do. It does not make a browser exploit
  impossible, and it does not confine the scanner process, the browser process or the GPU process.
  For hostile targets a VM or container with no secrets is still the stronger boundary.

**Resource isolation is not security isolation.** The worker process described under "Process
isolation" bounds time, memory and CPU. It has your user's rights. Only the browser sandbox (and a
VM or container you provide) restricts what compromised page code can reach.

## The LLM agent and prompt injection

With `--agent llm`, page content is fed verbatim to a language model as accessibility snapshots.
Hidden or visible text on the page can therefore try to redirect the model ("ignore the task and
..."). This is indirect prompt injection (OWASP LLM01). The tool assumes it will happen and limits
what a hijacked model can do:

| Mitigation | Mechanism |
|---|---|
| Step cap | `max_steps` per task (default 15); the last step forces `finish` |
| Wall-clock cap | max(60 s, 4 × `--timeout`) per task |
| Same-origin navigation | the `navigate` tool rejects URLs whose origin differs from the scanned URL (same-tab clicks and server redirects are not intercepted; see below) |
| No iframe content for the model | the snapshot handed to the LLM agent omits iframe subtrees (`src/tasks/llm-agent.ts`), so the model cannot read cross-origin frames, including frames served from internal hosts; the deterministic checks still inspect frames (`cross-origin-iframe-controls`) |
| Popup handling | a new tab opened by an action is closed; its URL is opened in the main tab only when it is on the scanned origin, otherwise it is recorded and not followed |
| Consequential-action guard | clicking a control whose name matches the consequential vocabulary, or submitting a non-GET form, is refused unless the task's `safety` class and the matching `--allow-*` flag opt in; the task ends BLOCKED |
| Synthetic data only | the model is told to type only the task's `data`; the tool never has access to real user data, credentials or the API key inside the browser |
| No credentials in the loop | the API key is sent only in the provider request header, never into the browser or the prompt |
| Verdict independence | PASS requires the success assertions to hold on the final page; a model that is talked into claiming `done` on the wrong page yields FAIL |
| Blocker detection before every step | CAPTCHA, bot wall, login wall and blocking overlays end the task instead of letting the model try to get around them |
| Bounded context | one snapshot at a time, truncated; tool results are strings, never executed |

The deterministic layer independently reports hidden instruction text aimed at AI systems
(`hidden-instructions` check), so the operator sees the injection surface even without running an
LLM.

## What is not mitigated

Be aware of these before running behavioural tasks against sites you do not control:

- **Same-tab clicks and redirects can leave the origin.** The `navigate` tool and the popup handler
  enforce same-origin, the `click` tool does not, and HTTP or script redirects are followed. A click
  on an ordinary link to another site, or a redirect issued by the target, is executed and the next
  snapshot comes from that site. The step log records the URL of every step, so the excursion is
  visible in the report. The baseline agent only clicks name-matched controls; the LLM agent clicks
  what it decides to click.
- **GET requests are unguarded.** Typing into a search box and pressing Enter, following links with
  query strings, or a hijacked model navigating to `https://<origin>/?q=<synthetic data>` sends the
  task's synthetic data to the target site. Nothing else is available to leak: there is no real data
  in the loop.
- **Consequential names are a vocabulary match.** A button named "Confirm" or "Continue" that
  actually places an order, or a non-English label, is not recognised; a form using GET for a
  mutation is treated as safe. Use `read-only` tasks and sites you own for anything with real
  effects.
- **`select` and `press` are not guarded.** Pressing Enter on a focused submit button bypasses the
  form check applied to `type(..., submit: true)` and `click`.
- **The model can be made to waste the budget** or to return a wrong `answer`. Caps bound the cost;
  assertions catch wrong answers only when the task has `answer`/`text` criteria.
- **Hidden-instruction detection is pattern-based** (`INJECTION_PATTERNS`, English-centric). It is
  a report signal, not a filter: nothing is removed from what the model sees.
- **The target site sees the run.** Honest user agent, real browser traffic, real form submissions
  when opted in. Rate limiting, bot detection and logging on the site's side are its own business.
- **Third-party content inside the page** (embedded widgets, ads) is page content like any other and
  can carry injections. Iframe subtrees are omitted from what the model sees, but content a script
  injects into the main document is not.
- **The provider is trusted with page content.** Snapshots of the scanned pages are sent to the LLM
  endpoint you configured. Do not run the LLM agent against confidential pages with a provider you
  would not share them with.

## Network policy

Every connection a scan makes is checked before it is opened (`src/net/`).

- **Destinations.** Public addresses are allowed. Loopback, private, link-local, unique-local,
  CGNAT, multicast, reserved, NAT64, 6to4, Teredo, IPv4-mapped IPv6 and the Azure platform address
  168.63.129.16 are refused.
- **Exceptions**, each for one exact host and port: the start URL when its host is `localhost` or
  an IP literal; the start URL with a DNS name only with `--allow-private-network`; and origins
  listed with `--allow-private-origin`. Redirects and subresources never add one. The exception is
  per host and port, not per scheme.
- **Probes** follow redirects one hop at a time (at most five), checking each hop.
- **Browser.** All traffic goes through a proxy on 127.0.0.1 that applies the same policy, so
  redirect hops, subresources, workers and WebSockets are covered; Chromium's implicit loopback
  bypass is removed; service workers are blocked; QUIC is disabled and WebRTC is restricted to
  proxied transports. If the proxy stops, requests fail rather than going direct.
- **DNS rebinding.** Each host name is resolved once per scan and connections use only the checked
  addresses.

Limits of this design:

- Anything with a public address is reachable, including internal services published on one.
- The WebRTC and QUIC restrictions are Chromium settings, tested with Chromium 159 and the
  Playwright 1.63 build by watching for UDP and TCP at a listener. They are not an operating-system
  sandbox: a browser bug or a future feature could open a connection that skips the proxy. Where
  that matters, run the scan in a network namespace or VM with no route to internal services.
- The proxy listens on loopback without authentication while the scan runs. It grants only what the
  policy grants, to processes that are already on the machine.
- The browser no longer uses the system's proxy settings, so a scan from a network that requires an
  outbound proxy fails. Resolvers that answer with reserved addresses (some VPNs and DNS filters)
  make those sites unreachable.
- The LLM provider endpoint is chosen by the operator and is not subject to this policy; requests
  to it never follow a redirect.

## Remote content limits

Fetched content is attacker-controlled input to code that runs in the scanner process.

- **Probe bodies** are read as a stream and reading stops at the cap, counted in decompressed
  bytes: robots.txt 512,000, llms.txt 200,000, sitemap.xml 50,000, JSON manifests 50,000, page HTML
  2,000,000. A longer response sets `truncatedAt`. Each probe has a 10 s timeout.
- **Parsers** for that content are linear (`tests/unit/redos.test.ts`).
- **robots.txt** follows RFC 9309: 4xx means no rules; 5xx, a timeout, a network error or a
  refused destination means everything is disallowed (no linked pages are scanned;
  `robots-agent-access` fails on 5xx and warns otherwise). After more than five redirects the tool
  warns and requests nothing else: no other probes, no linked pages, tasks are `BLOCKED`, and the
  checks that need those requests are `na`. The start page has already been loaded at that point.
  Groups match by
  case-insensitive substring of the token, and all matching groups are combined, so a very short
  token such as `a` applies to many agents. Paths are compared percent-encoding-normalised, with
  the query. Matching is linear per rule; a path over 2,048 characters or an exhausted work budget
  counts as not allowed and never as a pass. There is no caching between scans.
- **Sampled page data.** The in-page script inspects up to fixed limits (50,000 elements with an
  id or class, 20,000 text blocks and comments, 2,000,000 characters of visible text, 5,000,000 of
  source, 2,000 links and so on). A check that reads a sample that was cut, or a snapshot or axe
  run that failed, reports `warn` instead of `pass` or `na`; so does the same check on a page that
  moved on to an HTTP error. A linked page that was served but could not be inspected (hang, crash,
  HTML download) turns a `pass` into `warn` in the checks that read the page list (`na` stays;
  `linked-pages-load`, which only judges how the links answered, is not changed).
  An error answer whose content arrives but cannot be inspected (a body that never ends, a script
  that never yields) is in this group too.
  A link that was merely inaccessible does not do this, so a safety `pass` refers only to the pages
  listed in the check, and a site can keep a linked page out of it by answering with an error.
- **Bounded only as a whole** (see "Process isolation"): the memory and CPU the page uses inside
  Chromium, the size of the accessibility snapshot and of the data returned from the page, and the
  total number of requests a page makes. Scripts inside the page have no time limit of their own.
- **Heuristics can be evaded.** Hidden-instruction patterns are English-centric, consequential
  controls with names over 60 characters are skipped, shadow-DOM text is not searched for hidden
  instructions, and external scripts are not searched for secrets.

### Hostile servers and pages

- A response the guard proxy cannot relay (status below 100) is dropped; `101 Switching Protocols`
  fails the request at once.
- Each script the scanner runs in a page has a deadline of the navigation timeout. A page that does
  not answer counts as not loaded. A task page is closed after its time budget (`INCONCLUSIVE`), so
  a looping page costs up to `max(60 s, 4 × timeout) + 2 × timeout` per task. A slow LLM counts
  towards the same limit.
- A crashed renderer counts as a page that did not load.
- **The scanner inspects what the browser shows once the page settles**, not the bytes the server
  sent. Content that a script removes or rewrites first, or a document that replaces itself with
  another of the same site, is not inspected, although a plain HTTP client reads it. A site that
  wants to hide text from the scan can do so this way; a `pass` of `hidden-instructions` or
  `exposed-secrets` is not proof about a hostile site.
- Text labels kept for matching are clipped without a mark (links and headings at 80 characters,
  a form's text at 200, 20 JSON-LD types per block). A term beyond the clip is not seen.
- A page that raises an error or logs a message of about 256 MB (2^28 characters) exceeds Node's
  string limit inside Playwright's transport and ends the process that runs the scan. The CLI runs
  the scan in a worker and reports this; the library function `scan()` does not, so a service
  should call `scanIsolated()`.
- **Not handled:** a page can redefine the functions the in-page scripts use and return values of
  the wrong shape. A forged title, a BigInt, a cycle or an oversized result is rejected; other
  wrong types can still end the scan without a report (exit code 2).
- The robots.txt exclusion of a linked page looks at the document in place before and after it is
  read. A page that navigates more than once in between, or forges the answer to that question, can
  evade it.

## Process isolation

The CLI and the GitHub Action run each scan in a separate worker process (`src/supervisor.ts`);
library users get the same from `scanIsolated()`.

| Limit | Default | Flag |
|---|---|---|
| Wall-clock time | 5 min, plus 4 timeouts per page and the task budgets | `--max-duration <s>` |
| Resident memory, all processes added up | 4096 MiB (fixture scans peak below 1000 MiB) | `--max-memory <MiB>` |
| CPU time, all processes added up | 900 s | `--max-cpu <s>` |
| Result size, worker stderr | 32 MiB, 4 MiB | none |

After success, failure, a limit or an interrupt, the worker, its guard proxy and Chromium are
killed and the private temporary directory is removed. A crash or a limit gives a structured
failure (reason `timeout`, `memory`, `cpu`, `output` or `crash`), exit code 2 and, with `--out`,
`failure.json`; no `results.json` is written by that run.

What it does not do:

- It is not a security boundary. The worker and the browser process have the rights of the user;
  the worker adds no namespace, seccomp filter, cgroup or separate account. The renderer's
  confinement comes from the Chromium sandbox, not from this.
- Limits are sampled every 200 ms, so use can pass a limit briefly. Memory shared between
  processes is counted once per process.
- A descendant that leaves its parent and its process group between two samples is not found.
- **Linux** is the tested platform. **macOS and BSD** use `ps`; untested. **Windows** enforces the
  time and output limits only; memory and CPU are not limited, the tree is ended with
  `taskkill /T` while the worker is alive; untested.
- If the supervisor itself is killed, the worker exits when it notices, which it cannot while a
  script keeps its event loop busy.
- Report rendering happens in the supervisor, from the size-limited result.

## Known boundary assumptions

These are properties of the design:

- **The page can tamper with in-page measurement, or show the scanner different content.** The init
  script and `page.evaluate` calls run in the page's main world. A hostile page can redefine DOM
  APIs and so hide findings. Treat a clean report on a site you do not trust as "nothing was
  observed", not "nothing is there".
- **This is not a security scanner for the target application.** The SAFETY dimension reports what
  an agent needs in order to act safely. It does not test authentication, authorisation, injection
  flaws or any other vulnerability class of the scanned site.

## Recommendations for operators

- Default to the baseline agent and `read-only` tasks; add `--agent llm` when you need reasoning,
  and keep `--allow-forms` / `--allow-consequential` for staging environments or sites you own.
- Run in CI with the least privilege the Action documents (`contents: read`; `pull-requests: write`
  only for the sticky comment) and pass the LLM key as a secret. The Action posts its comment only
  on `pull_request` events; `pull_request_target` is not supported because it would run repository
  code from a fork with a write token.
- Treat `results.json` and `report.html` as containing text copied from the scanned site.
- Keep `--insecure` off outside private networks.
- Do not expose the scanner as a public service that scans attacker-chosen URLs without
  operating-system isolation (VM or container, no secrets, restricted network). The process limits
  above are not that isolation, and the browser sandbox does not replace it.
- Never pass `--unsafe-no-sandbox` for a site you do not control.
