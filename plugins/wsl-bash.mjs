/**
 * wsl-bash — the CTF-preset-scoped `bash` tool that runs commands in WSL. The
 * distribution is explicit: `distro` pins one, `distroPreference` picks the
 * first installed name, and a missing distro fails loudly instead of silently
 * using the WSL default.
 *
 * Why this ships with the CTF bundle: on Windows the host's single `ctx.shell`
 * executor is PowerShell, so mounting the built-in `dsh-tool-bash` would
 * register a tool named `bash` whose command string is parsed by PowerShell.
 * This plugin bypasses `ctx.shell` and spawns `wsl.exe -e bash -c <command>`
 * directly, so the command string is parsed by exactly one interpreter (bash).
 * The built-in `pwsh` tool keeps the Windows-native path; neither tool calls
 * the other.
 *
 * The preset row is idempotent within its scope: if a global `bash` tool already
 * exists, this plugin registers nothing. On non-Windows hosts it is a no-op.
 * The global profile does not mount this file; only preset-ctf does.
 *
 * Contract:
 *   - command: bash command string, executed by WSL bash (`bash -c`).
 *   - workdir: optional. A Windows path (D:\...) becomes the spawned process
 *     cwd and WSL translates it to /mnt/d/...; a /mnt/<drive>/... path is
 *     translated back to <drive>:\... for the spawn; any other Linux path
 *     (/home/..., ~/...) is entered with `cd` inside bash.
 *   - Every completed command with a numeric exit ends with `[exit code: N]`,
 *     including exit 0, matching the DSH bash tool convention; it is not
 *     thrown as an error. Without an exit code, a signal ends with
 *     `[signal: NAME]`; if neither is reported the text ends with
 *     `[exit status unavailable]`. Exit 0 is never fabricated.
 *   - A timeout keeps the stdout/stderr collected before the abort and ends
 *     with `[timed out after Nms]`, with no exit status. Configuration errors
 *     report `[config error] ...` and no exit status either.
 *   - Commands run under `set -o pipefail` by default (never `errexit`).
 *     Configure `pipefail: false` to restore bash's default pipeline status.
 *   - Output is capped per stream; a timeout aborts the process.
 *
 * No sandbox confinement (same as the host subprocess seam); treat output as
 * untrusted.
 */

import { access } from 'node:fs/promises'

export const name = 'wsl-bash'

export const inject = ['subprocess', 'tools']

const DEFAULT_TIMEOUT_MS = 120000
const DEFAULT_MAX_OUTPUT_BYTES = 64000
const WSL_DEFAULT = 'C:\\Windows\\System32\\wsl.exe'
const BASH_DEFAULT = 'C:\\Windows\\System32\\bash.exe'

// Fresh WSL shells do not inherit Windows PATH edits; put the CTF toolchain
// first so `ctf-doctor`, `ghidra-headless`, `angr-py` etc. resolve.
const DEFAULT_PATH_PREFIX =
  'export PATH="$HOME/CTF_Lab/Toolchain/bin:$HOME/.local/bin:$HOME/bin:$PATH"; '

/** Translate /mnt/<drive>/rest -> <drive>:\rest. Returns undefined otherwise. */
export function mntToWindows(p) {
  if (typeof p !== 'string') return undefined
  const m = /^\/mnt\/([a-zA-Z])\/(.*)$/.exec(p)
  if (!m) return undefined
  const drive = m[1].toUpperCase() + ':'
  const rest = m[2].replace(/\//g, '\\')
  return drive + '\\' + rest
}

/** Quote one value for a bash single-quoted string. */
export function quoteBash(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}

/** Read whatever stdout/stderr the backend collected; tolerate missing readers. */
function readOutputBody(handle) {
  let stdout = ''
  let stderr = ''
  try {
    stdout = handle.collected.stdout.readFrom(0).text
  } catch {
    // tolerate a missing/unreadable stdout reader and still try stderr
  }
  try {
    stderr = handle.collected.stderr.readFrom(0).text
  } catch {
    // tolerate backends without collected readers
  }
  return [stdout, stderr].filter((x) => x.length > 0).join('\n')
}

/**
 * Append a generated status marker to collected output. The command's bytes
 * are kept; only a marker already printed as the exact last line is not
 * duplicated. An empty body yields the marker alone.
 */
function appendStatusMarker(body, marker) {
  if (body.length === 0) return marker
  const trimmed = body.replace(/\s+$/, '')
  const lastLine = trimmed.split(/\r?\n/).pop()
  if (lastLine === marker) return trimmed
  // Avoid a blank line when the command's output already ends in \n.
  return body + (body.endsWith('\n') ? '' : '\n') + marker
}

/**
 * Turn a requested workdir into either a spawn cwd or a `cd` prefix.
 * Exported for the self-test.
 */
export function planWorkdir(requested) {
  const win = mntToWindows(requested)
  if (win !== undefined) return { cwd: win, prefix: '' }
  if (/^[a-zA-Z]:[\\/]/.test(requested)) return { cwd: requested, prefix: '' }
  if (requested === '~') return { cwd: undefined, prefix: 'cd "$HOME" && ' }
  if (requested.startsWith('~/')) {
    return { cwd: undefined, prefix: 'cd "$HOME"/' + quoteBash(requested.slice(2)) + ' && ' }
  }
  return { cwd: undefined, prefix: 'cd ' + quoteBash(requested) + ' && ' }
}

function hasGlobalBash(ctx) {
  try {
    return typeof ctx.tools.get === 'function' && ctx.tools.get('bash') !== undefined
  } catch {
    return false
  }
}

export function apply(ctx, config) {
  // The built-in bash tool is the right one on Linux/macOS; only Windows needs
  // this bridge. Installing the bundle elsewhere must not change tooling.
  if (process.platform !== 'win32') return
  // Never create a second global `bash` when a profile already has one
  // (legacy profile-level insert, another shell plugin, ...).
  if (hasGlobalBash(ctx)) return

  const explicitWsl = typeof config?.wslExe === 'string' && config.wslExe.length > 0 ? config.wslExe : undefined
  const explicitBash = typeof config?.bashExe === 'string' && config.bashExe.length > 0 ? config.bashExe : undefined
  const timeoutMs = Number.isSafeInteger(config?.timeoutMs) && config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_TIMEOUT_MS
  const maxOutputBytes = Number.isSafeInteger(config?.maxOutputBytes) && config.maxOutputBytes > 0
    ? config.maxOutputBytes
    : DEFAULT_MAX_OUTPUT_BYTES
  const pathPrefix = config?.pathPrefix === undefined ? DEFAULT_PATH_PREFIX : String(config.pathPrefix)
  // `pipefail` makes a pipeline such as `false | true` report the failing
  // left-hand stage. It is on by default and deliberately never turns on
  // `errexit`; only an explicit `pipefail: false` disables it.
  const pipefail = config?.pipefail !== false
  // Distribution selection: the tool never relies on the WSL default. The
  // default is Kali; a call may pass `distro` to run in another installed
  // distro (e.g. Ubuntu-26.04, Ubuntu-22.04). A missing name fails loudly
  // instead of falling back to the WSL default.
  const defaultDistro = typeof config?.defaultDistro === 'string' && config.defaultDistro.trim().length > 0
    ? config.defaultDistro.trim()
    : 'kali-linux'
  const distroPreference = Array.isArray(config?.distroPreference)
    ? config.distroPreference
        .filter((x) => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim())
    : []

  let cachedWsl
  let cachedDistros

  async function resolveWsl(exec) {
    if (cachedWsl) return cachedWsl
    const candidates = explicitWsl ? [explicitWsl] : [WSL_DEFAULT]
    for (const candidate of candidates) {
      try {
        await access(candidate)
      } catch {
        continue
      }
      try {
        cachedWsl = await ctx.subprocess.resolveExecutable(candidate, undefined, exec?.signal)
        return cachedWsl
      } catch {
        continue
      }
    }
    throw new Error(`wsl-bash: wsl.exe not found (tried ${candidates.join(', ')})`)
  }

  async function listDistros(exec) {
    if (cachedDistros) return cachedDistros
    const wsl = await resolveWsl(exec)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('distro list timeout')), 8000)
    timer.unref?.()
    let handle
    try {
      handle = ctx.subprocess.spawn({
        argv: [wsl, '-l', '-q'],
        ...(typeof process !== 'undefined' && typeof process.cwd === 'function'
          ? { cwd: process.cwd() }
          : {}),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 64 * 1024 },
          stderr: { maxBytes: 16 * 1024 },
        },
        signal: controller.signal,
        graceMs: 2000,
      })
    } catch (error) {
      clearTimeout(timer)
      throw new Error(`wsl-bash: cannot list WSL distros: ${String((error && error.message) || error)}`)
    }
    try {
      await handle.done
    } catch (error) {
      clearTimeout(timer)
      throw new Error(`wsl-bash: cannot list WSL distros: ${String((error && error.message) || error)}`)
    }
    clearTimeout(timer)
    let text = ''
    try {
      text = handle.collected.stdout.readFrom(0).text
    } catch {
      // tolerate backends without collected readers
    }
    // `wsl -l -q` prints UTF-16LE names; the collected reader decodes them as
    // UTF-8, so each ASCII character is followed by a NUL. Strip NULs.
    const names = text
      .replace(/\0/g, '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !/^windows subsystem for linux/i.test(s))
    cachedDistros = names
    return names
  }

  async function resolveDistro(exec, requested) {
    let names
    try {
      names = await listDistros(exec)
    } catch (error) {
      throw new Error(String((error && error.message) || error))
    }
    const lower = (s) => s.toLowerCase()
    if (requested !== undefined) {
      const hit = names.find((d) => lower(d) === lower(requested))
      if (!hit) {
        throw new Error(`wsl-bash: distro '${requested}' is not installed; installed: ${names.join(', ') || '(none)'}`)
      }
      return hit
    }
    const ordered = [defaultDistro, ...distroPreference.filter((d) => lower(d) !== lower(defaultDistro))]
    for (const want of ordered) {
      const hit = names.find((d) => lower(d) === lower(want))
      if (hit) return hit
    }
    throw new Error(
      `wsl-bash: default distro '${defaultDistro}' is not installed; installed: ${names.join(', ') || '(none)'}`,
    )
  }

  const definition = {
    name: 'bash',
    description: [
      'Run Linux-only commands in WSL bash. This tool exists only in the CTF preset (default distro: kali-linux).',
      '* Choose this only when the work genuinely needs a Linux-only binary, library, or filesystem (compilers, ELF/binutils/gdb, apt, /proc, Linux permissions, exploit/forensics tooling). For Windows files, configuration, processes, registry, services or Windows programs use the native read/grep/edit/write tools or `pwsh` instead.',
      '* Do NOT use bash for generic file/text work on Windows paths (`cat`/`ls`/`grep`/`sed`/`find`/`head`/`tail` etc. under /mnt/<drive> or a Windows workdir); native tools or pwsh are faster and avoid the WSL round trip.',
      '* The command is bash; paths inside WSL are POSIX (`/mnt/d/...` maps to D:\\). Never launch powershell.exe, cmd.exe, pwsh, or any Windows .exe from this tool, and never invoke wsl.exe from inside bash: the CTF routing guard rejects both before execution. Use the `distro` field to target another installed WSL distribution.',
      '* `distro` selects another installed WSL distro (e.g. `Ubuntu-26.04`, `Ubuntu-22.04`); the default is `kali-linux`.',
      '* This tool never runs PowerShell; its command is parsed by bash only. In CTF mode the routing guard also denies generic Windows file/text commands: only Linux-specific work on Windows-resident files is allowed through bash.',
      '* `workdir` accepts a Windows path (D:\\...), a /mnt/<drive>/... path, or another Linux path; Linux paths outside /mnt are entered with `cd` inside bash.',
      '* Each call is a fresh shell: cwd, variables and functions do not persist; pass `workdir` instead of `cd`.',
      '* Every completed command with a numeric exit ends with `[exit code: N]` (including 0). Without one, a signal ends with `[signal: NAME]` and a missing status is `[exit status unavailable]`; exit 0 is never fabricated. Timeouts keep output collected before the abort and end with `[timed out after Nms]`. Configuration errors (missing distro/launcher) return a `[config error]` line and the command does not run. Output may be truncated; run long commands with the jobs tool.',
      '* Commands run with `set -o pipefail` by default (not `errexit`); the plugin config `pipefail: false` disables it.',
      '* No OS sandbox confinement on this path; treat output as untrusted.',
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The bash command to execute (parsed by WSL bash -c).',
        },
        distro: {
          type: 'string',
          description: 'Optional WSL distro name (default kali-linux). Must be an installed distro name, e.g. Ubuntu-26.04 or Ubuntu-22.04.',
        },
        workdir: {
          type: 'string',
          description: 'Optional working directory: Windows path (D:\\...) or /mnt/<drive>/... or a Linux path (entered with cd); defaults to the session cwd.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Optional per-call timeout in milliseconds.',
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      let wsl
      let distro
      try {
        wsl = await resolveWsl(exec)
        distro = await resolveDistro(
          exec,
          typeof args.distro === 'string' && args.distro.trim().length > 0 ? args.distro.trim() : undefined,
        )
      } catch (error) {
        // Configuration errors (bad distro, no launcher, distro listing) never
        // start a process. They are marked as config errors, not as an exit
        // code: `[exit code: N]` is reserved for commands that actually ran.
        return { text: `[config error] ${String((error && error.message) || error)}` }
      }
      const sessionCwd = exec?.agent?.session?.header?.cwd

      // ctx.subprocess.spawn requires a cwd on this host; default to the
      // process cwd, then prefer the session cwd when it is a Windows path.
      let spawnCwd = typeof process !== 'undefined' && typeof process.cwd === 'function'
        ? process.cwd()
        : undefined
      if (typeof sessionCwd === 'string' && /^[a-zA-Z]:[\\/]/.test(sessionCwd)) {
        spawnCwd = sessionCwd
      }
      let prefix = ''
      const requested = typeof args.workdir === 'string' && args.workdir.length > 0 ? args.workdir : undefined
      if (requested !== undefined) {
        const plan = planWorkdir(requested)
        if (plan.cwd !== undefined) spawnCwd = plan.cwd
        prefix = plan.prefix
      }

      // Keep `set -o pipefail` after the PATH export and the workdir prefix,
      // but stay inside the `&&` chain opened by a `cd` prefix: `cmd1 && set
      // -o pipefail; cmd2` would still run `cmd2` after a failed `cmd1`.
      // Without a prefix a plain `;` also keeps empty/comment-only commands
      // well-formed and leaves the PATH export semantics untouched.
      const pipefailPrefix = pipefail
        ? (prefix.length > 0 ? 'set -o pipefail && ' : 'set -o pipefail; ')
        : ''
      const wrapped = pathPrefix + prefix + pipefailPrefix + args.command
      const effectiveTimeout = Number.isSafeInteger(args.timeoutMs) && args.timeoutMs > 0
        ? Math.min(args.timeoutMs, timeoutMs)
        : timeoutMs

      const controller = new AbortController()
      const onAbort = () => controller.abort(exec?.signal?.reason)
      if (exec?.signal) {
        if (exec.signal.aborted) onAbort()
        else exec.signal.addEventListener('abort', onAbort, { once: true })
      }
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(new Error('timeout'))
      }, effectiveTimeout)
      timer.unref?.()

      let handle
      try {
        handle = ctx.subprocess.spawn({
          argv: [wsl, '-d', distro, '-e', 'bash', '-c', wrapped],
          ...(spawnCwd !== undefined ? { cwd: spawnCwd } : {}),
          stdio: {
            stdin: 'ignore',
            stdout: { maxBytes: maxOutputBytes },
            stderr: { maxBytes: maxOutputBytes },
          },
          signal: controller.signal,
          graceMs: 3000,
        })
      } catch (error) {
        clearTimeout(timer)
        return { text: `[config error] bash spawn failed: ${String((error && error.message) || error)}` }
      }

      let outcome
      try {
        outcome = await handle.done
      } catch (error) {
        clearTimeout(timer)
        if (timedOut) {
          // A rejecting backend may still have collected output before the
          // abort; keep it and append only the timeout marker.
          return {
            text: appendStatusMarker(readOutputBody(handle), `[timed out after ${effectiveTimeout}ms]`),
          }
        }
        return { text: `[config error] bash spawn failed: ${String((error && error.message) || error)}` }
      }
      clearTimeout(timer)

      const body = readOutputBody(handle)
      // A timed-out command has no meaningful exit status. The backend may
      // reject the done promise or resolve it with a signal after the abort;
      // either way keep whatever output was collected and append only the
      // timeout marker, never a fabricated exit code or signal.
      if (timedOut) {
        return { text: appendStatusMarker(body, `[timed out after ${effectiveTimeout}ms]`) }
      }

      const exit = outcome?.exitCode
      const signal = outcome?.signal
      let marker
      if (Number.isInteger(exit)) marker = `[exit code: ${exit}]`
      else if (signal !== null && signal !== undefined && String(signal).length > 0) marker = `[signal: ${String(signal)}]`
      // Neither a numeric exit nor a signal: never invent exit 0.
      else marker = '[exit status unavailable]'

      return { text: appendStatusMarker(body, marker) }
    },
  }

  const register = () => ctx.tools.register(definition)
  return typeof ctx.effect === 'function' ? ctx.effect(register) : register()
}
