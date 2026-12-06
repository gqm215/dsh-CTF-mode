#!/usr/bin/env node
/** A/B report: aggregate one or two telemetry logs into comparable numbers.
 *
 *   node tools/ab-report.mjs runs/chal-a/tools.jsonl runs/chal-a/bash.jsonl
 */

import { readFileSync } from 'node:fs'

export function parseLines(text) {
  const records = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      records.push(JSON.parse(line))
    } catch {
      // a half-written line from a crashed run is not worth failing the report
    }
  }
  return records
}

export function summarize(records = []) {
  const durations = records.map((record) => Number(record.ms) || 0).sort((a, b) => a - b)
  const quantile = (q) => {
    if (durations.length === 0) return 0
    const index = Math.max(0, Math.ceil(q * durations.length) - 1)
    return durations[index]
  }
  const failed = (record) => Boolean(record.timedOut) || record.exitCode === null || (typeof record.exitCode === 'number' && record.exitCode !== 0)

  const byTool = new Map()
  for (const record of records) {
    const entry = byTool.get(record.tool) ?? { calls: 0, ms: 0, failures: 0 }
    entry.calls += 1
    entry.ms += Number(record.ms) || 0
    if (failed(record)) entry.failures += 1
    byTool.set(record.tool, entry)
  }

  const failures = records.filter(failed).length
  return {
    calls: records.length,
    failures,
    failureRate: records.length === 0 ? 0 : failures / records.length,
    totalMs: durations.reduce((sum, value) => sum + value, 0),
    p50: quantile(0.5),
    p95: quantile(0.95),
    byTool: [...byTool.entries()]
      .map(([tool, value]) => ({ tool, ...value }))
      .sort((a, b) => b.calls - a.calls),
  }
}

export function compare(a, b, names = ['A', 'B']) {
  const pct = (x, y) => (y === 0 ? null : Math.round(((x - y) / y) * 100))
  return {
    [names[0]]: a,
    [names[1]]: b,
    delta: {
      calls: a.calls - b.calls,
      failures: a.failures - b.failures,
      totalMsPct: pct(a.totalMs, b.totalMs),
      p95Pct: pct(a.p95, b.p95),
    },
  }
}

function main() {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.error('usage: node tools/ab-report.mjs <run.jsonl> [run2.jsonl]')
    process.exit(2)
  }
  const summaries = files.map((file) => summarize(parseLines(readFileSync(file, 'utf8'))))
  if (summaries.length === 1) {
    console.log(JSON.stringify(summaries[0], null, 2))
    return
  }
  console.log(JSON.stringify(compare(summaries[0], summaries[1], files.slice(0, 2)), null, 2))
}

if (process.argv[1] && process.argv[1].endsWith('ab-report.mjs')) main()
