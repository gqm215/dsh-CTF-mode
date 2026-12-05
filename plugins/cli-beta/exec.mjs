/** Executor: launch -> sandbox confine -> spawn -> bounded result. */

import { buildLaunch } from './launcher.mjs'

const DEFAULT_TIMEOUT_MS = 120000
const DEFAULT_MAX_OUTPUT_BYTES = 65536

export function createExecutor({ spawn, sandbox, sandboxPolicy, config = {} }) {
  if (typeof spawn !== 'function') throw new Error('createExecutor: spawn is required')

  async function run({ spec, argv, cwd, env, timeoutMs, signal, agent }) {
    const launch = buildLaunch({ ...spec, argv: argv ?? spec.argv ?? [] }, { cwd, env, config })
    let finalArgv = launch.argv
    let enforcement = 'none'
    let sandboxError = null

    if (sandbox && sandboxPolicy) {
      try {
        const policy = sandboxPolicy.resolve({ agent })
        const confined = await sandbox.confine(launch.argv, policy, signal)
        finalArgv = confined.argv
        enforcement = confined.enforcement ?? 'partial'
      } catch (error) {
        sandboxError = String((error && error.message) || error)
      }
    }

    const timeout = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
    const maxOutputBytes = Number.isSafeInteger(config.maxOutputBytes) && config.maxOutputBytes > 0
      ? config.maxOutputBytes
      : DEFAULT_MAX_OUTPUT_BYTES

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

    let handle
    try {
      handle = spawn({
        argv: finalArgv,
        cwd: launch.cwd,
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
      signal?.removeEventListener?.('abort', onAbort)
      return { stdout: '', stderr: `spawn failed: ${String(error?.message || error)}`, exitCode: null, timedOut: false, sandbox: enforcement, sandboxError }
    }

    let outcome
    try {
      outcome = await handle.done
    } catch (error) {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      return {
        stdout: '',
        stderr: timedOut ? `[timed out after ${timeout}ms]` : `spawn failed: ${String(error?.message || error)}`,
        exitCode: null,
        timedOut,
        sandbox: enforcement,
        sandboxError,
      }
    }
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)

    let stdout = ''
    let stderr = ''
    try {
      stdout = handle.collected?.stdout?.readFrom?.(0)?.text ?? ''
      stderr = handle.collected?.stderr?.readFrom?.(0)?.text ?? ''
    } catch {
      // tolerate backends without collected readers
    }

    return { stdout, stderr, exitCode: outcome?.exitCode ?? null, timedOut, sandbox: enforcement, sandboxError }
  }

  return { run }
}
