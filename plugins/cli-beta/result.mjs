/** Result contract: summary + facts + bounded raw + full artifact. */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'

export function writeArtifact(text) {
  const dir = join(tmpdir(), 'cli-beta')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${randomUUID()}.txt`)
  writeFileSync(path, text, 'utf8')
  return path
}

export function makeResult({
  stdout = '',
  stderr = '',
  exitCode = null,
  timedOut = false,
  sandbox = 'none',
  sandboxMode = null,
  sandboxError = null,
  summaryText = null,
  facts = null,
  artifact = null,
  maxRaw = 8192,
}) {
  const body = [stdout, stderr].filter((part) => part.length > 0).join('\n').trim()
  const firstLine = body.split('\n').find((line) => line.trim().length > 0) ?? ''
  let summary
  if (typeof summaryText === 'string' && summaryText.length > 0) summary = summaryText
  else if (timedOut) summary = 'timed out'
  else if (typeof exitCode === 'number' && exitCode !== 0) summary = `exit ${exitCode}${firstLine ? `: ${firstLine}` : ''}`
  else summary = `${firstLine || 'ok'} (${body.length} chars)`

  const result = {
    summary,
    raw: body.slice(0, maxRaw),
    sandbox,
  }
  if (facts !== null && facts !== undefined) result.facts = facts
  if (artifact !== null && artifact !== undefined) result.artifact = artifact
  if (sandboxMode) result.sandboxMode = sandboxMode
  if (sandboxError) result.sandboxError = sandboxError
  if (typeof exitCode === 'number') result.exitCode = exitCode
  return result
}

export function tsharkFacts(stdout, fields) {
  if (!Array.isArray(fields) || fields.length === 0) return null
  const rows = stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const cells = line.split('\t')
      const row = {}
      fields.forEach((field, index) => { row[field] = cells[index] ?? '' })
      return row
    })
  return { count: rows.length, rows }
}

export function objdumpFacts(stdout) {
  const match = /file format (\S+)/.exec(stdout)
  if (!match) return null
  const sections = [...stdout.matchAll(/^\s*\d+\s+(\S+)\s+/gm)].map((item) => item[1])
  return { format: match[1], sections }
}

export function efindFacts(stdout) {
  try {
    const parsed = JSON.parse(stdout)
    const items = Array.isArray(parsed) ? parsed : (parsed.results ?? parsed.items ?? [])
    const count = typeof parsed?.count === 'number' ? parsed.count : (Array.isArray(items) ? items.length : 0)
    return { count, ghosts: typeof parsed?.ghosts === 'number' ? parsed.ghosts : 0, items }
  } catch {
    return null
  }
}
