# Remediation status

Implemented in 0.2.0: destination policy and guard proxy, bounded streaming reads, RFC 9309
handling of robots.txt, bounded matching, partial samples that never pass, no redirects for
authenticated LLM requests, per-link reporting of broken links, and an isolated worker process with
time, memory, CPU and output limits. The first proposal relied on `context.route` for the browser;
that does not see redirect hops or WebSockets and was not used.

What remains is listed in [SECURITY-MODEL.md](SECURITY-MODEL.md). Next candidates, not
implemented, roughly by value:

- Run Chromium with its sandbox (`chromiumSandbox`), with a clear error or opt-out where the
  system forbids unprivileged user namespaces (Ubuntu 24.04 runners).
- Start the browser with an environment that holds no API keys.
- Operating-system isolation on Linux (network namespace, cgroup limits) as an option.
- Support for an outbound proxy.
- A time limit for the in-page script.
- `hasSitemapDirective` also splits lines on U+2028/U+2029; the robots parser does not.
