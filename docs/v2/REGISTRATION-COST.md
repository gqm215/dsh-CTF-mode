# Registration cost — cli-layer baseline

Generated: 2026-12-04T23:36:24.504Z · node v24.16.0

## Registration and schema size (synthetic N, shipped specs cycled)

| N | register median | schema chars | schema tokens (chars/3.5) | schema projection median |
|---:|---:|---:|---:|---:|
| 1 | 0.006 ms | 1283 | 367 | 0.010 ms |
| 10 | 0.027 ms | 10193 | 2912 | 0.100 ms |
| 40 | 0.075 ms | 37444 | 10698 | 0.106 ms |
| 100 | 0.147 ms | 94086 | 26882 | 0.907 ms |
| 200 | 0.378 ms | 187360 | 53531 | 1.310 ms |

Real apply() over 40 shipped specs: **0.153 ms**, registrations=40.

## Call overhead (no-op `/bin/true`, 30 samples)

| path | median | p95 | min |
|---|---:|---:|---:|
| direct (wsl -e env) | 412.3 ms | 731.7 ms | 307.2 ms |
| broker (stdio) | 4.3 ms | 6.3 ms | 2.8 ms |

## Notes

- `register` here measures schema JSON materialization per call, not the DSH tool-registry bookkeeping; the real `apply()` number is the row above.
- Schema tokens are estimated (chars/3.5); first-turn prompt usage should be measured live before/after mounting.
- Direct calls pay the per-call `wsl.exe` interop (~265 ms); the broker pays a pipe round-trip + fork/exec.
