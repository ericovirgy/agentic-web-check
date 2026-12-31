# dev-fixtures, tool 0.2.0, methodology 2, 2026-12-31

Raw output of `benchmark/run.ts`, committed unedited except for what is listed under "Omitted".
Regenerated on 2027-01-01 from the same source code in a neutral scratch directory: the
capture it replaces recorded local filesystem paths and was never published.

Read `manifest.json` first: it is the record of what produced these numbers. This is the baseline
for methodology 2.

| Item | Value |
|---|---|
| Dataset | `dev-fixtures` v1 (8 local fixture sites, served on 127.0.0.1 by `fixtures/server.ts`) |
| Tool / methodology / schema | agentic-web-check 0.2.0 / 2 / 1 |
| Source | commit `d2fa88edd52d3dd3caa9e96290740a93c02e85b9`, clean clone (`git.dirty: false`), `pnpm install --frozen-lockfile` |
| Agent | baseline (no LLM) |
| Runs, pages | 3 per entry, 3 pages |
| Runtime | Node v26.15.1, linux-x64 |
| Browser | system Chromium 159.0.8154.112 through `AWC_BROWSER_PATH`; Playwright 1.63.0 |
| Result | 8 of 8 entries completed; mean overall 82.8; verdicts PASS 36, FAIL 3, BLOCKED 15, INCONCLUSIVE 0; task success 67; mean flakiness 0; 0 check and 0 task mismatches against the fixtures' `expect` maps |
| Total scan time | 321.4 s |

## Regression reference

Methodology 2 results are not comparable as evaluation scores with methodology 1. As a regression
check only, against
[`dev-fixtures-2026-12-31-tool0.1.1`](../dev-fixtures-2026-12-31-tool0.1.1/README.md): overall
scores and all task verdicts are equal, and so are all check statuses in the 24 runs for the checks
both versions have (0.2.0 adds `linked-pages-load`, `pass` in every run); the differences in check
metrics are `page-load` timings. Total scan time went from 357.8 s to 321.4 s on a shared desktop
machine, which is not a controlled performance measurement. The benchmark calls `scan()` in one process: it does not measure
the worker isolation of the CLI.

## Reproduce

```sh
git checkout d2fa88edd52d3dd3caa9e96290740a93c02e85b9
pnpm install --frozen-lockfile                          # pnpm 10, Node >= 22.12
AWC_BROWSER_PATH=/usr/bin/chromium \
  pnpm exec tsx benchmark/run.ts --dataset benchmark/datasets/dev-fixtures.json --runs 3 \
  --out benchmark/results/rerun
```

## Limitations

The fixtures were written by the project, so this is regression evidence, not independent
validation; one browser, one Node version and one OS; the LLM agent was not run. The fixtures are
small and not hostile: they do not exercise the size caps, the sampling limits or the network
policy, and this run says nothing about robustness against hostile websites (see
`docs/SECURITY-MODEL.md`).

## Omitted

The per-run screenshot directories (`<entry>/run-<n>/screenshots/`) were left out to keep the
repository small. Every result is in `<entry>/run-<n>.json`. `outDir` and `dataset.file` in `manifest.json` name a neutral scratch directory.
