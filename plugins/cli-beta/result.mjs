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

export function checksecFacts(stdout) {
  const field = (label) => new RegExp(`^\\s*${label}:\\s*(.+)$`, 'm').exec(stdout)?.[1]?.trim() ?? null
  const relro = field('RELRO')
  const stack = field('Stack')
  const canaryField = field('Canary')
  const nx = field('NX')
  const pie = field('PIE')
  const fortify = field('Fortify')
  if (!relro && !stack && !canaryField && !nx && !pie) return null
  const canary = stack ? /canary/i.test(stack) : canaryField ? /yes|found/i.test(canaryField) : null
  return {
    relro: relro ? (/full/i.test(relro) ? 'full' : /partial/i.test(relro) ? 'partial' : 'none') : null,
    canary,
    nx: nx ? /enabled/i.test(nx) : null,
    pie: pie ? !/no pie/i.test(pie) : null,
    fortify: fortify ? /yes/i.test(fortify) : null,
  }
}

export function readelfFacts(stdout) {
  const field = (label) => new RegExp(`^\\s*${label}:\\s*(.+)$`, 'm').exec(stdout)?.[1]?.trim() ?? null
  const cls = field('Class')
  const machine = field('Machine')
  const type = field('Type')
  const entry = field('Entry point address')
  if (!cls && !machine && !type) return null
  return { class: cls, machine, type, entry }
}

export function nmapFacts(stdout) {
  const ports = []
  for (const line of stdout.split('\n')) {
    const match = /^(\d+)\/(tcp|udp)\s+(\S+)\s+(\S+)/.exec(line.trim())
    if (match) ports.push({ port: Number(match[1]), proto: match[2], state: match[3], service: match[4] })
  }
  if (ports.length === 0) return null
  return { ports, open: ports.filter((port) => port.state === 'open').length }
}

export function binwalkFacts(stdout) {
  const signatures = []
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(0x[0-9A-Fa-f]+)\s+(.+)$/.exec(line)
    if (match) signatures.push({ offset: Number(match[1]), hex: match[2], description: match[3].trim() })
  }
  return signatures.length > 0 ? { signatures } : null
}

export function exiftoolFacts(stdout) {
  const fields = {}
  for (const line of stdout.split('\n')) {
    const match = /^([A-Za-z][A-Za-z0-9 _/.-]*?)\s+:\s+(.*)$/.exec(line)
    if (!match) continue
    fields[match[1].trim()] = match[2].trim()
    if (Object.keys(fields).length >= 40) break
  }
  return Object.keys(fields).length > 0 ? { fields } : null
}

export function stringsFacts(stdout) {
  const lines = stdout.split('\n').filter((line) => line.length > 0)
  if (lines.length === 0) return null
  return { count: lines.length, sample: lines.slice(0, 10) }
}

export function ffufFacts(stdout) {
  const hits = []
  for (const line of stdout.split('\n')) {
    const match = /^(\S+)\s+\[Status: (\d+), Size: (\d+)(?:, Words: (\d+), Lines: (\d+))?/.exec(line.trim())
    if (!match) continue
    hits.push({ path: match[1], status: Number(match[2]), size: Number(match[3]) })
  }
  return hits.length > 0 ? { hits, count: hits.length } : null
}

export function hashcatFacts(stdout) {
  const devices = []
  let current = null
  for (const line of stdout.split('\n')) {
    const backend = /Backend Device ID #(\d+)/.exec(line)
    if (backend) {
      current = { backend: Number(backend[1]), type: null, name: null, processors: null }
      devices.push(current)
      continue
    }
    if (!current) continue
    const field = (label) => new RegExp(`^\\s*${label}\\.*:\\s*(.+)$`).exec(line)?.[1]?.trim() ?? null
    if (line.includes('Type')) current.type = current.type ?? field('Type')
    if (line.includes('Name')) current.name = current.name ?? field('Name')
    if (line.includes('Processor(s)')) current.processors = current.processors ?? field('Processor\\(s\\)')
  }
  return devices.length > 0 ? { devices, count: devices.length } : null
}

export function foremostFacts(stdout) {
  const processed = stdout.split('\n').filter((line) => line.startsWith('Processing:')).length
  return processed > 0 ? { processed } : null
}
