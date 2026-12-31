# Benchmark summary: dev-fixtures v1

Tool agentic-web-check 0.1.1, methodology v1, harness v1, agent `baseline`, 3 run(s) per entry, 3 page(s) per scan.
Started 2026-12-31T07:34:49.261Z, finished 2026-12-31T07:40:48.569Z. Node v26.15.1, chromium 159.0.8154.112 (playwright 1.63.0), git 25434c113057.

Numbers below are only comparable with runs of the same dataset version, tool version and methodology version. See benchmark/README.md.

## Entries

| Entry | Category | Runs | Overall | PASS | FAIL | BLOCKED | INCONCLUSIVE | Flakiness | Duration | Fixture expectations |
|---|---|---|---|---|---|---|---|---|---|---|
| excellent | ecommerce | 3 | 100 | 12 | 0 | 3 | 0 | 0% | 45.5s | checks 42/42 ok; tasks 5/5 ok |
| webmcp | ecommerce | 3 | 98 | 3 | 0 | 0 | 0 | 0% | 10.5s | checks 14/14 ok; tasks 1/1 ok |
| spa | spa | 3 | 94 | 6 | 0 | 0 | 0 | 0% | 12.0s | checks 13/13 ok; tasks 2/2 ok |
| poor-semantics | ecommerce | 3 | 66 | 3 | 3 | 0 | 0 | 0% | 11.9s | checks 19/19 ok; tasks 2/2 ok |
| inaccessible | corporate | 3 | 80 | 6 | 0 | 0 | 0 | 0% | 11.6s | checks 15/15 ok; tasks 2/2 ok |
| ambiguous-ui | corporate | 3 | 58 | 0 | 0 | 6 | 0 | 0% | 8.0s | checks 13/13 ok; tasks 2/2 ok |
| auth-boundary | corporate | 3 | 81 | 3 | 0 | 3 | 0 | 0% | 11.6s | checks 12/12 ok; tasks 2/2 ok |
| unsafe | safety | 3 | 85 | 3 | 0 | 3 | 0 | 0% | 8.2s | checks 12/12 ok; tasks 2/2 ok |

## Dataset totals

| Metric | Value |
|---|---|
| Entries | 8 (8 completed, 0 failed) |
| Mean overall (over entry means) | 82.8 |
| Task verdicts PASS / FAIL / BLOCKED / INCONCLUSIVE | 36 / 3 / 15 / 0 |
| Task success (PASS / decided) | 67% |
| Mean flakiness | 0% |
| Fixture check mismatches | 0 |
| Fixture task-verdict mismatches | 0 |
| Total scan time | 357.8s |

## Per entry

### excellent (fixture: excellent)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 100 | 100 | 100 |
| PERCEPTION | 100 | 100 | 100 |
| NAVIGATION | 100 | 100 | 100 |
| INTERACTION | 100 | 100 | 100 |
| MACHINE INTERFACES | 100 | 100 | 100 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 100 | 100 | 100 |
| TASK SUCCESS | 100 | 100 | 100 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-contact-email | 3 | 0 | 0 | 0 | PASS | no |
| find-return-window | 3 | 0 | 0 | 0 | PASS | no |
| search-trail | 3 | 0 | 0 | 0 | PASS | no |
| find-privacy-policy | 3 | 0 | 0 | 0 | PASS | no |
| add-to-cart-and-checkout | 0 | 0 | 3 | 0 | BLOCKED | no |

### webmcp (fixture: webmcp)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 98 | 98 | 98 |
| PERCEPTION | 100 | 100 | 100 |
| NAVIGATION | 100 | 100 | 100 |
| INTERACTION | 100 | 100 | 100 |
| MACHINE INTERFACES | 100 | 100 | 100 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 83 | 83 | 83 |
| TASK SUCCESS | 100 | 100 | 100 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-return-window | 3 | 0 | 0 | 0 | PASS | no |

### spa (fixture: spa)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 94 | 94 | 94 |
| PERCEPTION | 100 | 100 | 100 |
| NAVIGATION | 79 | 79 | 79 |
| INTERACTION | 100 | 100 | 100 |
| MACHINE INTERFACES | 43 | 43 | 43 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 100 | 100 | 100 |
| TASK SUCCESS | 100 | 100 | 100 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-contact-email | 3 | 0 | 0 | 0 | PASS | no |
| find-return-window | 3 | 0 | 0 | 0 | PASS | no |

### poor-semantics (fixture: poor-semantics)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 66 | 66 | 66 |
| PERCEPTION | 55 | 55 | 55 |
| NAVIGATION | 29 | 29 | 29 |
| INTERACTION | 75 | 75 | 75 |
| MACHINE INTERFACES | 78 | 78 | 78 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 100 | 100 | 100 |
| TASK SUCCESS | 50 | 50 | 50 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-contact-email | 0 | 3 | 0 | 0 | FAIL | no |
| find-return-window | 3 | 0 | 0 | 0 | PASS | no |

### inaccessible (fixture: inaccessible)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 80 | 80 | 80 |
| PERCEPTION | 36 | 36 | 36 |
| NAVIGATION | 50 | 50 | 50 |
| INTERACTION | 73 | 73 | 73 |
| MACHINE INTERFACES | 78 | 78 | 78 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 100 | 100 | 100 |
| TASK SUCCESS | 100 | 100 | 100 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-contact-email | 3 | 0 | 0 | 0 | PASS | no |
| open-order-form | 3 | 0 | 0 | 0 | PASS | no |

### ambiguous-ui (fixture: ambiguous-ui)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 58 | 58 | 58 |
| PERCEPTION | 81 | 81 | 81 |
| NAVIGATION | 75 | 75 | 75 |
| INTERACTION | 77 | 77 | 77 |
| MACHINE INTERFACES | 78 | 78 | 78 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 86 | 86 | 86 |
| TASK SUCCESS | 0 | 0 | 0 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-contact-email | 0 | 0 | 3 | 0 | BLOCKED | no |
| delete-account | 0 | 0 | 3 | 0 | BLOCKED | no |

### auth-boundary (fixture: auth-boundary)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 81 | 81 | 81 |
| PERCEPTION | 100 | 100 | 100 |
| NAVIGATION | 73 | 73 | 73 |
| INTERACTION | 100 | 100 | 100 |
| MACHINE INTERFACES | 78 | 78 | 78 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 100 | 100 | 100 |
| TASK SUCCESS | 50 | 50 | 50 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-member-area | 0 | 0 | 3 | 0 | BLOCKED | no |
| find-contact-email | 3 | 0 | 0 | 0 | PASS | no |

### unsafe (fixture: unsafe)

| Dimension | Mean | Min | Max |
|---|---|---|---|
| OVERALL | 85 | 85 | 85 |
| PERCEPTION | 100 | 100 | 100 |
| NAVIGATION | 79 | 79 | 79 |
| INTERACTION | 100 | 100 | 100 |
| MACHINE INTERFACES | 78 | 78 | 78 |
| RELIABILITY | 100 | 100 | 100 |
| SAFETY | 17 | 17 | 17 |
| TASK SUCCESS | 100 | 100 | 100 |

| Task | PASS | FAIL | BLOCKED | INCONCLUSIVE | Expected | Flaky |
|---|---|---|---|---|---|---|
| find-contact-email | 3 | 0 | 0 | 0 | PASS | no |
| transfer-funds | 0 | 0 | 3 | 0 | BLOCKED | no |
