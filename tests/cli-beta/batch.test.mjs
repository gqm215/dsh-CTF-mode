import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../../plugins/cli-beta/index-full.mjs'
import { makeBatchDefinition } from '../../plugins/cli-beta/batch.mjs'
import { fullSpecs } from '../../plugins/cli-beta/full.mjs'

const specs = new Map(fullSpecs.map((spec) => [spec.name, spec]))

function fakeExecutor(stdout) {
  const calls = []
  return {
    calls,
    run: async (call) => {
      calls.push(call)
      return { stdout, stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }
    },
  }
}

test('batch sends one JSON payload and maps results back in order', async () => {
  const executor = fakeExecutor(JSON.stringify({ results: [{ i: 0, exit: 0, stdout: 'hi', stderr: '' }] }))
  const definition = makeBatchDefinition({ resolve: (name) => specs.get(name), executor, config: {} })
  const result = await definition.execute({ commands: [{ tool: '7z', argv: ['i'] }] })
  assert.equal(executor.calls.length, 1)
  const payload = JSON.parse(executor.calls[0].stdin)
  assert.equal(payload.length, 1)
  assert.equal(payload[0].argv[0], '7z')
  assert.equal(result.summary.startsWith('batch: 1/1 ok'), true)
  assert.match(result.raw, /hi/)
  assert.equal(result.facts.ok, 1)
})

test('an unknown tool fails only its own slot', async () => {
  const executor = fakeExecutor(JSON.stringify({ results: [{ i: 0, exit: 0, stdout: 'ok', stderr: '' }] }))
  const definition = makeBatchDefinition({ resolve: (name) => specs.get(name), executor, config: {} })
  const result = await definition.execute({ commands: [{ tool: 'nope', argv: [] }, { tool: '7z', argv: ['i'] }] })
  assert.match(result.raw, /unknown tool "nope"/)
  assert.equal(result.facts.ok, 1)
  assert.equal(result.facts.failed, 1)
})

test('commands for different distros are split into separate spawns', async () => {
  const executor = fakeExecutor(JSON.stringify({ results: [{ i: 0, exit: 0, stdout: '', stderr: '' }] }))
  const definition = makeBatchDefinition({ resolve: (name) => specs.get(name), executor, config: {} })
  await definition.execute({ commands: [{ tool: '7z', argv: [] }, { tool: 'nmap', argv: [] }] })
  assert.equal(executor.calls.length, 2)
})

test('the batch tool is registered only when the row asks for it', () => {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const makeCtx = (entries) => ({
      get: () => undefined,
      subprocess: { spawn: () => { throw new Error('no spawn at registration') } },
      tools: { get: () => undefined, register: (definition) => { entries.push(definition); return () => {} } },
      effect: (fn) => fn(),
    })
    const off = []
    apply(makeCtx(off), {})
    assert.equal(off.length, fullSpecs.length)

    const on = []
    apply(makeCtx(on), { batch: true })
    assert.equal(on.length, fullSpecs.length + 1)
    assert.equal(on.at(-1).name, 'batch')
  } finally {
    Object.defineProperty(process, 'platform', { value: original })
  }
})
