/** Execution seam: turn a {side, binary, argv} into one managed process. */

import { envPairs, isWindowsPath, toPosix } from './lib.mjs'

const WSL_DEFAULT = 'C:\\Windows\\System32\\wsl.exe'
const DEFAULT_TIMEOUT_MS = 120000
const DEFAULT_MAX_OUTPUT_BYTES = 65536

/**
 * Create the runner used by every tool definition.
 *
 * @param {object} options
 * @param {(spec: object) => object} options.spawn  ctx.subprocess.spawn-compatible
 * @param {object} [options.config]                 plugin config
 */
export function createRunner({ spawn, config }) {
  if (typeof spawn !== 'function') throw new Error('createRunner: spawn is required')
  const wslExe = typeof config?.wslExe === 'string' && config.wslExe.length > 0
    ? config.wslExe
    : WSL_DEFAULT
  const defaultMaxOutputBytes = Number.isSafeInteger(config?.maxOutputBytes) && config.maxOutputBytes > 0
    ? config.maxOutputBytes
    : DEFAULT_MAX_OUTPUT_BYTES

  function launchSpec({ side, binary, argv, cwd, env }) {
    const workdir = typeof cwd === 'string' && cwd.length > 0 ? cwd : process.cwd()
    if (side === 'wsl') {
      const posixCwd = toPosix(workdir)
      return {
        argv: [wslExe, '--cd', posixCwd, '-e', '/usr/bin/env', ...envPairs(env), binary, ...argv],
        cwd: isWindowsPath(workdir) ? workdir : process.cwd(),
      }
    }
    if (side === 'win') {
      return { argv: [binary, ...argv], cwd: workdir }
    }
    throw new Error(`unknown tool side: ${side}`)
  }

  async function run({ side, binary, argv, cwd, env, timeoutMs, signal, maxOutputBytes, broker, exec }) {
    if (side === 'wsl' && broker && typeof broker.run === 'function') {
      const viaBroker = await broker.run({ exec, binary, argv, cwd, env, timeoutMs, signal })
      if (viaBroker !== undefined) return viaBroker
    }
    const limit = Number.isSafeInteger(maxOutputBytes) && maxOutputBytes > 0
      ? maxOutputBytes
      : defaultMaxOutputBytes
    const timeout = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_TIMEOUT_MS

    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort(signal?.reason)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('timeout'))
    }, timeout)
    timer.unref?.()

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }

    let spec
    try {
      spec = launchSpec({ side, binary, argv, cwd, env })
    } catch (error) {
      cleanup()
      return { text: `launch failed: ${errorMessage(error)}`, exitCode: null, timedOut: false }
    }

    let handle
    try {
      handle = spawn({
        argv: spec.argv,
        cwd: spec.cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: limit },
          stderr: { maxBytes: limit },
        },
        signal: controller.signal,
        graceMs: 3000,
      })
    } catch (error) {
      cleanup()
      return { text: `spawn failed: ${errorMessage(error)}`, exitCode: null, timedOut: false }
    }

    let outcome
    try {
      outcome = await handle.done
    } catch (error) {
      cleanup()
      const text = timedOut
        ? `[timed out after ${timeout}ms]`
        : `spawn failed: ${errorMessage(error)}`
      return { text, exitCode: null, timedOut }
    }
    cleanup()

    let stdout = ''
    let stderr = ''
    try {
      stdout = handle.collected?.stdout?.readFrom?.(0)?.text ?? ''
      stderr = handle.collected?.stderr?.readFrom?.(0)?.text ?? ''
    } catch {
      // tolerate backends without collected readers
    }
    const body = [stdout, stderr].filter((x) => x.length > 0).join('\n')
    const exit = outcome?.exitCode
    const suffix = typeof exit === 'number' && exit !== 0 ? `[exit code: ${exit}]` : ''
    const text = [body, suffix].filter((x) => x.length > 0).join('\n') || `[exit code: ${exit ?? 0}]`
    return { text, exitCode: typeof exit === 'number' ? exit : null, timedOut }
  }

  return { run, launchSpec }
}

function errorMessage(error) {
  return String((error && error.message) || error)
}
