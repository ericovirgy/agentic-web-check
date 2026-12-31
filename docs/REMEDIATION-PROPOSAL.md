# Remediation proposal: residual risks after 0.1.1

Status: **proposal, not implemented**. The risks are described in
[SECURITY-MODEL.md](SECURITY-MODEL.md), "Remote content limits". Until they are fixed, do not treat
the scanner as safe to run against hostile websites; run it only on sites you own or trust, or
inside an isolated environment with no route to internal services and with memory and wall-clock
limits.

Order is by priority.

## 1. SSRF through redirects and probe destinations

- Today: `probe()` uses `fetch(..., { redirect: 'follow' })` with no destination policy, and the
  browser follows redirects too.
- Proposal: follow redirects manually (bounded hop count), and for every hop resolve the host and
  reject loopback, private, link-local, unique-local and metadata addresses (IPv4, IPv6 and
  IPv4-mapped forms), unless the start URL is itself in that range or the user passes an explicit
  opt-in (fixtures and local development need it). Pin the checked address for the connection to
  avoid DNS rebinding. Apply an equivalent policy to browser requests (`context.route`), and record
  that `route` does not by itself stop rebinding, so network isolation stays the real boundary.
- Tests: local server redirecting to each blocked range, hop limit, opt-in path.

## 2. Unbounded download (`arrayBuffer()`)

- Today: the whole response, after decompression, is held in memory before the cap is applied.
- Proposal: read `res.body` as a stream, stop at `maxBytes + 1`, cancel the reader and set
  `truncatedAt`. The 10 s timeout stays.
- Tests: endless chunked response and a compression bomb finish with bounded bytes read.

## 3. robots.txt unavailable (5xx, timeout, network error)

- Today: any unsuccessful fetch is treated as "no rules": `robots-agent-access` reports `pass` and
  extra pages are scanned.
- Proposal, following RFC 9309 section 2.3.1 (to be re-read against the RFC text before coding):
  - 4xx: no rules, as today.
  - 5xx, timeout, network error: "complete disallow". No extra pages are picked and
    `robots-agent-access` reports `warn` with "robots.txt unreachable", never `pass`.
- This changes scores, so it needs a methodology version bump and a new benchmark baseline.
- Tests: 404, 500, 503, timeout and connection reset against a local server.

## 4. `globMatch` cost

- Today: O(rule length x path length) per rule, with no rule-count limit beyond the byte
  cap and no limit on links or `href` lengths.
- Proposal: match literal segments between `*` in one left-to-right pass with a linear-time
  substring search (the built-in `indexOf` has no guaranteed bound, so use KMP or two-way), cap the
  number of rules per group, the rule length and the path length, and deduplicate and cap candidate
  links before calling `robotsAllows`. Where a cap is hit, report it as for `truncatedAt`; do not
  silently allow.
- Tests: differential test against the current `globMatch` on random inputs, plus the measured
  adversarial cases from SECURITY-MODEL.md with time bounds.

## Smaller items

- An empty `User-agent:` token matches every agent: ignore empty tokens in `robotsAllows`.
- `challenge-or-bot-wall` should report when the plain-HTTP copy was cut.
- `hasSitemapDirective` splits on U+2028/U+2029 and `parseRobots` does not: use one splitter.
- `sitemap` should ignore the body of an unsuccessful robots.txt response.
