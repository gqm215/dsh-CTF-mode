/**
 * Registration-cost and call-overhead bench for the cli-layer baseline.
 *
 * Run: node tools/cli-layer-bench.mjs
 * Writes: docs/v2/REGISTRATION-COST.md
 */

import { performance } from 'node:perf_hooks'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { wslSpecs } from '../plugins/cli-layer/manifest.mjs'
import { winSpecs } from '../plugins/cli-layer/manifest-win.mjs'
import { makeDefinition } from '../plugins/cli-layer/definition.mjs'
import { createRunner } from '../plugins/cli-layer/exec.mjs'
import { createEnvResolver } from '../plugins/cli-layer/env.mjs'
import { BrokerClient } from '../plugins/cli-layer/broker/client.mjs'
import { toPosix } from '../plugins/cli-layer/lib.mjs'
import { apply } from '../plugins/cli-layer/index.mjs'
import { nodeSpawn } from '../tests/cli-layer/node-spawn.mjs'

const all = [...wslSpecs, ...winSpecs]
const fakeSpawn = () => ({
  collected: {
    stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
    stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
  },
  done: Promise.resolve({ exitCode: 0, signal: null }),
  terminate() {},
})
const runner = createRunner({ spawn: fakeSpawn, config: {} })
const envFor = createEnvResolver({ runner, config: {} })

function synthetic(n) {
  const defs = []
  for (let i = 0; i < n; i += 1) {
    const spec = all[i % all.length]
    const copy = { ...spec, name: `${spec.name}-${i}` }
    defs.push(makeDefinition(copy, runner, {}, envFor, undefined))
  }
  return defs
}

function measure(fn, repeats = 5) {
  const samples = []
  for (let i = 0; i < repeats; i += 1) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  return { median: samples[Math.floor(samples.length / 2)], min: samples[0], max: samples[samples.length - 1] }
}

const schemaChars = (definition) => JSON.stringify({
  name: definition.name,
  description: definition.description,
  parameters: definition.parameters,
}).length

const rows = []
for (const n of [1, 10, 40, 100, 200]) {
  const defs = synthetic(n)
  const register = measure(() => {
    for (const definition of defs) {
      // mirrors one ctx.tools.register call without the real service
      JSON.stringify(definition.parameters)
    }
  })
  const chars = defs.reduce((sum, definition) => sum + schemaChars(definition), 0)
  const projection = measure(() => {
    JSON.stringify(defs.map((definition) => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    })))
  })
  rows.push({ n, registerMs: register.median, chars, tokens: chars / 3.5, projectionMs: projection.median })
}

// Real apply() over the shipped manifests.
let registered = 0
const fakeCtx = {
  tools: {
    get: () => undefined,
    register: () => { registered += 1; return () => {} },
  },
  effect: (fn) => fn(),
  subprocess: { spawn: fakeSpawn },
}
const applyMeasure = measure(() => {
  registered = 0
  apply(fakeCtx, { broker: 'off' })
})

// t_call: direct one-shot vs broker, /bin/true.
const realRunner = createRunner({ spawn: nodeSpawn, config: {} })
const cwd = process.cwd()
async function timeCall(fn, repeats = 30) {
  const samples = []
  for (let i = 0; i < repeats; i += 1) {
    const start = performance.now()
    await fn()
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  return {
    median: samples[Math.floor(samples.length / 2)],
    p95: samples[Math.floor(samples.length * 0.95)],
    min: samples[0],
  }
}

const direct = await timeCall(() => realRunner.run({
  side: 'wsl', binary: '/bin/true', argv: [], cwd, timeoutMs: 30000,
}))

const scriptPath = toPosix(fileURLToPath(new URL('../plugins/cli-layer/broker/broker.py', import.meta.url)))
const broker = new BrokerClient({ scriptPath })
let brokerCall
try {
  await broker.start()
  brokerCall = await timeCall(() => broker.request({
    binary: '/bin/true', argv: [], cwd: toPosix(cwd), timeoutMs: 30000,
  }))
} finally {
  broker.stop()
}

const lines = []
lines.push('# Registration cost — cli-layer baseline')
lines.push('')
lines.push(`Generated: ${new Date().toISOString()} · node ${process.version}`)
lines.push('')
lines.push('## Registration and schema size (synthetic N, shipped specs cycled)')
lines.push('')
lines.push('| N | register median | schema chars | schema tokens (chars/3.5) | schema projection median |')
lines.push('|---:|---:|---:|---:|---:|')
for (const row of rows) {
  lines.push(`| ${row.n} | ${row.registerMs.toFixed(3)} ms | ${row.chars} | ${Math.round(row.tokens)} | ${row.projectionMs.toFixed(3)} ms |`)
}
lines.push('')
lines.push(`Real apply() over ${all.length} shipped specs: **${applyMeasure.median.toFixed(3)} ms**, registrations=${registered}.`)
lines.push('')
lines.push('## Call overhead (no-op `/bin/true`, 30 samples)')
lines.push('')
lines.push('| path | median | p95 | min |')
lines.push('|---|---:|---:|---:|')
lines.push(`| direct (wsl -e env) | ${direct.median.toFixed(1)} ms | ${direct.p95.toFixed(1)} ms | ${direct.min.toFixed(1)} ms |`)
lines.push(`| broker (stdio) | ${brokerCall.median.toFixed(1)} ms | ${brokerCall.p95.toFixed(1)} ms | ${brokerCall.min.toFixed(1)} ms |`)
lines.push('')
lines.push('## Notes')
lines.push('')
lines.push('- `register` here measures schema JSON materialization per call, not the DSH tool-registry bookkeeping; the real `apply()` number is the row above.')
lines.push('- Schema tokens are estimated (chars/3.5); first-turn prompt usage should be measured live before/after mounting.')
lines.push('- Direct calls pay the per-call `wsl.exe` interop (~265 ms); the broker pays a pipe round-trip + fork/exec.')
lines.push('')

const out = fileURLToPath(new URL('../docs/v2/REGISTRATION-COST.md', import.meta.url))
writeFileSync(out, lines.join('\n'))
console.log(lines.join('\n'))
