# dev-fixtures, tool 0.1.1, 2026-12-30

Raw output of `benchmark/run.ts`, committed unedited except for what is listed under "Omitted".
Read `manifest.json` first: it is the record of what produced these numbers.

| Item | Value |
|---|---|
| Dataset | `dev-fixtures` v1 (8 local fixture sites, served on 127.0.0.1 by `fixtures/server.ts`) |
| Tool / methodology / schema | agentic-web-check 0.1.1 / 1 / 1 |
| Source | commit `a8c5472eaa91de957107d8dd25333b56cd622cea`, clean clone (`git.dirty: false`), `pnpm install --frozen-lockfile` |
| Agent | baseline (no LLM) |
| Runs, pages | 3 per entry, 3 pages |
| Runtime | Node v26.15.1, linux-x64 |
| Browser | system Chromium 159.0.8154.112 through `AWC_BROWSER_PATH`; Playwright 1.63.0 |
| Date | 2026-12-30 (`startedAt` in `manifest.json`) |
| Result | 8 of 8 entries completed; mean overall 82.8; verdicts PASS 36, FAIL 3, BLOCKED 15, INCONCLUSIVE 0; task success 67; mean flakiness 0; 0 check and 0 task mismatches against the fixtures' `expect` maps |

The 3 runs of every entry have the same overall score, check statuses and task verdicts.

## Reproduce

```sh
git clone https://github.com/ericovirgy/agentic-web-check && cd agentic-web-check
git checkout a8c5472eaa91de957107d8dd25333b56cd622cea   # or the commit that contains this directory
pnpm install --frozen-lockfile                          # pnpm 10, Node >= 20
AWC_BROWSER_PATH=/usr/bin/chromium \
  pnpm exec tsx benchmark/run.ts --dataset benchmark/datasets/dev-fixtures.json --runs 3 \
  --out benchmark/results/rerun
```

Compare `aggregate.json` with the one here: scores, statuses and verdicts should be equal; only
durations, timestamps and paths differ. Until the commit is pushed, check it out from the local
repository instead of GitHub.

## Cross-checks done on the same source (not part of this directory)

- An earlier run of the same code under Node 22.24.0 gave the same aggregate apart from durations
  and paths. That run was made before the commit existed, so its manifest has `git.dirty: true`; it
  is not included here.
- With the 0.1.1 package installed next to Playwright 1.63.0, 1.64.1, 1.65.2 and 1.66.1, on Node
  26.15.1 and 22.24.0, the 8 fixtures gave the same scores, check statuses and task verdicts (see
  "Tested combinations" in the top-level README). That matrix scanned each fixture with
  `--tasks default`, so its scores differ from this run, which uses the tasks declared in each
  `fixture.json`.

## Limitations

- **Not independent validation.** The fixtures were written by the project to exercise its own
  checks. `expect` maps were set by the same author. This run shows the checks behave as the
  fixtures declare and that results are stable; it says nothing about accuracy on real sites.
- **Paths.** `manifest.json` records absolute paths (`dataset.file`, `outDir`) of the clean clone
  where it was run, under `/tmp`.
- **One browser, one OS.** Chromium 159 on Linux x64 only. Playwright's own downloaded Chromium,
  Node 20, macOS and Windows were not run. Only Playwright 1.63.0 produced this run itself.
- **Fixed pages and tasks.** 3 runs per entry measure flakiness of the same scan, not variation
  across sites or models. The `--agent llm` backend was not run.
- Numbers are only comparable with runs of the same dataset version, tool version and methodology
  version (see `benchmark/README.md`, "Versioning rules").

## Omitted

The per-run screenshot directories (`<entry>/run-<n>/screenshots/`, about 6 MB of PNG files) were
left out to keep the repository small. Every result is in `<entry>/run-<n>.json`.
