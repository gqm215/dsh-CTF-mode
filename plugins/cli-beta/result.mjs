/** Result contract: summary + facts + bounded raw + full artifact. */

import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'

const ARTIFACT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const ARTIFACT_MAX_FILES = 1000

/** Keep the artifact dir bounded: at most 1000 files, nothing older than 7 days.
 * Runs on ~2% of writes so the cost never shows up on a normal call. */
function pruneArtifacts(dir) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  if (names.length <= ARTIFACT_MAX_FILES) return
  const now = Date.now()
  for (const name of names) {
    const path = join(dir, name)
    try {
      if (now - statSync(path).mtimeMs > ARTIFACT_TTL_MS) unlinkSync(path)
    } catch {
      // a concurrent writer/remover won the race; nothing to do
    }
  }
}

export function writeArtifact(text) {
  const dir = join(tmpdir(), 'cli-beta')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${randomUUID()}.txt`)
  writeFileSync(path, text, 'utf8')
  if (Math.random() < 0.02) pruneArtifacts(dir)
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
