# Remediation status

The items proposed after the 0.1.1 review are implemented in 0.2.0: destination policy and guard
proxy, bounded streaming reads, RFC 9309 handling of robots.txt, bounded matching, partial samples
that never pass, and no redirects for authenticated LLM requests. The first proposal relied on
`context.route` for the browser; that does not see redirect hops or WebSockets and was not used.

What remains is listed in [SECURITY-MODEL.md](SECURITY-MODEL.md), "Network policy" and "Remote
content limits". Next candidates, not implemented:

- Memory and CPU limits for the browser, and a time limit for the in-page script.
- Operating-system network isolation (network namespace) as an option on Linux.
- Support for an outbound proxy.
- `hasSitemapDirective` also splits lines on U+2028/U+2029; the robots parser does not.
