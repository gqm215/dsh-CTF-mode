# CTF-scoped shell routing

On Windows the original harness exposes only the native `pwsh` tool. This
bundle used to inject a host-plane `ctf-wsl-bash` row from `cordis.patch.yml`,
which made WSL bash visible to every preset. An operator could additionally
mount the same plugin from a profile; that is now the wrong default for a
mixed-shell workflow: the historical audit found thousands of Windows-side
`cat`/`grep`/`sed`/Python calls taking a WSL round trip, and bash commands that
started Windows executables or `wsl.exe` again.

## Scope

- **Only `preset-ctf`** gets WSL bash. It is a regular preset plugin:
  `tool-bash-wsl` (`dsh-ctf-mode/wsl-bash`) plus `ctf-shell-routing`
  (`dsh-ctf-mode/shell-routing`). The old host row stays in the patch file but
  is explicitly `disabled: true`; standard, chat, PTC and other presets keep the
  original built-in `pwsh` mechanism and never see the injected `bash` tool.
- `routing-policy.mjs` is pure decision logic. `ctf-shell-routing.mjs` only
  registers `ctx.tools.guard(...)`, so the checks inherit the preset's scope.
- The guard is a UX/correctness rail, not a security boundary or a full shell
  parser. It must never silently translate or rewrite a command; a denial says
  what to use instead and nothing is executed.

## Decisions

| Code | Denied before execution |
| --- | --- |
| `WINDOWS_EXE_IN_BASH` | bash command position launches `powershell.exe`, `pwsh`, `cmd.exe`, or any Windows `.exe/.cmd/.bat`, including quoted paths and simple `VAR=...exe; "$VAR"` indirection |
| `WSL_LAUNCHER_IN_BASH` | bash invokes `wsl.exe` / `wsl` again; use the tool's `distro` argument instead |
| `GENERIC_WINDOWS_FS_IN_BASH` | bash only runs generic text/file programs (`cat`, `ls`, `grep`, `sed`, `find`, `head`, `tail`, …) against `/mnt/<drive>/...`, a Windows drive path, or a Windows-side cwd; use native file tools or `pwsh` |
| `WSL_BRIDGE_IN_PWSH` | pwsh uses `wsl.exe` (directly, via call operator, or `Start-Process`) for ordinary Linux work; WSL query/lifecycle flags such as `--list`, `--status`, `--shutdown`, `--manage` stay allowed |

Allowed on purpose: real Linux-only work on Windows-resident challenge files
(compilers, ELF/binutils, gdb, `apt`, chmod, `/proc`, `/etc`, `/tmp`, exploit
and forensics tooling), genuine WSL workdirs, and two-sided general tools
(Python/curl/git) in the grey zone. Heredoc bodies and quoted text are removed
before looking for command positions so data does not look like an invocation.
The policy is conservative; dynamic or obfuscated invocations are not caught.

The persona prompt in `cordis.patch.yml` states the same default in operational
form: use native read/grep/edit/write when possible; Windows files, config,
processes, registry and programs go to `pwsh`; reserve bash for work that
actually needs a Linux-only tool, library or filesystem; never nest bash and
Windows executables or pwsh and `wsl.exe`.

## Tests

```powershell
node --test tests/shell-routing/routing-policy.test.mjs
node --test tests/wsl-bash.selftest.mjs
```

The routing test covers direct/quoted/variable-indirect Windows executables,
nested `wsl.exe` in both directions, generic Windows text commands, allowed
Linux-specific work, heredocs/quoted strings, pwsh WSL management allow-list,
and the guard plugin's disposer. A historical replay against 19 production CTF
sessions (2,463 bash + 27 pwsh calls) classified 313 bash and 2 pwsh calls as
denied; the remaining 2,150 bash and 25 pwsh calls were allowed. That replay is
an offline heuristic check, not a claim of measured end-to-end speed or
accuracy improvement.

## Not part of this change

- No global prompt or global `pwsh`/file-tool behavior changes.
- No shell history, telemetry or CLI tool adoption changes. An operator's
  profile-specific bash telemetry wrapper is not required by this bundle's
  routing and is not included here.
- Existing agents keep the preset revision they started with; open a new CTF
  session (or restart) to obtain the revised composition after upgrading.
