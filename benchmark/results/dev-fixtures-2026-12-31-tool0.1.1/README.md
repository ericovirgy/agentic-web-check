# dev-fixtures, tool 0.1.1, 2026-12-31

Raw output of `benchmark/run.ts`, committed unedited except for what is listed under "Omitted".
Read `manifest.json` first: it is the record of what produced these numbers.

| Item | Value |
|---|---|
| Dataset | `dev-fixtures` v1 (8 local fixture sites, served on 127.0.0.1 by `fixtures/server.ts`) |
| Tool / methodology / schema | agentic-web-check 0.1.1 / 1 / 1 |
| Source | commit `25434c1130577c7b625fc7a7cea6948e2a8d4b70`, clean clone (`git.dirty: false`), `pnpm install --frozen-lockfile` |
| Agent | baseline (no LLM) |
| Runs, pages | 3 per entry, 3 pages |
| Runtime | Node v26.15.1, linux-x64 |
| Browser | system Chromium 159.0.8154.112 through `AWC_BROWSER_PATH`; Playwright 1.63.0 |
| Date | 2026-12-31 (`startedAt` in `manifest.json`) |
| Result | 8 of 8 entries completed; mean overall 82.8; verdicts PASS 36, FAIL 3, BLOCKED 15, INCONCLUSIVE 0; task success 67; mean flakiness 0; 0 check and 0 task mismatches against the fixtures' `expect` maps |

## Comparison with the previous run

Against [`dev-fixtures-2026-12-30-tool0.1.1`](../dev-fixtures-2026-12-30-tool0.1.1/README.md)
(source `a8c5472`): overall and dimension scores, all check statuses in the 24 runs and all task
verdicts are equal. The differences in check metrics are the new `truncated: false` field
(`llms-txt`, `robots-agent-access`, `server-rendered-content`) and `page-load` timings.

## Duration

| Run | Total scan time |
|---|---|
| 2026-12-30 run (`a8c5472`) | 322.4 s |
| Code of `7f371dd` rerun on 2026-12-31, right after this run (not committed) | 350.5 s |
| This run (`25434c1`) | 357.8 s |

Under the same conditions the difference is about 2%, from one rerun on a shared desktop machine;
it is not a controlled performance measurement. These fixtures are small and do not exercise the
size caps.

## Reproduce

```sh
git checkout 25434c1130577c7b625fc7a7cea6948e2a8d4b70
pnpm install --frozen-lockfile                          # pnpm 10, Node >= 20
AWC_BROWSER_PATH=/usr/bin/chromium \
  pnpm exec tsx benchmark/run.ts --dataset benchmark/datasets/dev-fixtures.json --runs 3 \
  --out benchmark/results/rerun
```

## Limitations

The limitations of the previous run apply unchanged: the fixtures were written by the project, so
this is regression evidence, not independent validation; one browser and one OS; the LLM agent was
not run. The fixtures are not hostile, so this run says nothing about robustness against hostile
websites (see `docs/SECURITY-MODEL.md`, "Remote content limits").

## Omitted

The per-run screenshot directories (`<entry>/run-<n>/screenshots/`) were left out to keep the
repository small. Every result is in `<entry>/run-<n>.json`.
