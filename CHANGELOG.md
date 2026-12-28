# Changelog

## 1.4.5 — 2026-12-28

- Update-test target for the fixed 1.4.4 GitHub detail client. No additional
  behavior changes.

## 1.4.4 — 2026-12-28

- Fix Client discovery for the installed-detail GitHub update action. DSH's
  client-module scanner ignores package subpath Loader rows when associating a
  `dsh.client` bundle; mount the bridge by relative file
  (`./plugins/github-detail.mjs`) so its package root is discovered.
- Use the responsive Fastly jsDelivr edge for the native index. The previous
  GCore edge served a stale pre-1.4.2 copy despite upstream main being fresh.

## 1.4.3 — 2026-12-28

- Compatibility release used to exercise the installed-detail GitHub update
  action against the published 1.4.2 release. No new behavior is added here.

## 1.4.2 — 2026-12-28

- **GitHub update button on the installed detail page.** DSH 0.4.0-rc.1's
  native installed view only renders registry update buttons; its
  `pluginMarket` already marks newer compatible Git-index commits as
  `update: true` for Discover. The package now ships a thin native-client
  action for its own detail page: the Host asks the native `pluginMarket`
  for the already-computed Git update target and the button calls native
  `pluginManager.updateBundle`. npm installs keep using DSH's own button and
  the bridge stays hidden for them. No extra bundle or third-party updater is
  installed.
- The native index URL is supplied by this package Host (jsDelivr mirror);
  a missing/disabled plugin market simply hides the bridge button.

## 1.4.1 — 2026-12-28

- Add **index.json**, a DSH plugin-index format-1 document for **Discover**.
  It lists release tags from 1.3.0 onward with their exact GitHub commits and
  `engines.dsh`. Installing 1.4.0 from this index creates a native Git-pinned
  copy; a later compatible version in the index is marked `update: true` by
  DSH and can be installed through native `pluginManager.updateBundle`.
- Add `tools/build-plugin-index.mjs` to regenerate the index from pushed tags.
  This is a Git-index workflow; npm publishing remains an optional distribution
  channel and is not needed for Discover updates.

## 1.4.0 — 2026-12-28

- **npm distribution.** Publish the bundle as the public `dsh-ctf-mode`
  package so DeepSeek Harness can install it from a standard registry and use
  its native version listing and update button. Add package source, issue and
  homepage metadata; no plugin code is changed for publication.
- **DSH 0.4.0-rc.1 compatibility declaration.** `engines.dsh` now accepts both
  `^0.3.0-rc.5` and `^0.4.0-rc.1`. The Windows desktop host was used to verify
  installation and activation of this registry release.

## Unreleased — 2026-12-27

- **Current-host toolchain inventory.** Added `docs/v3/TOOLCHAIN-INVENTORY.md` (linked from README and the
  full toolchain-assembly prompt): actual registries, entity/bin/script directories, per-kind tool lists,
  PATH/Python/venv requirements, MCP preconditions and the 2026-12-26 doctor snapshot for the Windows host
  (`E:\CTF\Toolchain`, 49 entries) and WSL `kali-linux` (`~/CTF_Lab/Toolchain`, 246 entries). Records that
  legacy `D:\CTF` / Ubuntu-26.04 paths are historical and that Ubuntu-24.04 has no toolchain here.

## 1.3.1 — 2026-12-27

- **Fix fresh bundle install validation.** The intentionally disabled host-plane
  `ctf-wsl-bash` row now keeps its plugin `name` and full config (with `disabled: true`).
  A disabled-only insert was rejected by DSH with `EntryValidationError: name is required`;
  the row remains disabled so only the CTF preset sees WSL `bash`. Added bundle-row regression
  tests and updated the reliability package-version assertion for stable `1.3.x` releases.

## 1.3.0 — 2026-12-27

- **Collaboration mechanism #0 (default): Controlled Campaign.** Added the executable
  `control-plane/` prototype: task-class/judge-contract separation, ticket queue with
  soft/hard caps, usage budgets, event-driven heartbeat/stall/no-progress stop rules,
  evidence gates and result-closed metrics. Lead is non-executing and does not pull/dispatch
  tasks; controller/Console own intake/dispatch/bookkeeping; Executor is the only execution
  role; local proofs need an independent auditor. `dispatch/complete/fail/ack-stop` reject
  the Lead actor; event-driven roles do not sleep/poll or call `wait_agent`.
- **Mechanism registry.** `ctfctl mechanisms` lists **#0 implemented_default** and
  **M1–M5 planned** (independent oracle ensemble, on-demand specialists, persistent worker pool,
  structured debate, federated teams). `init --mechanism <non-zero>` fails with
  `MECHANISM_NOT_AVAILABLE`; planned mechanisms require implementation + matched-task evidence
  before activation. Design/evidence: `docs/v3/COLLABORATION-MECHANISMS.md`.
- **Converged branch compatibility.** Merged `v2-tool-underlying-dsh030` updates: DSH
  `^0.3.0-rc.5` and configured-distro fix, plus CLI wrapper experiments ending in the
  default-disable decision because adoption/benefit were not demonstrated. Kept CTF-scoped
  WSL bash, shell-routing guard and tool-reliability/`run_script`. Package version is
  `1.3.0`; `./cli-beta` points at the disabled dispatcher implementation for reference.

- **Structured ToolResult contract.** Tool results now expose `ok/status/error_class`, explicit
  `exit_code` (including `0`), `signal`, `timed_out`, `cancelled`, `duration_ms`, separate
  stdout/stderr, truncation/spill references and conservative diagnostics. API success is no
  longer conflated with command success. External cancellation without a real exit/signal is
  `cancelled`/`ok:false`, never `ok`.
- **`wsl-bash` always reports exit status.** Real commands now end with `[exit code: N]` even for
  `N=0`; configuration errors remain distinct. Default bash wrapping enables `pipefail` (not
  `errexit`, which would change probe semantics) and can be disabled with `pipefail: false`.
  Timeouts retain already-produced stdout/stderr with the timeout marker; missing exit/signal
  reports `[exit status unavailable]` instead of fabricating exit 0.
- **New `run_script` host tool.** Runs bash/Python/PowerShell from a controlled temporary script
  file via argv (no `python -c`/heredoc quoting), supports args/stdin/env/workdir/timeout, returns
  separate streams and a per-runner private spill directory for bounded preview output.
- **Bundle wiring:** package export `./tool-reliability`, preset row `ctf-tool-reliability`.
  This slice itself is tool calls only; the separate `control-plane/` prototype adds the
  v3 collaboration mechanisms. Skill policy remains unchanged (not a dependency).

- **DSH 0.3.0-rc.5 compatibility.** `engines.dsh` is `^0.3.0-rc.5`. A full-row plugin entry's
  configured `distro` now drives its WSL specs (default `kali-linux`), so a host without the
  curated specs' `Ubuntu-26.04` build distro no longer fails with `WSL_E_DISTRO_NOT_FOUND`.
  Registration remains inside the `ctf` preset only.
- **CLI wrapper experiments (inactive by default; kept for reference/tests).** Lazy per-Agent
  CLI disclosure had removed 353 per-step CLI definitions: the CTF preset no longer put 353 CLI ToolDefinitions in
  every model request. Tools live in a per-Agent registry and the model activates only what it
  needs through `cli_tools` (`{"names":[...]}` or `{"query":"..."}`); activated tools become
  direct tools on the next model step. Activated definitions keep `deferLoading: true`, so
  DSH's addition-only route activates them through a developer `tool-addition` history block
  instead of rewriting the immediate declaration list on every step. First-step tool count drops
  from 413 to 61 on the test host; after activation the request carries 62 tools (1 deferred)
  instead of 413 immediate tools. A trivial objdump task used ~89k total tokens in 3 model
  steps (activation included) versus ~128k in 2 steps with the flat list (measured from session
  logs on 2026-12-27).
- **Single stable `ctf_cli` dispatcher (intermediate experiment; inactive).** Replaces the activation-gated lazy
  flow: every one of the 353 specs is callable from step one through one small tool, with no
  per-Agent activation set and no result/call cap. `{"action":"run","tool":"objdump","args":{...}}`
  dispatches to the real structured definition/executor; `schema` returns a tool's parameters and
  `search` is an unlimited inventory lookup. This keeps the immediate CLI schema to one entry
  that is present from the first request instead of 353 per-tool declarations.
- **CLI wrapper layer disabled by default.** The `ctf-cli-full` preset row is now
  `disabled: true`; the CTF preset no longer registers `ctf_cli`, `cli_tools` or any per-tool
  CLI wrapper. The audit found zero organic use of 353 wrappers and no demonstrated task gain;
  the preset uses normal built-in file/shell tools. The `cli-beta` implementations remain in
  the tree (inactive) for reference/tests.

## 1.2.3 — 2026-12-05

- **Config errors are now distinguishable from real exits.** A bad `distro`, an unavailable
  launcher, a distro-listing failure, or a spawn failure returns `[config error] <message>` and no
  `[exit code]` marker. `[exit code: N]` is reserved for commands that actually ran; a timeout stays
  `[timed out after Nms]`. Rationale: 1.2.2's synthetic `[exit code: 1]` was indistinguishable from a
  real `exit 1` by marker alone (found by a fresh independent verifier).


## 1.2.2 — 2026-12-05

- **Configuration failures now carry an exit marker.** A bad `distro`, an unavailable launcher, or a
  spawn failure returns `<message>` followed by `[exit code: 1]`; the command never runs. Real
  command exit codes are unchanged (`exit 3` → `[exit code: 3]`). The self-test covers bad distro,
  missing default and spawn failure. No change to tool names or distro defaults.


## 1.2.1 — 2026-12-05

- **Native `bash` is distro-explicit.** The host tool now spawns
  `wsl.exe -d <distro> -e bash -c <command>` and never relies on the WSL default: the default is
  `kali-linux`, and each call may pass `distro` to run an installed `Ubuntu-26.04`/`Ubuntu-22.04`.
  A missing name fails loudly and lists the installed distros; there is no silent fallback.
- **Tool names stay `bash`/`pwsh`.** `kali`/`windows` are not registered. The two tools are
  dialects, not domains: correctness comes from the model's semantic choice, not from a hard
  constraint; WSL/Windows interop stays fully open. The persona line is reworded accordingly.
- **Config**: `defaultDistro`/`distroPreference` on the bundle row. The bundle row still ships for
  CTF-mode installers; an operator can keep a profile-level `wsl-bash` row and disable the bundle
  row by id (verified both ways in 1.1.1).
- Verification (fresh independent agents, 2026-12-05): R1–R5 PASS — bash is native Kali, explicit
  distros work, a bad distro does not fall back, ancestry has no PowerShell, `pwsh` is native 7.7;
  mixed-task domain selection was **0/6 wrong-domain**, with deliberate wrong-domain calls failing
  fast. This is behavioral correctness, **not** an unbypassable boundary.
- Known minor issue: a bad `distro` returns the error text without an `[exit code: N]` marker (the
  command does not run; exit markers work for real commands).


## 1.1.1 — 2026-12-04

- **Two deployment positions, documented and verified.** The bundle row (`ctf-wsl-bash`) keeps
  giving every CTF-mode installer the WSL `bash` with zero setup, while an operator can also keep
  the same plugin as a profile-level `wsl-bash` row so *every* preset — not only CTF — gets the
  shell. When both rows exist, disable the bundle row by id in the profile patch; the profile row
  then owns the tool and survives bundle disable/enable (verified both ways). No plugin code
  change; migration note for pre-1.1 profile deployments updated.


## 1.1.0 — 2026-12-04

- **Dual-shell boundary ships with the bundle.** A host-plane row (`ctf-wsl-bash`,
  `plugins/wsl-bash.mjs`) registers a real Linux `bash` tool on Windows next to the built-in
  `pwsh`: it bypasses the single `ctx.shell` (PowerShell on Windows) and spawns
  `wsl.exe -e bash -c`, so each command string is parsed by exactly one interpreter. The CTF
  persona gets one matching rule (Linux → `bash`, Windows-native → `pwsh`, never wrap one in
  the other). The row is idempotent (skips when a global `bash` already exists) and a no-op
  off Windows, so installing the bundle on a profile that already deploys a bash plugin or on
  Linux does not create a duplicate tool.
- Migration: a profile-level `wsl-bash` insert from the pre-1.1 manual deployment should be
  removed; the bundle now owns the row (see README "双 Shell 边界").


## 1.0.11 — 2026-11-26

- **Code-level enforcement of the controller rule.** Prompt text alone did not stop a controller from
  calling `wait_agent` with a long timeout. The preset now mounts a small Host plugin
  (`plugins/wait-control.js`) that restricts `wait_agent` out of the CTF tool surface and denies any
  residual call with an actionable reason; command waits are unaffected. The bundle package is also
  renamed to `dsh-ctf-mode` so local and GitHub installs resolve the same plugin specifier.


## 1.0.10 — 2026-11-26

- Toolchain framework made portable for remote/other hosts: `toolchain/` ships the registry-driven
  framework plus `bootstrap.sh` / `bootstrap.ps1`, `portable/registry_init.py` (detects tools actually
  on PATH), portable `gen_bin` for Windows shims, and `docs/DEPLOY-REMOTE.md`. Persona now tells the
  agent to deploy from `toolchain/` when the local paths are absent. Verified on a fresh Windows
  prefix (5 OK / 0 FAIL) and Ubuntu-26.04 prefix (34 OK / 0 FAIL / 4 SKIP).


## 1.0.9 — 2026-11-26

- Handoff of the local CTF toolchain (user, measured 2026-11-26) into the mode's cognitive layer:
  persona now knows the three layers (Windows shims under `D:\CTF\Toolchain\bin`, WSL bins,
  TOOLS.md/AGENTS.md, MCP endpoints, doctor/`DOWN` semantics, fresh-shell PATH caveat) and points
  to the full handoff at `~/.agents/ctf-mode/docs/TOOLCHAIN.md` (also shipped as `mode/docs/TOOLCHAIN.md`).


## 1.0.8 — 2026-11-26

- **Scope correction (user):** only waiting on a subagent is forbidden. A blocking wait that a
  command itself requires (build, download, request) is normal and must not be discouraged.
  Reworded the C2 persona and PROTOCOL bullet so "no waiting" reads as "do not wait on
  subagents", not as "never block on a command".


## 1.0.7 — 2026-11-26

- Controller discipline simplified to the event-driven rule (user-corrected): the controller
  does not wait or sleep; it dispatches, ends its turn, and acts on proactive child reports and
  completion notices. Children must report at start, at milestones, immediately on a blocker,
  and once at completion. Removed the invented `wait_agent` time caps, "silent for 5 minutes"
  numbers and the "downgrade to C1" escape: none of those were grounded rules, and downgrading
  does not fix a stuck controller (cancelling/re-dispatching does).


## 1.0.6 — 2026-11-25

- **Controller must never block (user-directed).** C2 persona and PROTOCOL now forbid
  `wait_agent` timeouts above 120s and any silent multi-minute wait: after dispatch, end the
  turn and let completion notices arrive; if a wait is unavoidable, cap it at 60–120s, then
  check status/message the child/finish the turn. A child silent for 5+ minutes must be
  status-probed or stopped/replaced and recorded as a stall. The controller must always be
  able to state current progress; never let the user hang for 30+ minutes.


## 1.0.4 — 2026-11-25

- **Role/vocabulary rename (user-directed).** The leftover "Verifier" wording no longer
  matches the model: flag correctness comes from the platform verdict, the standing third
  role is the Supervisor/Auditor (监察员), and the old Verifier survives only as an optional
  fallback. Renamed:
  - canonical evidence-writer actor prefix `verifier-*` -> **`checker-*`** (role: 复核员 /
    Re-checker); legacy `verifier-*` actors are still accepted so existing facts/logs work;
  - platform adapter actors `verifier-platform` -> `checker-platform`;
  - 12th entry `ctf-verify` -> **`ctf-submit`**（提交与判定）with all cross-references,
    routing cases, prompts, eval lists, README/SPEC/PROTOCOL updated;
  - config `state.verified_writer: checker`; `verified` status, `verify record`, `verify.md`
    keep their names (they mean evidence/confirmation, not a role).
- Regression after rename: entry lint 12/12, routing self-test 13/13 + sample 10/10,
  adapter contract 23/23, board e2e 66/66, auditor 7/7; integrity manifest re-blessed.

## 1.0.3 — 2026-11-25

- **Role model refined (user-directed):** in a time-critical CTF the standing third role is an
  independent **Supervisor / Auditor (监察员)**, not a Verifier: flag correctness comes from the
  platform verdict; the supervisor watches behavior discipline while the run is live and does a
  post-mortem accountability review on failure. Verifier stays only as an optional fallback when
  the platform channel is unavailable.
- New `bin/ctf-audit.py`: audits provenance basis, governor counter, submission idempotency,
  acceptance consistency (no claimed success without a verdict), flag placement, credential
  hygiene, tooling integrity (mode files untouched during a solve; optional blessed manifest) and
  session conduct (process interference, out-of-adapter submissions). Exit 1 = BREACH. It never
  judges flag correctness and never blocks a submission.
- `PROTOCOL.md` roles/topology/metrics updated (T3 = Controller-Executor-Supervisor, behavioral
  metrics §7.1); persona supervision bullet added; `--bless` integrity manifest shipped.
- Tests: auditor offline suite 6/6; adapter contract 23/23; board e2e 66/66; entry lint 12/12.

## 1.0.2 — 2026-11-25

- **Submit-first policy (user-directed)**: the platform verdict IS the verification.
  A conclusive execution result may be submitted immediately
  (`ctfy.py submit|submit-qa --auto --evidence <file>`, `ctf-submit.py --auto
  --evidence <file>`) without a separate verifier round; the fast path exists for
  first-to-solve speed. `ACCEPTED` writes `final/flag.txt` + `ACCEPTED.txt`, records
  a `verifier-platform` verified fact and prints a loud banner; `REJECTED` records
  the attempt and the next candidate may be submitted (governor-bounded).
  The verified-fact gate remains as the fallback when the platform channel is
  unavailable or an independent audit is wanted. Same (question, answer) pairs are
  never sent twice (idempotency); guesses/probes remain forbidden.
- Cleared over-broad rules: flags are deliverables (`final/flag.txt`,
  `writeup.md`); only telemetry/submission logs keep sha256; credentials stay in
  their designated files. Removed unverified numeric heuristics (step counts,
  percentage thresholds) from the persona.

## 1.0.1 — 2026-11-25

- Persona discipline after the first real-session run: explicit `Scope` (do not
  modify mode tooling / other agents' processes while solving), `Stop conditions`
  (platform outage, missing credentials, no new verified fact after ~20 tool
  calls -> record blocker and stop; enforce the 70% budget), and `Submission`
  rules (one verified submit owner, never resubmit an already-solved challenge,
  a blocked platform channel is reported not bypassed).
- Verified on a real CTF-preset session: CTFy SAMPLE-005 solved and Accepted with
  1 submission and 0 wrong attempts (platform state double-checked).

## 1.0.0 — 2026-11-25

- First target-form release of the DSH CTF mode.
- Declares the `ctf` agent preset (order 5) as a declaration-only bundle:
  CTF persona + 12 entry skill root + 26 global resident skills + compaction +
  subagent delegation + shell/fs/jobs/web/ask/todo/present tools.
- No workflow engine and no agent-team DAG: coordination goes through the
  per-challenge blackboard, per the kernel methodology.
- Installed and verified against DSH 0.2.2-rc.5 (desktop profile).
