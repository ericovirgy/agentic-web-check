# Benchmark results

This directory is ignored by git except for this file.

`benchmark/run.ts` writes one directory per run here by default
(`benchmark/results/<dataset>-<timestamp>/`), containing the raw per-run
`<entry>/run-<n>.json` files, `aggregate.json`, `summary.md` and `manifest.json`.

Result directories are committed only for **published** runs, that is runs whose
numbers are quoted somewhere (README, blog post, release notes). A published run is
committed as-is, never edited, and is cited by dataset name and version, tool
version, methodology version, date and this directory's path. See
`benchmark/README.md`, section "Publishing results".

## Committed runs

| Directory | Dataset | Tool | Note |
|---|---|---|---|
| [`dev-fixtures-2026-12-30-tool0.1.1/`](dev-fixtures-2026-12-30-tool0.1.1/README.md) | `dev-fixtures` v1, baseline agent, 3 runs | 0.1.1, methodology 1 | local fixtures only; regression evidence, not independent validation |
| [`dev-fixtures-2026-12-31-tool0.1.1/`](dev-fixtures-2026-12-31-tool0.1.1/README.md) | `dev-fixtures` v1, baseline agent, 3 runs | 0.1.1, methodology 1 | after the parsing hardening (`25434c1`); same scores and verdicts; local fixtures only |
| [`dev-fixtures-2026-12-31-tool0.2.0/`](dev-fixtures-2026-12-31-tool0.2.0/README.md) | `dev-fixtures` v1, baseline agent, 3 runs | 0.2.0, methodology 2 | first methodology 2 baseline; local fixtures only |
