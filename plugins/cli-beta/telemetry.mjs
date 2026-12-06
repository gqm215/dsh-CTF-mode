/** Per-call telemetry: one JSONL line per tool call, never raw argv.
 *
 * Used by the A/B harness and by anyone debugging a slow or failing tool. The
 * argv is hashed, so a wordlist path or a token never lands on disk.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const DIR = join(tmpdir(), 'cli-beta')

export function defaultTelemetryPath() {
  return join(DIR, 'telemetry.jsonl')
}

export function recordTelemetry({ tool, argv = [], distro, ms, outcome, config = {} }) {
  if (config.telemetry === 'off') return null
  try {
    mkdirSync(DIR, { recursive: true })
    const path = typeof config.telemetryPath === 'string' ? config.telemetryPath : defaultTelemetryPath()
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      tool,
      argvSha: createHash('sha256').update(JSON.stringify(argv)).digest('hex').slice(0, 16),
      argvCount: argv.length,
      distro: distro ?? null,
      ms,
      exitCode: outcome.exitCode ?? null,
      timedOut: Boolean(outcome.timedOut),
      stdoutBytes: (outcome.stdout ?? '').length,
      stderrBytes: (outcome.stderr ?? '').length,
    })
    appendFileSync(path, line + '\n', 'utf8')
    return path
  } catch {
    // Telemetry must never break a tool call.
    return null
  }
}
