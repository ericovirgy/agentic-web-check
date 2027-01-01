# dev-fixtures, tool 0.2.0, methodology 2, 2027-01-01

Raw output of `benchmark/run.ts`, committed unedited except for what is listed under "Omitted".
Regenerated on 2027-01-01: a history cleanup changed the hash of the source commit, not
the code.

Read `manifest.json` first: it is the record of what produced these numbers.

| Item | Value |
|---|---|
| Dataset | `dev-fixtures` v1 (8 local fixture sites, served on 127.0.0.1 by `fixtures/server.ts`) |
| Source | commit `d69c7e081f2f232603d08682ba9149f047dd368d`, clean clone (`git.dirty: false`), `pnpm install --frozen-lockfile` |
| Agent, runs, pages | baseline (no LLM), 3 per entry, 3 pages |
| Runtime | Node v26.15.1, linux-x64 |
| Browser | system Chromium 159.0.8154.112 through `AWC_BROWSER_PATH`, **with its sandbox**; Playwright 1.63.0 |
| Result | 8 of 8 entries completed; mean overall 82.8; PASS 36, FAIL 3, BLOCKED 15, INCONCLUSIVE 0; flakiness 0; 0 mismatches against the fixtures' `expect` maps |
| Total scan time | 324.0 s |

Against [`dev-fixtures-2026-12-31-tool0.2.0`](../dev-fixtures-2026-12-31-tool0.2.0/README.md),
taken without the sandbox and before the final link policy: all check statuses, overall scores and
task verdicts of the 24 runs are equal. The fixtures do not exercise that policy.

## Limitations

The fixtures were written by the project, so this is regression evidence, not independent
validation; one browser, one Node version and one OS; the LLM agent was not run. The fixtures are
small and not hostile.

## Omitted

The per-run screenshot directories. `outDir` in `manifest.json` names the scratch directory.
