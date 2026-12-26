/**
 * script.mjs — the `run_script` orchestration layer.
 *
 * Validates model arguments against the declared schema, writes `code` to a
 * private mkdtemp script file (never into a command string), asks runtime.mjs
 * to plan and execute it, maps the transport facts through the ToolResult
 * contract (result.mjs), and always removes the temp script directory.
 *
 * Positional arguments:
 *   bash       script.sh ARG...          -> $1, $2, ...
 *   python     script.py ARG...          -> sys.argv[1], ...
 *   powershell script.ps1 ARG...         -> param(...) / $args
 *
 * `planScriptInvocation` is re-exported here so tests and integrations can
 * import the pure planner from the script module directly.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { makeToolResult } from './result.mjs'
import {
  DEFAULT_DISTRO,
  DEFAULT_GRACE_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_SPILL_MAX_BYTES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_WSL_EXE,
  SUPPORTED_LANGUAGES,
  createProcessRunner,
  planScriptInvocation,
  scriptExtension,
} from './runtime.mjs'

export { planScriptInvocation, createProcessRunner, SUPPORTED_LANGUAGES } from './runtime.mjs'

const TEMP_PREFIX = 'dsh-run-script-'
const ALLOWED_ARGUMENT_KEYS = Object.freeze(['language', 'code', 'args', 'workdir', 'stdin', 'timeoutMs', 'env'])

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function messageOf(error) {
  return String((error && error.message) || error)
}

/**
 * Normalise plugin configuration (untrusted user YAML) into concrete runtime
 * settings. Invalid values fall back to defaults instead of breaking plugin
 * registration.
 */
export function normalizeScriptConfig(config) {
  const raw = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  return {
    distro: nonEmpty(raw.distro) ?? DEFAULT_DISTRO,
    wslExe: nonEmpty(raw.wslExe) ?? DEFAULT_WSL_EXE,
    timeoutMs: positiveInt(raw.timeoutMs) ?? DEFAULT_TIMEOUT_MS,
    maxOutputBytes: positiveInt(raw.maxOutputBytes) ?? DEFAULT_MAX_OUTPUT_BYTES,
    spillMaxBytes: positiveInt(raw.spillMaxBytes) ?? DEFAULT_SPILL_MAX_BYTES,
    graceMs: positiveInt(raw.graceMs) ?? DEFAULT_GRACE_MS,
    // Test hook / advanced knob: extra wait after graceMs before a hard stop
    // when a provider never settles `done`.
    hardStopSlackMs: positiveInt(raw.hardStopSlackMs),
    // undefined lets the ToolResult contract apply its own default (8000).
    maxChars: positiveInt(raw.maxChars),
    bashPath: nonEmpty(raw.bashPath),
    pythonPath: nonEmpty(raw.pythonPath),
    pwshPath: nonEmpty(raw.pwshPath),
    validateDistro: raw.validateDistro !== false,
  }
}

/**
 * Validate raw tool arguments. Returns either `{ ok: true, value }` with
 * normalised fields or `{ ok: false, error }` with a human-readable reason.
 * The declared JSON schema is the first line of defence; this repeats the
 * checks so direct execute() calls and schema-drifted hosts still fail closed.
 */
export function validateScriptArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'arguments must be a JSON object' }
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ARGUMENT_KEYS.includes(key)) {
      return { ok: false, error: `unknown argument ${JSON.stringify(key)}` }
    }
  }
  if (!SUPPORTED_LANGUAGES.includes(raw.language)) {
    return { ok: false, error: `language must be one of ${SUPPORTED_LANGUAGES.join(', ')}` }
  }
  if (typeof raw.code !== 'string') {
    return { ok: false, error: 'code must be a string' }
  }
  if (raw.code.includes('\0')) {
    return { ok: false, error: 'code must not contain NUL characters' }
  }

  let args = []
  if (raw.args !== undefined) {
    if (!Array.isArray(raw.args)) {
      return { ok: false, error: 'args must be an array of strings' }
    }
    for (let index = 0; index < raw.args.length; index += 1) {
      const entry = raw.args[index]
      if (typeof entry !== 'string') {
        return { ok: false, error: `args[${index}] must be a string` }
      }
      if (entry.includes('\0')) {
        return { ok: false, error: `args[${index}] must not contain NUL characters` }
      }
    }
    args = raw.args.slice()
  }

  let workdir
  if (raw.workdir !== undefined) {
    if (typeof raw.workdir !== 'string') {
      return { ok: false, error: 'workdir must be a string' }
    }
    if (raw.workdir.includes('\0')) {
      return { ok: false, error: 'workdir must not contain NUL characters' }
    }
    if (raw.workdir.length > 0) workdir = raw.workdir
  }

  let stdin
  if (raw.stdin !== undefined) {
    if (typeof raw.stdin !== 'string') {
      return { ok: false, error: 'stdin must be a string' }
    }
    stdin = raw.stdin
  }

  let timeoutMs
  if (raw.timeoutMs !== undefined) {
    if (!Number.isSafeInteger(raw.timeoutMs) || raw.timeoutMs <= 0) {
      return { ok: false, error: 'timeoutMs must be a positive integer' }
    }
    timeoutMs = raw.timeoutMs
  }

  let env
  if (raw.env !== undefined) {
    if (raw.env === null || typeof raw.env !== 'object' || Array.isArray(raw.env)) {
      return { ok: false, error: 'env must be an object mapping names to string values' }
    }
    const entries = []
    for (const [key, value] of Object.entries(raw.env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        return { ok: false, error: `env name ${JSON.stringify(key)} is invalid` }
      }
      if (typeof value !== 'string') {
        return { ok: false, error: `env.${key} must be a string` }
      }
      if (value.includes('\0')) {
        return { ok: false, error: `env.${key} must not contain NUL characters` }
      }
      entries.push([key, value])
    }
    // Object.fromEntries defines own data properties, so a JSON key such as
    // "__proto__" cannot mutate a prototype here.
    env = Object.fromEntries(entries)
  }

  return { ok: true, value: { language: raw.language, code: raw.code, args, workdir, stdin, timeoutMs, env } }
}

/**
 * Build the run_script executor over a `ctx.subprocess.spawn`-shaped function.
 *
 * @param {object} deps
 * @param {(spec: object) => object} deps.spawn
 * @param {object} [deps.config] plugin config (raw YAML object)
 */
export function createScriptRunner({ spawn, config = {} } = {}) {
  const settings = normalizeScriptConfig(config)
  const processRunner = createProcessRunner({ spawn, config: settings })
  const homeDir = homedir()

  async function run(rawArgs, exec = {}) {
    const startedAt = performance.now()
    const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt))

    const configError = (detail) => {
      const message = `run_script: ${detail}`
      return makeToolResult({
        transportOk: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        cancelled: false,
        timeoutMs: null,
        stdout: '',
        stderr: message,
        durationMs: elapsed(),
        executionDomain: null,
        spillRef: null,
        maxChars: settings.maxChars,
      })
    }

    const validated = validateScriptArgs(rawArgs)
    if (!validated.ok) {
      return configError(`invalid arguments: ${validated.error}`)
    }
    const { language, code, args, workdir, stdin, timeoutMs, env } = validated.value

    let tempDir
    try {
      tempDir = await mkdtemp(path.join(tmpdir(), TEMP_PREFIX))
      const scriptPath = path.join(tempDir, `script${scriptExtension(language)}`)
      // mode 0600 + exclusive create: the script is private to this call and
      // cannot collide with a pre-planted file in the fresh mkdtemp directory.
      await writeFile(scriptPath, code, { encoding: 'utf8', flag: 'wx', mode: 0o600 })

      let invocation
      try {
        invocation = planScriptInvocation({
          language,
          scriptPath,
          args,
          workdir,
          sessionCwd: exec?.agent?.session?.header?.cwd,
          hostCwd: typeof process.cwd === 'function' ? process.cwd() : undefined,
          platform: process.platform,
          distro: settings.distro,
          wslExe: settings.wslExe,
          env,
          interpreters: {
            bash: settings.bashPath,
            python: settings.pythonPath,
            powershell: settings.pwshPath,
          },
          homeDir,
        })
      } catch (error) {
        return configError(`cannot plan ${language} invocation: ${messageOf(error)}`)
      }

      const effectiveTimeoutMs = timeoutMs === undefined ? settings.timeoutMs : Math.min(timeoutMs, settings.timeoutMs)
      const outcome = await processRunner.execute(invocation, {
        stdin,
        timeoutMs: effectiveTimeoutMs,
        signal: exec?.signal,
      })

      return makeToolResult({
        transportOk: outcome.transportOk,
        exitCode: outcome.exitCode,
        signal: outcome.signal,
        timedOut: outcome.timedOut,
        cancelled: outcome.cancelled === true,
        timeoutMs: outcome.timeoutMs,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        durationMs: elapsed(),
        executionDomain: outcome.executionDomain,
        spillRef: outcome.spillRef,
        maxChars: settings.maxChars,
      })
    } catch (error) {
      return configError(`unexpected failure: ${messageOf(error)}`)
    } finally {
      if (tempDir !== undefined) {
        try {
          await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
        } catch {
          // Cleanup cannot change the result; the OS temp cleaner is the fallback.
        }
      }
    }
  }

  return { run, settings }
}

/**
 * Convenience one-shot adapter for callers that do not need a reusable runner.
 * @param {{spawn: (spec: object) => object, config?: object, args: object, exec?: object}} deps
 */
export async function runScript({ spawn, config = {}, args, exec = {} }) {
  return createScriptRunner({ spawn, config }).run(args, exec)
}
