import assert from 'node:assert/strict'
import test from 'node:test'
import { compare, parseLines, summarize } from '../../tools/ab-report.mjs'

const A = [
  { tool: 'nmap', ms: 200, exitCode: 0, timedOut: false },
  { tool: 'nmap', ms: 300, exitCode: 0, timedOut: false },
  { tool: 'ffuf', ms: 1000, exitCode: 1, timedOut: false },
  { tool: 'strings', ms: 500, exitCode: null, timedOut: true },
]

test('summarize counts calls, failures and quantiles', () => {
  const s = summarize(A)
  assert.equal(s.calls, 4)
  assert.equal(s.failures, 2)
  assert.equal(s.totalMs, 2000)
  assert.equal(s.p50, 300)
  assert.equal(s.byTool[0].tool, 'nmap')
  assert.equal(s.byTool[0].calls, 2)
})

test('parseLines skips malformed lines', () => {
  const parsed = parseLines('{"tool":"x","ms":1,"exitCode":0}\nnope\n\n{"tool":"y","ms":2,"exitCode":0}\n')
  assert.equal(parsed.length, 2)
})

test('compare reports deltas', () => {
  const b = summarize([{ tool: 'nmap', ms: 400, exitCode: 0, timedOut: false }])
  const c = compare(summarize(A), b, ['tools', 'bash'])
  assert.equal(c.delta.calls, 3)
  assert.ok(c.delta.totalMsPct > 0)
})
