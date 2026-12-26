/**
 * ToolResult — the structured result contract for tool calls that run commands
 * or scripts (initially `run_script`, reusable by other reliability tools).
 *
 * Design goals:
 * - Never lose the process outcome. `status` / `exit_code` / `signal` /
 *   `timed_out` are authoritative, and `text` repeats them as machine-readable
 *   markers.
 * - A numeric exit code is always surfaced in `text`, including 0. A config
 *   error means the command never produced a real exit, so it never pretends
 *   to have one (`exit_code` is null and no `[exit code: N]` marker is added).
 * - `stdout` / `stderr` stay separate and are bounded as head+tail with an
 *   explicit truncation marker; `spill_ref` points at the full output.
 * - `diagnostics` turns common failure signatures into booleans.
 * - `text` is the model-facing rendering. Marker-like tokens printed by the
 *   command itself are backslash-escaped there, so untrusted output cannot
 *   forge the authoritative control markers. `stdout` / `stderr` stay raw
 *   (only bounded), so programmatic consumers keep full fidelity.
 *
 * `text` markers (one per line, after the body):
 *   [exit code: N]                 any numeric exitCode, including 0
 *   [signal: NAME]                 a non-empty signal
 *   [timed out after Nms]          timedOut with a positive numeric timeoutMs
 *   [timed out]                    timedOut without a usable timeoutMs
 *   [cancelled]                    cancelled, unless status is config_error
 *   [config error]                 first line when transportOk === false
 *   [stdout full output: PATH]     only when a tight budget squeezed the spill
 *   [stderr full output: PATH]     path out of that stream's truncation marker
 *
 * `maxChars` is the combined display budget for stdout+stderr, including the
 * truncation markers (measured in JS string length / UTF-16 code units). The
 * trailing control markers above are not part of that budget. When both
 * streams are too large, a small stream that fits its fair share is kept whole
 * and the remaining budget goes to the large stream(s).
 */

const DEFAULT_MAX_CHARS = 8000

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

const RE_PYTHON_TRACEBACK = /\bTraceback \(most recent call last\):/

// Each list is independent: more than one flag may be true for one failure
// (e.g. a missing shared library reports both a dependency and a path clue).
const RE_MISSING_DEPENDENCY = [
  /\bModuleNotFoundError\b/,
  /\bNo module named\b/,
  /\bERR_MODULE_NOT_FOUND\b/,
  /\bMODULE_NOT_FOUND\b/,
  /\bCannot find module\b/i,
  /\bCannot find package\b/i,
  /error while loading shared libraries:/i,
  /cannot open shared object file/i,
  /\bLibrary not loaded\b/i,
  /\bDLL load failed\b/i,
  /\bCan't locate\b[^\n]*\bin @INC\b/,
  /\bcannot load such file\b/i,
  /\bThe specified module could not be found\b/i,
]

const RE_MISSING_PATH_OR_COMMAND = [
  // "command not found" only counts when a local shell reports it at the
  // start of a line (bash/zsh/dash/ksh/ash/busybox, optionally via sudo).
  // A JSON/API body such as {"error":"command not found"} is not a local clue.
  /(?:^|\n)[ \t]*(?:[^\s:]*\/)?(?:bash|sh|zsh|dash|ksh|ash|busybox|sudo)(?:\.exe)?:[ \t]*(?:(?:line[ \t]+)?\d+:[ \t]*)?[^\n]*\bcommand not found\b/i,
  // Wrappers sometimes strip the shell name: "nmap: command not found".
  // Require a single command-like token before the colon (no JSON braces,
  // quotes or whitespace) and exclude common JSON/API field names.
  /(?:^|\n)[ \t]*(?!(?:error|err|message|msg|detail|details|code|reason|status|title|type|warning|warn)[ \t]*:)[^\s:{}\[\]"',]+:[ \t]*command not found\b/i,
  // POSIX shells using the "<shell>: N: cmd: not found" form. Requiring the
  // shell prefix keeps JSON like {"error":"user: not found"} out.
  /(?:^|\n)[ \t]*(?:[^\s:]*\/)?(?:sh|bash|dash|ash|ksh|zsh|busybox)(?:\.exe)?:[ \t]*(?:(?:line[ \t]+)?\d+:[ \t]*)?[^\n]*:[ \t]*not found[ \t]*$/im,
  /\bis not recognized as\b[^\n]*(?:cmdlet|internal or external command)/i,
  /\bCommandNotFoundException\b/,
  /\bENOENT\b/,
  /\bENOTDIR\b/,
  /\bNo such file or directory\b/i,
  /\bFileNotFoundError\b/,
  /\bThe system cannot find the (?:file|path) specified\b/i,
  /\bexecutable file not found\b/i,
  /\bcan't open file\b/i,
  /\bfish: unknown command\b/i,
]

const RE_LOCAL_FS_PERMISSION = [
  // A bare "permission denied" can be a target HTTP/FTP reply. Require a
  // filesystem operation context for that phrase; errno/exception names below
  // are already specific enough on their own.
  /(?:^|\n)[ \t]*(?:[^\s:]*\/)?(?:bash|sh|zsh|dash|ksh|ash|busybox|pwsh|pwsh\.exe|powershell|powershell\.exe|cmd|cmd\.exe):[ \t]+[^\n]*\b(?:Permission denied|Access is denied)\b/i,
  /(?:^|\n)[ \t]*(?:[^\s:]*\/)?(?:ls|cat|cp|mv|rm|rmdir|mkdir|chmod|chown|tee|touch|sed|awk|find|grep|stat|readlink|open|python\d*|node|gcc|g\+\+|cc|install|tar|unzip|dd):[^\n]*\b(?:Permission denied|Access is denied)\b/i,
  // PowerShell cmdlet-style errors: "Remove-Item : Access is denied."
  /(?:^|\n)[ \t]*[A-Z][a-z]+-[A-Z][a-z]+\s*:\s*(?:\[[^\]\n]+\]\s*)?(?:Access is denied|Permission denied)\b/,
  // Low-level syscall style errors: "open /x: permission denied".
  /(?:^|\n)[ \t]*(?:open|read|write|mkdir|unlink|stat|rename|chmod|chown|copyfile|creat|remove|readFile|writeFile|mkdirSync|createWriteStream)\b[^\n]*\b(?:permission denied|access is denied)\b/i,
  /(?:^|[\s'\"])(?:open|readFile|writeFile|mkdir|createWriteStream)\([^\n]*\bEACCES\b/,
  /\bEACCES\b/,
  /\bEPERM\b/,
  /\bOperation not permitted\b/i,
  /\bRead-only file system\b/i,
  /\bEROFS\b/,
  // A bare "Access is denied" is often an HTTP/API auth reply. Only the
  // filesystem-specific "Access to the path ... is denied" form counts.
  /\bAccess to the path\b[^\n]*\bis denied\b/i,
  /\bPermissionError\b/,
  /\bUnauthorizedAccessException\b/,
]

const RE_ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g

function toText(value) {
  if (value === null || value === undefined) return ''
  return typeof value === 'string' ? value : String(value)
}

function stripAnsi(text) {
  return text.replace(RE_ANSI, '')
}

function matchesAny(patterns, text) {
  return patterns.some((pattern) => pattern.test(text))
}

/**
 * Classify well-known failure signatures in a command's output.
 *
 * Both streams are scanned: tracebacks or "ModuleNotFoundError" may be
 * redirected to stdout, and stdout/stderr are separated by a newline so a
 * partial line at the end of one stream cannot fuse with the other. ANSI
 * colour sequences are stripped first. Flags are independent booleans; the
 * function never throws for null/undefined/non-string arguments.
 *
 * @param {unknown} stdout
 * @param {unknown} stderr
 * @returns {{python_traceback: boolean, missing_dependency: boolean,
 *   missing_path_or_command: boolean, local_fs_permission: boolean}}
 */
export function classifyDiagnostics(stdout, stderr) {
  const combined = stripAnsi(`${toText(stdout)}\n${toText(stderr)}`)
  return {
    python_traceback: RE_PYTHON_TRACEBACK.test(combined),
    missing_dependency: matchesAny(RE_MISSING_DEPENDENCY, combined),
    missing_path_or_command: matchesAny(RE_MISSING_PATH_OR_COMMAND, combined),
    local_fs_permission: matchesAny(RE_LOCAL_FS_PERMISSION, combined),
  }
}

// ---------------------------------------------------------------------------
// Marker escaping (text only)
// ---------------------------------------------------------------------------

const MARKER_KEYWORDS =
  'exit code|signal|timed out|cancelled|config error|output truncated|truncated|' +
  '(?:stdout|stderr) full output|full output'

/**
 * Tokens that look like one of our line markers. Only single-line bracket
 * tokens are considered complete markers; truncated/incomplete prefixes are
 * handled below so that a marker split by a truncation cut cannot swallow the
 * harness-authored marker that follows.
 */
const RE_CONTROL_MARKER = new RegExp(`\\[(?:${MARKER_KEYWORDS})\\b[^\\]\\n]*\\]`, 'gi')

/** An opening bracket that begins a marker-like token, complete or not. */
const RE_CONTROL_PREFIX = new RegExp(`(?<!\\\\)\\[(?=\\s*(?:${MARKER_KEYWORDS})\\b)`, 'gi')

/**
 * Backslash-escape complete marker-like tokens on both brackets:
 * [exit code: 7] -> \[exit code: 7\]. Also escape the opening bracket of any
 * incomplete marker-like prefix (e.g. "[signal: " cut before its closing
 * bracket), so untrusted output can never form a marker across a truncation
 * cut or combine with a harness-authored truncation marker.
 */
function escapeControlMarkers(text) {
  return text
    .replace(RE_CONTROL_MARKER, (match) => '\\' + match.slice(0, -1) + '\\]')
    .replace(RE_CONTROL_PREFIX, '\\[')
}

// ---------------------------------------------------------------------------
// Bounded output (head + marker + tail)
// ---------------------------------------------------------------------------

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff
}

/**
 * First `count` UTF-16 code units, rounded up to a whole code point when the
 * cut would land inside a surrogate pair. The extra unit is reclaimed from
 * the tail budget by settleWithMarker, so the stream budget still holds.
 */
function headSlice(text, count) {
  if (count <= 0) return ''
  if (count >= text.length) return text
  let end = count
  if (isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) end += 1
  return text.slice(0, end)
}

/** Last `count` UTF-16 code units, rounded up to a whole code point. */
function tailSlice(text, count) {
  if (count <= 0) return ''
  if (count >= text.length) return text
  let start = text.length - count
  if (isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))) start -= 1
  return text.slice(start)
}

/** Drop the last whole code point of a string. */
function dropLastCodePoint(text) {
  if (text.length === 0) return ''
  const last = text.charCodeAt(text.length - 1)
  return text.slice(0, isLowSurrogate(last) && text.length >= 2 ? text.length - 2 : text.length - 1)
}

/**
 * Candidate truncation markers, longest/most informative first. The renderer
 * walks this list until the marker plus at least one head and one tail
 * character fit into the stream's budget, so a tight maxChars shortens the
 * marker instead of breaking the budget or losing head/tail.
 */
function markerBuilders(spillPath) {
  const builders = []
  if (spillPath) {
    builders.push((n) => `[output truncated: ${n} chars omitted; full output: ${spillPath}]`)
    builders.push((n) => `[truncated ${n} chars; full output: ${spillPath}]`)
    builders.push((n) => `[output truncated: ${n} chars; see ${spillPath}]`)
    builders.push((n) => `[truncated ${n} chars; see ${spillPath}]`)
    builders.push(() => `[output truncated; see ${spillPath}]`)
    builders.push(() => `[truncated; see ${spillPath}]`)
  }
  builders.push((n) => `[output truncated: ${n} chars omitted]`)
  builders.push((n) => `[output truncated: ${n} chars]`)
  builders.push((n) => `[truncated ${n} chars]`)
  builders.push(() => `[truncated]`)
  builders.push(() => '\u2026')
  return builders
}

/**
 * Try to lay out `raw` within `budget` using one marker builder.
 * Returns null when even 1 head + 1 tail char plus the marker cannot fit.
 */
function settleWithMarker(raw, budget, buildMarker) {
  let head = ''
  let tail = ''
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const omitted = raw.length - head.length - tail.length
    const marker = buildMarker(omitted)
    const available = budget - marker.length - 2 // two separating newlines
    if (available < 2) return null
    const headCount = Math.ceil(available / 2)
    const tailCount = Math.floor(available / 2)
    const nextHead = headSlice(raw, headCount)
    let nextTail = tailSlice(raw, tailCount)
    // A surrogate pair rounded up on either side can make head+tail one or
    // two code units larger than `available`. Reclaim that from the tail so
    // the budget holds and the whole first character is never dropped.
    while (nextTail.length > 0 && nextHead.length + nextTail.length > available) {
      nextTail = dropLastCodePoint(nextTail)
    }
    if (nextHead.length > available) return null
    if (nextHead === head && nextTail === tail) {
      return { head, tail, marker, omitted, length: head.length + tail.length + marker.length + 2 }
    }
    head = nextHead
    tail = nextTail
  }
  // The fixed point normally settles in 2-3 rounds; accept the last layout if
  // a pathological input ever keeps oscillating, as long as it is coherent.
  const omitted = raw.length - head.length - tail.length
  const marker = buildMarker(omitted)
  const length = head.length + tail.length + marker.length + 2
  if (omitted < 1 || length > budget) return null
  return { head, tail, marker, omitted, length }
}

/**
 * Render one over-long stream as head + marker + tail within `budget`.
 * If no marker at all fits (only possible for absurdly small budgets), keep
 * one head char, one tail char and the shortest marker anyway.
 */
function renderTruncated(raw, budget, spillPath) {
  for (const builder of markerBuilders(spillPath)) {
    const settled = settleWithMarker(raw, budget, builder)
    if (settled) {
      return {
        plain: `${settled.head}\n${settled.marker}\n${settled.tail}`,
        escaped: `${escapeControlMarkers(settled.head)}\n${settled.marker}\n${escapeControlMarkers(settled.tail)}`,
        marker: settled.marker,
        includesSpillPath: Boolean(spillPath) && settled.marker.includes(spillPath),
      }
    }
  }
  // Unreachable for budgets >= 5; degrade to one char on each side.
  const head = headSlice(raw, 1)
  const tail = raw.length - head.length > 1 ? tailSlice(raw, 1) : ''
  const marker = '\u2026'
  return {
    plain: `${head}\n${marker}\n${tail}`,
    escaped: `${escapeControlMarkers(head)}\n${marker}\n${escapeControlMarkers(tail)}`,
    marker,
    includesSpillPath: false,
  }
}

/**
 * Water-filling allocation: keep every stream that fits its equal share
 * whole, then divide what remains among the still-too-large streams.
 */
function allocateBudgets(lengths, limit) {
  const allocations = new Array(lengths.length).fill(null)
  const order = lengths
    .map((_, index) => index)
    .sort((a, b) => lengths[a] - lengths[b] || a - b)
  let remaining = limit
  let remainingCount = lengths.length
  let cut = 0
  for (let position = 0; position < order.length; position += 1) {
    const index = order[position]
    const fairShare = Math.floor(remaining / remainingCount)
    if (lengths[index] <= fairShare) {
      allocations[index] = lengths[index]
      remaining -= lengths[index]
      remainingCount -= 1
      cut = position + 1
    } else {
      break
    }
  }
  const large = order.slice(cut)
  if (large.length > 0) {
    const base = Math.floor(remaining / large.length)
    let extra = remaining - base * large.length
    for (const index of large) {
      allocations[index] = base + (extra > 0 ? 1 : 0)
      if (extra > 0) extra -= 1
    }
  }
  return allocations
}

/** Resolve the full-output path for one stream from the supported spillRef shapes. */
function spillPathFor(spillRef, stream) {
  if (typeof spillRef === 'string') return spillRef.length > 0 ? spillRef : null
  if (spillRef && typeof spillRef === 'object') {
    const own = spillRef[stream]
    if (typeof own === 'string' && own.length > 0) return own
    if (typeof spillRef.path === 'string' && spillRef.path.length > 0) return spillRef.path
  }
  return null
}

function normalizeLimit(maxChars) {
  if (maxChars === Infinity) return Infinity
  const requested = typeof maxChars === 'number' ? maxChars : Number(maxChars)
  if (Number.isFinite(requested) && requested > 0) return Math.max(1, Math.floor(requested))
  return DEFAULT_MAX_CHARS
}

/**
 * Bound stdout/stderr together within `limit`.
 * Returns rendered plain (structured fields) and escaped (text body) variants.
 */
function renderStreams(rawStdout, rawStderr, limit, spillRef) {
  const streams = [
    { name: 'stdout', raw: rawStdout, spillPath: spillPathFor(spillRef, 'stdout') },
    { name: 'stderr', raw: rawStderr, spillPath: spillPathFor(spillRef, 'stderr') },
  ]
  const total = rawStdout.length + rawStderr.length
  if (total <= limit) {
    return {
      stdout: { plain: rawStdout, escaped: escapeControlMarkers(rawStdout), truncated: false },
      stderr: { plain: rawStderr, escaped: escapeControlMarkers(rawStderr), truncated: false },
      truncated: false,
    }
  }

  const allocations = allocateBudgets([rawStdout.length, rawStderr.length], limit)
  const rendered = {}
  let anyTruncated = false
  streams.forEach((stream, index) => {
    const budget = allocations[index]
    if (stream.raw.length <= budget) {
      rendered[stream.name] = {
        plain: stream.raw,
        escaped: escapeControlMarkers(stream.raw),
        truncated: false,
        includedSpillPath: false,
      }
      return
    }
    const truncated = renderTruncated(stream.raw, budget, stream.spillPath)
    anyTruncated = true
    rendered[stream.name] = {
      plain: truncated.plain,
      escaped: truncated.escaped,
      truncated: true,
      includedSpillPath: truncated.includesSpillPath,
    }
  })
  return { ...rendered, truncated: anyTruncated }
}

// ---------------------------------------------------------------------------
// makeToolResult
// ---------------------------------------------------------------------------

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeSignal(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function normalizeDomain(value) {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  return null
}

/**
 * Build the structured ToolResult for one tool invocation.
 *
 * Status precedence:
 *   1. `transportOk === false`         -> `config_error` (no real process exit:
 *      exitCode/signal/timedOut are ignored, exit_code is null, no exit marker)
 *   2. `timedOut === true`             -> `timeout`
 *   3. non-empty `signal`              -> `signalled`
 *   4. numeric `exitCode !== 0`        -> `nonzero_exit`
 *   5. `cancelled === true`            -> `cancelled` (external cancellation
 *      without a real exit/signal; never falls back to ok:true)
 *   6. numeric `exitCode === 0` or no outcome -> `ok` (no exit marker if null)
 *
 * `cancelled` is echoed as a boolean fact for every result. `[cancelled]` is
 * appended to `text` whenever it is true and status is not `config_error`,
 * even when timeout/signal/nonzero_exit took precedence for `status`.
 *
 * `error_class` is null for `ok`, otherwise the same string as `status`.
 *
 * @param {object} [input]
 * @param {boolean} [input.transportOk=true] false when the process never started
 * @param {number|null} [input.exitCode=null]
 * @param {string|null} [input.signal=null]
 * @param {boolean} [input.timedOut=false]
 * @param {boolean} [input.cancelled=false] external cancellation without exit/signal
 * @param {number|null} [input.timeoutMs=null]
 * @param {string} [input.stdout='']
 * @param {string} [input.stderr='']
 * @param {number|null} [input.durationMs=null]
 * @param {string|null} [input.executionDomain=null]
 * @param {string|{stdout?: string|null, stderr?: string|null, path?: string}|null} [input.spillRef=null]
 * @param {number} [input.maxChars=8000] combined stdout+stderr display budget
 * @returns {object} the ToolResult contract object
 */
export function makeToolResult(input = {}) {
  const args = input === null || typeof input !== 'object' ? {} : input

  const transportOk = args.transportOk !== false
  const normalizedExit = finiteNumber(args.exitCode)
  const normalizedSignal = normalizeSignal(args.signal)
  const rawTimedOut = args.timedOut === true
  const cancelled = args.cancelled === true
  const timeoutNumber = finiteNumber(args.timeoutMs)
  const durationNumber = finiteNumber(args.durationMs)

  let status
  let exitCode = normalizedExit
  let signal = normalizedSignal
  let timedOut = rawTimedOut
  if (!transportOk) {
    status = 'config_error'
    // Never dress a transport/config failure up as a real process outcome.
    exitCode = null
    signal = null
    timedOut = false
  } else if (rawTimedOut) {
    status = 'timeout'
  } else if (normalizedSignal !== null) {
    status = 'signalled'
  } else if (normalizedExit !== null && normalizedExit !== 0) {
    status = 'nonzero_exit'
  } else if (cancelled) {
    status = 'cancelled'
  } else {
    status = 'ok'
  }
  const ok = status === 'ok'

  const rawStdout = toText(args.stdout)
  const rawStderr = toText(args.stderr)
  const spillRef = args.spillRef === undefined ? null : args.spillRef
  const limit = normalizeLimit(args.maxChars)
  const bounded = renderStreams(rawStdout, rawStderr, limit, spillRef)

  const diagnostics = classifyDiagnostics(rawStdout, rawStderr)
  const duration = durationNumber !== null && durationNumber >= 0 ? durationNumber : null
  const executionDomain = normalizeDomain(args.executionDomain)

  const parts = []
  if (bounded.stdout.escaped.length > 0) parts.push(bounded.stdout.escaped)
  if (bounded.stderr.escaped.length > 0) parts.push(bounded.stderr.escaped)

  // Only when a very tight budget forced the spill path out of a stream's
  // truncation marker do we repeat it as a control line. These lines describe
  // the body, so they go before the trailing outcome markers (exit/signal/
  // timeout), keeping `[exit code: N]` as the last line.
  if (bounded.stdout.truncated && !bounded.stdout.includedSpillPath) {
    const path = spillPathFor(spillRef, 'stdout')
    if (path) parts.push(`[stdout full output: ${path}]`)
  }
  if (bounded.stderr.truncated && !bounded.stderr.includedSpillPath) {
    const path = spillPathFor(spillRef, 'stderr')
    if (path) parts.push(`[stderr full output: ${path}]`)
  }

  if (status === 'config_error') {
    parts.unshift('[config error]')
  } else {
    if (exitCode !== null) parts.push(`[exit code: ${exitCode}]`)
    if (signal !== null) parts.push(`[signal: ${signal}]`)
    if (timedOut) {
      parts.push(timeoutNumber !== null && timeoutNumber > 0 ? `[timed out after ${timeoutNumber}ms]` : '[timed out]')
    }
    // A factual marker: even when timeout/signal/nonzero_exit took precedence
    // for `status`, text still tells the model that cancellation was flagged.
    if (cancelled) parts.push('[cancelled]')
  }

  return {
    ok,
    status,
    error_class: ok ? null : status,
    transport_ok: transportOk,
    exit_code: exitCode,
    signal,
    timed_out: timedOut,
    cancelled,
    duration_ms: duration,
    execution_domain: executionDomain,
    diagnostics,
    stdout: bounded.stdout.plain,
    stderr: bounded.stderr.plain,
    output_chars: rawStdout.length + rawStderr.length,
    output_truncated: bounded.truncated,
    spill_ref: spillRef,
    text: parts.join('\n'),
  }
}
