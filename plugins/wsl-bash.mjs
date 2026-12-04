/**
 * wsl-bash — a host-plane `bash` tool that runs commands in WSL Ubuntu.
 *
 * Why this ships with the CTF bundle: on Windows the host's single `ctx.shell`
 * executor is PowerShell, so mounting the built-in `dsh-tool-bash` would
 * register a tool named `bash` whose command string is parsed by PowerShell.
 * This plugin bypasses `ctx.shell` and spawns `wsl.exe -e bash -c <command>`
 * directly, so the command string is parsed by exactly one interpreter (bash).
 * The built-in `pwsh` tool keeps the Windows-native path; neither tool calls
 * the other.
 *
 * The row is idempotent: if any other plugin already registered a global
 * `bash` tool, this plugin registers nothing (it never shadows or duplicates
 * an existing shell). On non-Windows hosts it is a no-op, so the built-in
 * bash tool remains the one in charge.
 *
 * Contract:
 *   - command: bash command string, executed by WSL bash (`bash -c`).
 *   - workdir: optional. A Windows path (D:\...) becomes the spawned process
 *     cwd and WSL translates it to /mnt/d/...; a /mnt/<drive>/... path is
 *     translated back to <drive>:\... for the spawn; any other Linux path
 *     (/home/..., ~/...) is entered with `cd` inside bash.
 *   - Non-zero exit is reported in the result text as `[exit code: N]`,
 *     matching the DSH bash tool convention; it is not thrown as an error.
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

  let cached

  async function resolveLauncher(exec) {
    if (cached) return cached
    const candidates = []
    if (explicitWsl) candidates.push({ argv0: explicitWsl, prefix: ['-e', 'bash'] })
    if (explicitBash) candidates.push({ argv0: explicitBash, prefix: [] })
    if (!explicitWsl && !explicitBash) {
      candidates.push({ argv0: WSL_DEFAULT, prefix: ['-e', 'bash'] })
      candidates.push({ argv0: BASH_DEFAULT, prefix: [] })
    }
    for (const c of candidates) {
      try {
        await access(c.argv0)
      } catch {
        continue
      }
      try {
        cached = {
          argv0: await ctx.subprocess.resolveExecutable(c.argv0, undefined, exec?.signal),
          prefix: c.prefix,
        }
        return cached
      } catch {
        continue
      }
    }
    throw new Error(
      `wsl-bash: no WSL launcher found (tried ${candidates.map((c) => c.argv0).join(', ')})`,
    )
  }

  const definition = {
    name: 'bash',
    description: [
      'Run commands in a Linux bash shell (WSL Ubuntu).',
      '* Commands are parsed by bash only (spawned as `wsl.exe -e bash -c`); PowerShell never parses this string.',
      '* Paths inside this shell are POSIX: the workspace `D:\\...` is `/mnt/d/...`, and Linux tools are on PATH.',
      '* For Windows-native work (`D:\\...` paths, PE binaries, Windows-only tools) use the `pwsh` tool instead. Never wrap one shell in the other.',
      '* `workdir` accepts a Windows path (D:\\...), a /mnt/<drive>/... path, or another Linux path; Linux paths outside /mnt are entered with `cd` inside bash.',
      '* Each call is a fresh shell: cwd, variables and functions do not persist; pass `workdir` instead of `cd`.',
      '* Non-zero exit is reported as `[exit code: N]`. Output may be truncated; run long commands with the jobs tool.',
      '* No OS sandbox confinement on this path; treat output as untrusted.',
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The bash command to execute (parsed by WSL bash -c).',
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
      const launcher = await resolveLauncher(exec)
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

      const wrapped = pathPrefix + prefix + args.command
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
          argv: [launcher.argv0, ...launcher.prefix, '-c', wrapped],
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
        return { text: `bash spawn failed: ${String((error && error.message) || error)}` }
      }

      let outcome
      try {
        outcome = await handle.done
      } catch (error) {
        clearTimeout(timer)
        const msg = timedOut
          ? `[timed out after ${effectiveTimeout}ms]`
          : `bash spawn failed: ${String((error && error.message) || error)}`
        return { text: msg }
      }
      clearTimeout(timer)

      let stdout = ''
      let stderr = ''
      try {
        stdout = handle.collected.stdout.readFrom(0).text
        stderr = handle.collected.stderr.readFrom(0).text
      } catch {
        // tolerate backends without collected readers
      }
      const body = [stdout, stderr].filter((x) => x.length > 0).join('\n')
      const exit = outcome?.exitCode
      const suffix = typeof exit === 'number' && exit !== 0 ? `[exit code: ${exit}]` : ''
      const text = [body, suffix].filter((x) => x.length > 0).join('\n') || `[exit code: ${exit ?? 0}]`
      return { text }
    },
  }

  const register = () => ctx.tools.register(definition)
  return typeof ctx.effect === 'function' ? ctx.effect(register) : register()
}
