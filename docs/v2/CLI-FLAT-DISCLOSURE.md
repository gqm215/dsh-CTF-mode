# Flat disclosure, asymmetric depth

Status: implemented on `v2-tool-underlying-beta` (2.x line). Supersedes the
"Tier A pocket / Tier B pocket" idea from the first draft: there is no pocket.

## The rule

Every installed CLI is registered as its own host tool, in **one flat list**,
with a valid API name (`^[a-zA-Z0-9_-]+$`). Nothing is hidden behind a
dispatcher, a second listing tool, or a lazy "load more" call. A tool the
inventory contains and the binaries contain is a tool the model can call.

What is not flat is the **semantic layer per tool**. Depth is data on the spec,
not a gate on disclosure.

| shape | count | carries | who |
|---|---:|---|---|
| `rich` | 37 | structured parameters, facts, full description, artifact always | curated core |
| `standard` | 41 | `argv`, `timeoutMs`, one category line | hot tools |
| `lean` | 275 | `argv` only, one line | the rest |
| **total** | **353** | | |

`shape` is chosen in `plugins/cli-beta/full.mjs`:

- `rich` — curated specs (`betaSpecs` + `cli-layer` manifests), deduped.
- `standard` — names in `DEFAULT_HOT` (41). The list is visible and replaceable
  with `config.hot` on the row; changing it never changes the registered set.
- `lean` — every other inventory row.

## Why: the table cost

The 353-tool table is serialized on every request, so its size is latency and
context, not just cosmetics.

| | chars | ≈tokens |
|---|---:|---:|
| full semantic layer for all 353 (rejected) | 205,361 | 58,700 |
| flat with asymmetric depth (now) | 115,341 | 32,955 |
| saving | 90,020 | 25,745 |

Per-tool ceilings enforced by test: lean ≤ 300 chars, standard ≤ 400 chars.

## What the trim actually removes

- Lean and standard descriptions are one line (`<name> (WSL/kali). argv
  verbatim, no shell.`) instead of a curated paragraph.
- Lean/standard tools expose `argv` (and `timeoutMs` for hot tools) only. No
  `workdir`, no `extraArgs`, no per-tool fields.
- Lean/standard tools do not write an artifact unless `raw` was truncated; the
  summary and bounded raw already contain the output. Core (`rich`) tools keep
  the full artifact on every call.
- No facts parser for lean/standard tools.

## What "acceleration" means here

- **Hot tools** keep an optional `timeoutMs`. A long `nmap`/`sqlmap`/`hashcat`
  run does not need a second `bash` call just to raise the limit.
- **Core tools** keep structured parameters, so a call is one field rather than
  a hand-built argv, and keep facts so the first line is already the answer.
- **Smaller table** = less prefill per request: ~26.5k tokens less than the
  full semantic layer, which is the actual per-call cost of disclosure.
- **Execution path is unchanged and already the fast one**: direct
  `wsl.exe -e` (median 314 ms in the timing test) beats the old
  `pwsh -> wsl -> bash` wrapper (median 1,329 ms). The trim does not add a hop.

## Invariants under test

`tests/cli-beta/flat-schema.test.mjs`:

1. 353 specs, unique names, every name matches `^[a-zA-Z0-9_-]+$`.
2. `shapeSpecs([])` returns the same 353 names — depth never removes a tool.
3. Rich tools keep at least one structured field besides `argv`.
4. Lean tools expose exactly `argv`; standard exactly `argv` + `timeoutMs`.
5. Total table budget < 33k tokens; per-tool ceilings.
6. `argv` reaches the executor byte-for-byte for a lean tool.
7. Artifact policy: lean skips the write when complete, keeps it when truncated.

Run: `node --test tests/cli-beta/*.test.mjs` (Windows node; the WSL launcher
tests spawn real Windows processes).

## Gap batch 1 (2026-12-06)

- `tools/preflight.mjs` / `npm run preflight`: one WSL call per distro, checks
  all 342 WSL binaries+scripts and 10 Windows binaries, exits 1 with the missing
  list. Current run: 0 missing, 0 no-binary specs.
- A 127 from `env` ("No such file") now becomes an actionable summary
  (`<tool>: binary not found in <distro> ...`) instead of a raw stderr line.
- GUI/TUI and long-running servers (jd-gui, qsstv, cutter, sonic-visualiser,
  pulseview, gtkwave, guymager, scrcpy, hexedit, frida-server) are capped at
  10s and report `interactive tool did not exit within 10000ms`.
- `objdump` facts only parse real file output; `--version` no longer produces
  "unknown format: 0 sections".
- Alias notes: `fls` (sleuthkit entry point), `pwn` (pwntools CLI),
  `plaso` (runs plaso-log2timeline).
