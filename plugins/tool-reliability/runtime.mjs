/**
 * runtime.mjs — execution planning and process runtime for the run_script tool.
 *
 * Two responsibilities:
 *
 *   1. `planScriptInvocation()` is a pure planner. It turns a validated
 *      language / script path / argument vector into the exact argv and cwd
 *      handed to the subprocess seam. No code is ever passed through a shell
 *      or a quoted command string: the script lives in its own temp file and
 *      is named as a plain argv element.
 *         - Linux/macOS: local `bash`, `python3`, or `pwsh` run the file.
 *         - Windows bash/python: `wsl.exe -d <distro> --cd <posix> -e <interp>`
 *           runs the script *inside* the WSL distro. The temp file is created
 *           by the host on its own temp drive and addressed through /mnt/<drive>.
 *         - Windows powershell: `pwsh -NoProfile -NonInteractive -File`.
 *
 *   2. `createProcessRunner()` owns the managed process lifecycle: bounded
 *      output collection with full-stream spill, a caller timeout, external
 *      cancellation, an optional WSL distro pre-flight, and complete-output
 *      spill for display-budget truncation. It returns plain transport facts;
 *      script.mjs maps them through the ToolResult contract.
 *
 * No sandbox confinement (same as the host subprocess seam); treat output as
 * untrusted data.
 */

import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

export const SUPPORTED_LANGUAGES = Object.freeze(['bash', 'python', 'powershell'])

export const DEFAULT_DISTRO = 'kali-linux'
export const DEFAULT_WSL_EXE = 'C:\\Windows\\System32\\wsl.exe'
export const DEFAULT_TIMEOUT_MS = 120000
export const DEFAULT_MAX_OUTPUT_BYTES = 65536
export const DEFAULT_SPILL_MAX_BYTES = 32 * 1024 * 1024
export const DEFAULT_GRACE_MS = 3000
/** Mirrors the ToolResult contract's default display budget (stdout+stderr). */
export const DEFAULT_MAX_CHARS = 8000

/** Extra grace beyond the provider's graceMs before we force a hard stop. */
const HARD_STOP_SLACK_MS = 3000
/** Cap for the one-time `wsl.exe -l -q` distro listing. */
const WSL_LIST_TIMEOUT_MS = 15000
/** Prefix for the per-runner private mkdtemp directory holding plugin spill files. */
const OWN_SPILL_DIR_PREFIX = 'dsh-run-script-spills-'

/** Extension (with dot) for the temp script file of each language. */
export function scriptExtension(language) {
  switch (language) {
    case 'bash':
      return '.sh'
    case 'python':
      return '.py'
    case 'powershell':
      return '.ps1'
    default:
      return '.txt'
  }
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function messageOf(error) {
  return String((error && error.message) || error)
}

function assertNoNul(value, label) {
  if (typeof value === 'string' && value.includes('\0')) {
    throw new TypeError(`${label} must not contain NUL`)
  }
}

function assertStringArray(value, label) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new TypeError(`${label} must be an array of strings`)
  }
  value.forEach((entry, index) => assertNoNul(entry, `${label}[${index}]`))
}

/**
 * Translate a Windows drive path into its default WSL mount path.
 * `C:\Users\x` -> `/mnt/c/Users/x`; POSIX paths are returned unchanged (with
 * backslashes normalised). Pure; exported for tests.
 */
export function windowsPathToWslPath(input) {
  if (typeof input !== 'string' || input.length === 0) return input
  if (input.startsWith('/')) return input
  const drive = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(input)
  if (drive) {
    const rest = (drive[2] ?? '').replace(/\\/g, '/')
    return `/mnt/${drive[1].toLowerCase()}/${rest}`
  }
  // \\wsl$\<distro>\... and \\wsl.localhost\<distro>\... are already Linux paths.
  const wslUnc = /^\\\\(?:wsl\$|wsl\.localhost)\\[^\\]+\\(.*)$/i.exec(input)
  if (wslUnc) return '/' + wslUnc[1].replace(/\\/g, '/')
  return input.replace(/\\/g, '/')
}

/**
 * Translate `/mnt/<drive>/...` back to a Windows drive path. Returns undefined
 * for paths that are not on an automounted drive. Pure; exported for tests.
 */
export function wslPathToWindows(input) {
  if (typeof input !== 'string') return undefined
  const match = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(input)
  if (!match) return undefined
  const rest = (match[2] ?? '').replace(/\//g, '\\')
  return `${match[1].toUpperCase()}:\\${rest}`
}

/**
 * Validate environment entries and render them as `KEY=VALUE` argv entries.
 * Used for the WSL `/usr/bin/env` prefix; the same validation runs before any
 * native env override reaches the subprocess seam. Pure; exported for tests.
 */
export function envPairs(env) {
  if (env === undefined || env === null) return []
  if (typeof env !== 'object' || Array.isArray(env)) {
    throw new TypeError('env must be an object mapping names to string values')
  }
  const pairs = []
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new TypeError(`invalid environment variable name: ${JSON.stringify(key)}`)
    }
    if (typeof value !== 'string') {
      throw new TypeError(`environment variable ${key} must be a string`)
    }
    if (value.includes('\0')) {
      throw new TypeError(`environment variable ${key} must not contain NUL`)
    }
    pairs.push(`${key}=${value}`)
  }
  return pairs
}

function expandTilde(input, home, pathApi) {
  if (input === '~') return home
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    // Join with the target platform's semantics: the planner is pure and may
    // be asked to plan a Linux invocation while running under Windows node.
    return home ? pathApi.join(home, input.slice(2)) : input
  }
  return input
}

/** Resolve the working directory for a native POSIX or Windows interpreter. */
function resolveNativeWorkdir(requested, hostCwd, platform, home) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  let value = requested
  if (platform === 'win32') {
    // Accept a WSL-style /mnt/<drive>/... spelling from a Windows caller.
    const fromWsl = wslPathToWindows(value)
    if (fromWsl !== undefined) value = fromWsl
  }
  value = expandTilde(value, home, pathApi)
  return pathApi.resolve(hostCwd, value)
}

/**
 * Resolve the Linux working directory handed to `wsl.exe --cd`. Windows drive
 * paths become /mnt/<drive>/..., POSIX paths pass through, and relative
 * spellings resolve against the host cwd before translation.
 */
function resolveWslWorkdir(requested, hostCwd) {
  if (requested === '~' || requested.startsWith('~/')) return requested
  if (requested.startsWith('~\\')) return '~/' + requested.slice(2).replace(/\\/g, '/')
  if (requested.startsWith('/')) return requested.replace(/\\/g, '/')
  if (/^[A-Za-z]:[\\/]/.test(requested) || /^\\\\/.test(requested)) {
    return windowsPathToWslPath(requested)
  }
  if (/^[A-Za-z]:[\\/]/.test(hostCwd) || /^\\\\/.test(hostCwd)) {
    return windowsPathToWslPath(path.win32.resolve(hostCwd, requested))
  }
  return path.posix.resolve(windowsPathToWslPath(hostCwd || '/'), requested)
}

function interpreterFor(language, interpreters = {}) {
  if (language === 'bash') return nonEmptyString(interpreters.bash) ?? 'bash'
  if (language === 'python') return nonEmptyString(interpreters.python) ?? 'python3'
  if (language === 'powershell') return nonEmptyString(interpreters.powershell) ?? 'pwsh'
  throw new TypeError(`unsupported language: ${JSON.stringify(language)}`)
}

/**
 * Pure planner for one script execution.
 *
 * @param {object} options
 * @param {'bash'|'python'|'powershell'} options.language
 * @param {string} options.scriptPath Host path of the written temp script.
 * @param {string[]} [options.args] Positional arguments passed after the script.
 * @param {string} [options.workdir] Explicit working directory request.
 * @param {string} [options.sessionCwd] Session cwd fallback.
 * @param {string} [options.hostCwd] Host process cwd fallback.
 * @param {NodeJS.Platform} [options.platform] Defaults to process.platform.
 * @param {string} [options.distro] WSL distro (Windows bash/python only).
 * @param {string} [options.wslExe] wsl.exe path override.
 * @param {Record<string,string>} [options.env] Per-call environment entries.
 * @param {{bash?:string, python?:string, powershell?:string}} [options.interpreters]
 * @param {string} [options.homeDir] Home directory for `~` expansion.
 * @returns {{
 *   language: string, platform: string, transport: 'posix'|'win32'|'wsl',
 *   executionDomain: string, interpreter: string, argv: string[], cwd: string,
 *   scriptPath: string, args: string[], workdir: string, env?: Record<string,string>
 * }}
 */
export function planScriptInvocation(options) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('planScriptInvocation: options object is required')
  }
  const {
    language,
    scriptPath,
    args = [],
    workdir,
    sessionCwd,
    hostCwd = typeof process.cwd === 'function' ? process.cwd() : undefined,
    platform = process.platform,
    distro,
    wslExe,
    env,
    interpreters = {},
    homeDir = homedir(),
  } = options

  if (!SUPPORTED_LANGUAGES.includes(language)) {
    throw new TypeError(`planScriptInvocation: unsupported language ${JSON.stringify(language)}`)
  }
  if (typeof scriptPath !== 'string' || scriptPath.length === 0) {
    throw new TypeError('planScriptInvocation: scriptPath must be a non-empty string')
  }
  assertNoNul(scriptPath, 'scriptPath')
  if (typeof hostCwd !== 'string' || hostCwd.length === 0) {
    throw new TypeError('planScriptInvocation: hostCwd must be a non-empty string')
  }
  assertNoNul(hostCwd, 'hostCwd')
  assertStringArray(args, 'args')
  if (workdir !== undefined && typeof workdir !== 'string') {
    throw new TypeError('planScriptInvocation: workdir must be a string')
  }
  if (sessionCwd !== undefined && typeof sessionCwd !== 'string') {
    throw new TypeError('planScriptInvocation: sessionCwd must be a string')
  }
  const explicitWorkdir = nonEmptyString(workdir)
  const fallbackWorkdir = nonEmptyString(sessionCwd)
  const requested = explicitWorkdir ?? fallbackWorkdir ?? hostCwd
  assertNoNul(requested, 'workdir')

  const interpreter = interpreterFor(language, interpreters)
  assertNoNul(interpreter, 'interpreter')

  // Env entries are validated even for WSL where they travel as argv.
  const envList = envPairs(env)
  const nativeEnv = envList.length > 0 ? Object.fromEntries(envList.map((pair) => {
    const at = pair.indexOf('=')
    return [pair.slice(0, at), pair.slice(at + 1)]
  })) : undefined

  if (platform === 'win32' && language !== 'powershell') {
    // --- WSL bridge for bash/python on a Windows host ---------------------
    const selectedDistro = nonEmptyString(distro) ?? DEFAULT_DISTRO
    assertNoNul(selectedDistro, 'distro')
    const exe = nonEmptyString(wslExe) ?? DEFAULT_WSL_EXE
    assertNoNul(exe, 'wslExe')
    const posixScriptPath = windowsPathToWslPath(scriptPath)
    const posixWorkdir = resolveWslWorkdir(requested, hostCwd)
    const argv = [exe, '-d', selectedDistro, '--cd', posixWorkdir, '-e']
    if (envList.length > 0) argv.push('/usr/bin/env', ...envList)
    argv.push(interpreter, posixScriptPath, ...args)
    return {
      language,
      platform,
      transport: 'wsl',
      executionDomain: `wsl:${selectedDistro}`,
      interpreter,
      argv,
      cwd: hostCwd,
      scriptPath: posixScriptPath,
      args: [...args],
      workdir: posixWorkdir,
      distro: selectedDistro,
      wslExe: exe,
    }
  }

  if (platform === 'win32') {
    // --- Native Windows PowerShell ---------------------------------------
    const resolvedCwd = resolveNativeWorkdir(requested, hostCwd, platform, homeDir)
    const argv = [interpreter, '-NoProfile', '-NonInteractive', '-File', scriptPath, ...args]
    return {
      language,
      platform,
      transport: 'win32',
      executionDomain: 'windows',
      interpreter,
      argv,
      cwd: resolvedCwd,
      scriptPath,
      args: [...args],
      workdir: resolvedCwd,
      ...(nativeEnv !== undefined ? { env: nativeEnv } : {}),
    }
  }

  // --- Native POSIX --------------------------------------------------------
  const resolvedCwd = resolveNativeWorkdir(requested, hostCwd, platform, homeDir)
  const argv = language === 'powershell'
    ? [interpreter, '-NoProfile', '-NonInteractive', '-File', scriptPath, ...args]
    : [interpreter, scriptPath, ...args]
  return {
    language,
    platform,
    transport: 'posix',
    executionDomain: platform === 'linux' ? 'linux' : platform,
    interpreter,
    argv,
    cwd: resolvedCwd,
    scriptPath,
    args: [...args],
    workdir: resolvedCwd,
    ...(nativeEnv !== undefined ? { env: nativeEnv } : {}),
  }
}

function readCollectedText(handle, stream) {
  try {
    const reader = handle && handle.collected && handle.collected[stream]
    if (!reader || typeof reader.readFrom !== 'function') return ''
    const read = reader.readFrom(0)
    return typeof read?.text === 'string' ? read.text : ''
  } catch {
    return ''
  }
}

function readCollected(handle, stream) {
  try {
    const reader = handle && handle.collected && handle.collected[stream]
    if (!reader || typeof reader.readFrom !== 'function') {
      return { text: '', lossy: false, spillPath: undefined }
    }
    const read = reader.readFrom(0)
    return {
      text: typeof read?.text === 'string' ? read.text : '',
      lossy: read?.lossy === true,
      spillPath: typeof read?.spillPath === 'string' && read.spillPath.length > 0 ? read.spillPath : undefined,
    }
  } catch {
    return { text: '', lossy: false, spillPath: undefined }
  }
}

/**
 * Create the low-level process runner over a `ctx.subprocess.spawn`-shaped
 * function. The caller supplies already-normalised settings.
 *
 * @param {object} deps
 * @param {(spec: object) => object} deps.spawn
 * @param {object} [deps.config]
 */
export function createProcessRunner({ spawn, config = {} } = {}) {
  if (typeof spawn !== 'function') {
    throw new TypeError('createProcessRunner: spawn is required')
  }
  const hostCwd = typeof process.cwd === 'function' ? process.cwd() : undefined
  const distroSetting = nonEmptyString(config.distro) ?? DEFAULT_DISTRO
  const wslExeSetting = nonEmptyString(config.wslExe) ?? DEFAULT_WSL_EXE
  const graceMs = Number.isSafeInteger(config.graceMs) && config.graceMs > 0 ? config.graceMs : DEFAULT_GRACE_MS
  const maxOutputBytes = Number.isSafeInteger(config.maxOutputBytes) && config.maxOutputBytes > 0
    ? config.maxOutputBytes
    : DEFAULT_MAX_OUTPUT_BYTES
  const spillMaxBytes = Number.isSafeInteger(config.spillMaxBytes) && config.spillMaxBytes > 0
    ? config.spillMaxBytes
    : DEFAULT_SPILL_MAX_BYTES
  const hardStopSlackMs = Number.isSafeInteger(config.hardStopSlackMs) && config.hardStopSlackMs > 0
    ? config.hardStopSlackMs
    : HARD_STOP_SLACK_MS
  const maxChars = Number.isSafeInteger(config.maxChars) && config.maxChars > 0 ? config.maxChars : DEFAULT_MAX_CHARS
  const validateDistro = config.validateDistro !== false

  let cachedDistros
  let ownSpillDirPromise

  /**
   * The plugin-owned spill directory is created lazily per runner instance:
   * one random mkdtemp directory (0700), cached as a Promise so concurrent
   * spilling calls share the same directory instead of racing to create
   * several. A failed creation is not cached, so a later call can retry.
   */
  const ownSpillDir = () => {
    if (ownSpillDirPromise === undefined) {
      ownSpillDirPromise = mkdtemp(path.join(tmpdir(), OWN_SPILL_DIR_PREFIX)).then(async (dir) => {
        try {
          await chmod(dir, 0o700)
        } catch {
          // mkdtemp already creates the directory with private (0700) mode.
        }
        return dir
      })
      ownSpillDirPromise.catch(() => { ownSpillDirPromise = undefined })
    }
    return ownSpillDirPromise
  }

  async function listWslDistros(externalSignal) {
    if (cachedDistros !== undefined) return cachedDistros
    const controller = new AbortController()
    let listingTimedOut = false
    const timer = setTimeout(() => {
      listingTimedOut = true
      controller.abort(new Error('timeout'))
    }, WSL_LIST_TIMEOUT_MS)
    timer.unref?.()
    const onAbort = () => {
      try { controller.abort(externalSignal?.reason ?? new Error('aborted')) } catch { /* already aborted */ }
    }
    if (externalSignal) {
      if (externalSignal.aborted) onAbort()
      else externalSignal.addEventListener('abort', onAbort, { once: true })
    }
    const cleanup = () => {
      clearTimeout(timer)
      externalSignal?.removeEventListener?.('abort', onAbort)
    }

    let handle
    try {
      handle = spawn({
        argv: [wslExeSetting, '-l', '-q'],
        cwd: hostCwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 256 * 1024 },
          stderr: { maxBytes: 64 * 1024 },
        },
        signal: controller.signal,
        graceMs: 2000,
      })
    } catch (error) {
      cleanup()
      throw new Error(`cannot list WSL distributions (${wslExeSetting} -l -q failed to start: ${messageOf(error)})`)
    }
    let outcome
    try {
      outcome = await handle.done
    } catch (error) {
      cleanup()
      throw new Error(listingTimedOut
        ? 'listing WSL distributions timed out'
        : `cannot list WSL distributions: ${messageOf(error)}`)
    }
    cleanup()
    if (listingTimedOut) {
      throw new Error('listing WSL distributions timed out')
    }
    if (externalSignal?.aborted) {
      throw new Error('listing WSL distributions was cancelled')
    }
    if (typeof outcome?.signal === 'string' && outcome.signal.length > 0) {
      throw new Error(`cannot list WSL distributions: wsl.exe was terminated by ${outcome.signal}`)
    }
    // `wsl -l -q` prints UTF-16LE names on Windows; the UTF-8 collector leaves
    // an interleaved NUL after each ASCII character. Strip them.
    const stdout = readCollectedText(handle, 'stdout').replace(/\u0000/g, '')
    const stderr = readCollectedText(handle, 'stderr').replace(/\u0000/g, '').trim()
    if (typeof outcome?.exitCode === 'number' && outcome.exitCode !== 0) {
      throw new Error(`cannot list WSL distributions: wsl.exe exited with code ${outcome.exitCode}${stderr ? ` (${stderr})` : ''}`)
    }
    const names = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^windows subsystem for linux/i.test(line))
    if (names.length === 0) {
      throw new Error('no WSL distributions are installed')
    }
    cachedDistros = names
    return names
  }

  async function resolveDistro(requested, externalSignal) {
    const names = await listWslDistros(externalSignal)
    const wanted = String(requested).toLowerCase()
    const hit = names.find((name) => name.toLowerCase() === wanted)
    if (!hit) {
      throw new Error(`WSL distro '${requested}' is not installed; installed: ${names.join(', ')}`)
    }
    return hit
  }

  async function writeOwnSpill(label, text) {
    try {
      const dir = await ownSpillDir()
      const file = path.join(
        dir,
        `dsh-run-script-${process.pid}-${randomBytes(6).toString('hex')}-${label}.log`,
      )
      await writeFile(file, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      return file
    } catch {
      // A spill failure must never replace the script's real outcome.
      return null
    }
  }

  /** Recover the complete stream from the provider's spill when its memory tail fell behind. */
  async function hydrateStream(read, label) {
    let text = read.text
    let complete = true
    let providerTruncated = false
    if (read.lossy) {
      providerTruncated = true
      complete = false
      if (read.spillPath) {
        try {
          text = await readFile(read.spillPath, 'utf8')
          complete = true
        } catch {
          complete = false
        }
      }
      if (!complete) {
        // The stream exceeded the spill cap (or the spill could not be read):
        // only the retained tail is available. Say so explicitly instead of
        // presenting the tail as the whole output.
        text = `[run_script] complete ${label} output was unavailable (spill missing or unreadable); showing the retained tail only:\n${text}`
      }
    }
    return { text, complete, providerTruncated, providerPath: read.spillPath ?? null }
  }

  /**
   * Execute one planned invocation.
   *
   * @param {ReturnType<typeof planScriptInvocation>} invocation
   * @param {{stdin?: string, timeoutMs: number, signal?: AbortSignal}} options
   */
  async function execute(invocation, options = {}) {
    const startedAt = performance.now()
    const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS
    const externalSignal = options.signal
    const stdin = typeof options.stdin === 'string' ? options.stdin : undefined
    const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt))

    const failure = (msg) => ({
      transportOk: false,
      error: msg,
      exitCode: null,
      signal: null,
      timedOut: false,
      cancelled: false,
      timeoutMs,
      stdout: '',
      stderr: msg,
      spillRef: null,
      durationMs: elapsed(),
      executionDomain: invocation.executionDomain,
    })
    // Cancellation before a process exists is not a configuration error: the
    // transport is healthy, the caller simply withdrew the request. The
    // ToolResult contract maps `cancelled` (with no real exit/signal/timeout)
    // to status "cancelled", never to ok or config_error.
    const cancelledBeforeStart = (msg) => ({
      transportOk: true,
      error: msg,
      exitCode: null,
      signal: null,
      timedOut: false,
      cancelled: true,
      timeoutMs,
      stdout: '',
      // No process ever ran, so there is no process output to report. The
      // result contract renders the fact as the [cancelled] marker; `error`
      // keeps the internal reason for callers that inspect transport facts.
      stderr: '',
      spillRef: null,
      durationMs: elapsed(),
      executionDomain: invocation.executionDomain,
    })

    // A call that was already cancelled never starts anything — not even the
    // WSL distro listing.
    if (externalSignal?.aborted) {
      return cancelledBeforeStart('run_script was cancelled before the process started')
    }

    // --- WSL pre-flight: fail loudly on a missing distro instead of letting
    // wsl.exe's own error look like a script exit code. ----------------------
    if (invocation.transport === 'wsl' && validateDistro) {
      try {
        await resolveDistro(invocation.distro ?? distroSetting, externalSignal)
      } catch (error) {
        if (externalSignal?.aborted) {
          return cancelledBeforeStart('run_script was cancelled before the script started (while preparing the WSL distro)')
        }
        return failure(`run_script: ${messageOf(error)}`)
      }
    }
    if (externalSignal?.aborted) {
      return cancelledBeforeStart('run_script was cancelled before the process started')
    }

    // --- Timeout + cancellation + provider process -------------------------
    const controller = new AbortController()
    let timedOut = false
    let externalAborted = false
    let settled = false
    let hardTimer
    let handle
    let resolveHardStop
    const hardStop = new Promise((resolve) => { resolveHardStop = resolve })
    const armHardStop = () => {
      if (hardTimer !== undefined || settled) return
      hardTimer = setTimeout(() => {
        if (settled) return
        try { handle?.terminate?.() } catch { /* best effort */ }
        resolveHardStop()
      }, graceMs + hardStopSlackMs)
      hardTimer.unref?.()
    }

    const onExternalAbort = () => {
      if (settled || externalAborted) return
      externalAborted = true
      try { controller.abort(externalSignal?.reason ?? new Error('aborted')) } catch { /* already aborted */ }
      armHardStop()
    }
    if (externalSignal) {
      if (externalSignal.aborted) {
        return cancelledBeforeStart('run_script was cancelled before the process started')
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    const timer = setTimeout(() => {
      if (settled || externalAborted) return
      timedOut = true
      try { controller.abort(new Error('timeout')) } catch { /* already aborted */ }
      armHardStop()
    }, timeoutMs)
    timer.unref?.()

    const cleanup = () => {
      settled = true
      clearTimeout(timer)
      if (hardTimer !== undefined) clearTimeout(hardTimer)
      externalSignal?.removeEventListener?.('abort', onExternalAbort)
    }

    try {
      handle = spawn({
        argv: invocation.argv,
        cwd: invocation.cwd,
        stdio: {
          stdin: stdin === undefined ? 'ignore' : { data: stdin },
          stdout: { maxBytes: maxOutputBytes, spill: { maxBytes: spillMaxBytes } },
          stderr: { maxBytes: maxOutputBytes, spill: { maxBytes: spillMaxBytes } },
        },
        ...(invocation.env !== undefined ? { env: invocation.env } : {}),
        signal: controller.signal,
        graceMs,
      })
    } catch (error) {
      cleanup()
      return failure(`run_script: failed to start ${invocation.interpreter}: ${messageOf(error)}`)
    }

    const done = Promise.resolve(handle.done).then(
      (outcome) => ({ kind: 'outcome', outcome }),
      (error) => ({ kind: 'error', error }),
    )
    const raced = await Promise.race([done, hardStop.then(() => ({ kind: 'hard-stop' }))])
    cleanup()

    let exitCode = null
    let sig = null
    if (raced.kind === 'outcome') {
      if (typeof raced.outcome?.exitCode === 'number') exitCode = raced.outcome.exitCode
      if (typeof raced.outcome?.signal === 'string' && raced.outcome.signal.length > 0) sig = raced.outcome.signal
    } else if (raced.kind === 'error') {
      // A rejection after we asked for termination is the aborted process;
      // any other rejection means the process never started or the provider
      // failed — a transport/configuration error, not a script exit code.
      if (!timedOut && !externalAborted) {
        const collected = readCollected(handle, 'stderr').text.trim()
        const detail = collected ? `${messageOf(raced.error)} (${collected})` : messageOf(raced.error)
        return failure(`run_script: failed to start ${invocation.interpreter}: ${detail}`)
      }
    } else if (raced.kind === 'hard-stop') {
      // We called terminate(); the provider still had not settled `done`.
      // Report the timeout/cancel with null exit facts rather than hanging.
    }

    // --- Recover complete outputs (in-memory tail + provider spill) --------
    const outInfo = await hydrateStream(readCollected(handle, 'stdout'), 'stdout')
    const errInfo = await hydrateStream(readCollected(handle, 'stderr'), 'stderr')
    const stdout = outInfo.text
    const stderr = errInfo.text

    // The result contract may also truncate for its display budget even when
    // the provider never overflowed its byte cap. In that case make sure a
    // complete file for each stream exists and is referenced, so nothing the
    // model cannot see is irretrievable.
    const totalChars = stdout.length + stderr.length
    const displayTruncates = totalChars > maxChars
    let stdoutPath = outInfo.complete ? outInfo.providerPath : null
    let stderrPath = errInfo.complete ? errInfo.providerPath : null
    if (displayTruncates) {
      if (!stdoutPath && outInfo.complete) stdoutPath = await writeOwnSpill('stdout', stdout)
      if (!stderrPath && errInfo.complete) stderrPath = await writeOwnSpill('stderr', stderr)
    }
    let spillRef = null
    if (stdoutPath !== null || stderrPath !== null) {
      spillRef = { stdout: stdoutPath, stderr: stderrPath }
    }

    return {
      transportOk: true,
      exitCode,
      signal: sig,
      timedOut,
      // True whenever the caller's AbortSignal fired during this execution,
      // including the cases where the provider's done never settles, rejects
      // after the abort, or resolves with a zero/null exit. The result
      // contract turns that into status "cancelled" unless a timeout, real
      // signal, or non-zero exit takes precedence.
      cancelled: externalAborted,
      timeoutMs,
      stdout,
      stderr,
      spillRef,
      durationMs: elapsed(),
      executionDomain: invocation.executionDomain,
      providerTruncated: { stdout: outInfo.providerTruncated, stderr: errInfo.providerTruncated },
    }
  }

  return {
    execute,
    settings: {
      graceMs, hardStopSlackMs, maxOutputBytes, spillMaxBytes, maxChars, validateDistro,
      distro: distroSetting, wslExe: wslExeSetting,
    },
  }
}
