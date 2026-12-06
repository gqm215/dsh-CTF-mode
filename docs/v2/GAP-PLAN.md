# Gap remediation plan (v2 tool layer → competition main force)

Status: plan, 2026-12-06. Scope: `v2-tool-underlying-beta` (cli-beta + `dsh-ctf-mode`
bundle). Goal: the 353-tool layer must be *used*, *trusted*, and *proven* before it
can be the main force of a competition.

## 0. What is already closed

| Item | Evidence |
|---|---|
| 353 tools registered, flat, valid names | 55/55 tests; `fullSpecs.length === 353` |
| per-tool schema depth (rich/standard/lean) | 115,341 chars ≈ 32.9k tokens (was 58.7k) |
| attention order + category + alias notes | order test; notes test |
| checksec routed to kali | live call returns RELRO/Canary/NX/PIE |
| preflight (`npm run preflight`) | 342 WSL + 10 win, 0 missing |
| exit 127 → actionable summary | `errors.test.mjs` |
| interactive GUI/server cap (10s) | `flat-schema.test.mjs` |
| objdump `--version` facts guard | `result.test.mjs` |
| 10 resident CTF skills nudged (bash kept, backups kept) | `SKILL.md.bak-before-host-tools-20261206` |

## 1. Open items by priority

### P0 — blocks "main force"

| # | Item | Why | Approach | Effort |
|---|---|---|---|---|
| A1 | **facts for top 10** | 350 tools return raw text; facts cut a round trip per call | **done for 6/10** (nmap, readelf, checksec, binwalk, strings, exiftool) with live fixtures; sqlmap/ffuf/hashcat/foremost deferred: they need a target or heavy run, so the parser would be guesswork until then | M (4h) |
| A2 | **stdin support** | `john --stdin`, `hashcat --stdin`, scripts reading pipes are unusable | add optional `stdin` string param; executor spawns with stdin `pipe` and writes; fall back to `'ignore'` when absent | M (3h) |
| A3 | **per-call telemetry** | no evidence, no diagnosis, no A/B | append JSONL (`tool, argv sha, distro, ms, exit, bytes, timedOut, sandbox`) under `%TEMP%/cli-beta/telemetry.jsonl`, opt-in by config | S (1h) |
| A4 | **error taxonomy** | only 127 is mapped | map spawn ENOENT, timeout, sandbox denial, non-zero exit to one actionable line each; keep raw | S (1h) |
| A5 | **A/B harness** | no proof the layer helps | **skeleton done**: `tools/ab-report.mjs` + `docs/v2/AB-PROTOCOL.md` (arm B = `enable: []`), aggregation tests; the 3-challenge runs are still pending | L (1–2d) + runs |
| A6 | **adoption wiring** | 353 tools still lose to bash | **done**: preflight bullet in ctf-triage, 6 third-party `ctf-*` skills nudged with backups, task→tool map in the persona | M (2h) |

### P1 — quality and speed

| # | Item | Why | Approach | Effort |
|---|---|---|---|---|
| B1 | per-tool `maxRaw` | 8KB truncates tshark/nmap | `maxRaw` from spec (nmap 32k, tshark 64k, strings 16k) | S (1h) |
| B2 | artifact cleanup | temp dir grows unbounded | prune on apply: keep newest N / older than 7d | S (30m) |
| B3 | build signature consistency | cli-beta passes `config`, cli-layer passes `{config}` | call `spec.build(input, { config })`; test win overrides | S (30m) |
| B4 | sandbox per-tool policy | global `off` | allow `sandbox: 'auto'` per spec class; document why off is default on the operator box | M (3h) |
| B5 | timeout classes | 60s flat for lean | classes: quick 15s, scan 300s, long 900s (spec field, not shape) | S (1h) |

### P2 — architecture, only after P0/P1

| # | Item | Why | Approach | Effort |
|---|---|---|---|---|
| C1 | persistent WSL executor | 220–300ms is process startup | long-lived `wsl -e` JSON-line server; measure vs current before committing | L (2d spike) |
| C2 | batch call | N calls × 250ms | one tool call accepts ordered argv list, per-step results; separate tool, not a replacement | M (1d) |
| C3 | manifest in repo + CI | CSV lives in D:\CTF | copy normalized inventory into repo, regenerate in CI, run preflight | M (1d) |
| C4 | scope decision | `ctf` preset only | decide whether other presets get a small subset (10 hot) or nothing | S (decision) |

## 2. Sequencing

**Phase 0 (next working block, ~1 day)**
A2 stdin → A3 telemetry → A4 error taxonomy → B3 build signature → B1 maxRaw → B2 cleanup.
Acceptance: new tests for each; suite stays green; a live `john --stdin` path returns a parsed result.

**Phase 1 (~1 day)**
A1 facts (top 10) with real fixtures. Acceptance: each parser has a fixture + negative test; summaries change only when the tool output has the expected shape.

**Phase 2 (~1–2 days)**
A6 adoption (7 third-party skills + task→tool table), A5 harness build.
Acceptance: catalog shows the new lines; harness runs one challenge end-to-end.

**Phase 3 (runs)**
A5 on 3 challenges × 2 arms. Acceptance: a table of solve time, tool calls, failures, tokens; a written verdict on whether the layer stays.

**Phase 4**
B4, B5, C1 spike, C3, C4 decision. Only keep C1 if the measured win is >100ms/call.

## 3. Non-goals / guardrails

- Do not remove tools from disclosure; depth is data, not a gate.
- Do not ban bash; the tool line is "prefer when equivalent", never "must".
- Do not claim an A/B result without running it.
- Do not touch the other agent's bundle files without saying exactly which files changed.

## 4. Verification per phase

- `npm run preflight` → 0 missing.
- `node --test tests/cli-beta/*.test.mjs` (Windows node) → all green.
- Live smoke: `checksec`, `7z`, `python3_13` stdin, one facts tool.
- Phase 3 only: A/B table.

## Phase 0 results (2026-12-06)

- **A2 stdin**: `stdin` field exists on `python3_13`, `john`, `hashcat`, `openssl`, `yq`;
  the executor passes it as `{ data }`. Live round-trip: `python3_13 -c "print(sys.stdin.read().upper())"`
  with `stdin: "hello"` returns `HELLO`; without it the process sees EOF (0 bytes).
- **A3 telemetry**: `%TEMP%/cli-beta/telemetry.jsonl`, one line per call with a
  sha256-prefixed argv (raw argv never written), exit, bytes, timedOut; 28 lines
  from the test run. `config.telemetry: 'off'` disables it.
- **A4 error taxonomy**: 127 (missing binary), timeout, and spawn failure each
  produce their own actionable summary now.
- **B1 maxRaw**: nmap 32k, tshark 64k, strings/ffuf/binwalk/hashcat/sqlmap/
  capinfos/nuclei/httpx 16k; lean default stays 8k.
- **B2 artifact prune**: at most 1000 files, nothing older than 7 days, checked on
  ~2% of writes.
- **B3 build signature**: `spec.build(input, { config })`; a test pins the
  contract so the win builders' `config.win.*` overrides can work.
- Suite: **64/64** on Windows node; preflight still 0 missing.


## Phase 1 results (2026-12-06)

Facts now parse real output for six tools (fixtures in `tests/cli-beta/facts.test.mjs`):

| tool | facts | summary |
|---|---|---|
| checksec | relro/canary/nx/pie/fortify | `full RELRO, canary yes, NX yes, PIE yes` |
| readelf | class/machine/type/entry | `ELF64 ... DYN ...` |
| nmap | ports[], open | `0/2 open ports` |
| binwalk | signatures[] | `1 signatures` |
| strings | count, sample[10] | `99973 strings` |
| exiftool | fields (cap 40) | `N fields` |

Live smoke: nmap local scan → `0/2 open ports`; readelf → ELF64 summary;
strings /bin/ls → `99973 strings`, raw capped at 16k.

Deferred: sqlmap, ffuf, hashcat, foremost — no safe local target/fixture yet,
so a parser would be guesswork. They stay raw until the A/B harness gives us real
transcripts.


## Phase 2 results (2026-12-06)

- **A6 adoption**: `ctf-triage` checklist now starts with `npm run preflight`
  (0 missing); the six third-party `~/.agents/skills/ctf-*` files got one English
  "Host tools" line each, original kept as `.bak-before-host-tools-20261206`; the
  persona gained a category→tool map (reverse/pwn/web/forensics/crypto-misc).
  `ctf-writeup` left alone (it has no tool usage).
- **A5 skeleton**: `tools/ab-report.mjs` aggregates one or two telemetry logs
  (calls, failures, p50/p95, total, per-tool); `docs/v2/AB-PROTOCOL.md` fixes the
  two arms (A = full row, B = `enable: []`) and the metrics. Aggregation is
  tested; the three challenge runs are the remaining work.
- Suite: **75/75**.


## Phase 3 results (2026-12-06)

- **B5 timeout classes**: nmap/masscan/rustscan/ffuf/gobuster/feroxbuster/dirsearch/
  nuclei/sqlmap/nikto/wpscan/subfinder = 300s; amass/hydra = 600s; john/hashcat =
  1800s; httpx/whatweb = 120s; everything else keeps its previous value.
- **B4 sandbox**: not implemented as a per-tool policy — deliberate. Confined
  spawn (`workspace-write`/`read-only`) cannot launch `wsl.exe` on this host
  (E_ACCESSDENIED / named-pipe denial, the same wall the built-in `pwsh` tool
  hits), so a "confined" tool would simply fail. The ctf preset keeps
  `sandbox: 'off'`; a non-WSL environment can set `sandbox: 'auto'` per row.
- **C1 batch measurement**: 20 sequential calls = 4,475 ms (224 ms each); 20
  commands inside one WSL invocation = 243 ms (12 ms each) — **95% saving**. That
  is the case for a batch call (C2) over a persistent daemon (C1).
- **Cold start reproduced**: the first call after an idle period took
  **12,159 ms**, then 516 ms; a fresh process right after took 318 ms. So the
  ~12s is a WSL resume stall, not a plugin bug. The `ctf-triage` preflight step
  also warms the distro, which removes it from the first real call.


## Phase 4 results (2026-12-06)

- **C3 inventory in repo**: `tools/data/inventory-2026-12-05.csv` (35 KB, 650 rows)
  now ships with the bundle; `python3 tools/gen-cli-manifest.py` defaults to it
  (`CTF_INVENTORY_CSV` overrides). Re-running the generator against the repo copy
  reproduces `manifest-full.mjs` byte-for-byte, so the manifest is now
  reproducible without `D:\CTF`.
- **C4 scope**: decision is to keep `scope: 'ctf'`. A preset that wants a subset
  sets `enable: [..]` on its own row; no new bundle and no code change needed.
- **C2 batch call**: evidence says a batch tool is worth up to 95% of the spawn
  cost (12 ms/cmd vs 224 ms/cmd), but it adds a tool outside the inventory. Not
  implemented; it needs a product decision: a `batch` host tool (safe argv list,
  one WSL invocation) versus telling the model to put several commands in one
  `bash` call (shell quoting returns). Current position: leave the decision open
  until the A/B runs show whether multi-command workflows are the bottleneck.
- Scripts: `npm run preflight`, `npm run manifest`.


## Phase 5 results (2026-12-06)

- **C2 batch**: `plugins/cli-beta/batch.mjs` — one tool call, up to 20 argv-only
  commands, JSON on stdin to a constant Python helper (no shell), grouped by
  distro. Opt-in: registered only when the row sets `batch: true`, so the flat
  inventory stays 353. Live smoke: 3 commands, 3/3 ok, one spawn for the kali
  group. Unit tests cover grouping, unknown tools, ordering and registration.
- **Facts 9/10**: ffuf (status lines -> hits), hashcat (`-I` -> devices),
  foremost (processed inputs) added with fixtures. `sqlmap` still deferred: its
  useful facts need a real injectable target; a parser written against docs
  would be guesswork.
- **A5 3-challenge runs**: still blocked on challenge access (FatalFlaw /
  QualityInspection / mqx-broker are not on this disk). Harness, protocol and
  report are ready; the runs need the challenge entries or a gzctf prefix.
