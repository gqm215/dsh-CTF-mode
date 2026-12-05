import assert from 'node:assert/strict'
import test from 'node:test'
import { fullSpecs, fullStats } from '../../plugins/cli-beta/full.mjs'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'

const fakeExecutor = {
  run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }),
}

test('full inventory covers the installed CLI set', () => {
  assert.ok(fullSpecs.length >= 300, `only ${fullSpecs.length} specs`)
  assert.equal(fullStats.merged, fullSpecs.length)
  assert.ok(fullStats.bySide.wsl > 300)
  assert.ok(fullStats.bySide.win >= 10)
})

test('full inventory has unique names and valid specs', () => {
  const names = new Set()
  for (const spec of fullSpecs) {
    assert.ok(spec.name && spec.name.length > 0, 'empty name')
    assert.ok(!names.has(spec.name), `duplicate name ${spec.name}`)
    names.add(spec.name)
    assert.ok(spec.side === 'wsl' || spec.side === 'win', `${spec.name}: bad side`)
    assert.ok(['direct', 'fixed-pwsh', 'fixed-sh', 'python'].includes(spec.launcher ?? 'direct'), `${spec.name}: bad launcher`)
    assert.ok(typeof spec.description === 'string' && spec.description.length > 0, `${spec.name}: no description`)
    assert.ok(typeof spec.build === 'function', `${spec.name}: no build`)
    assert.ok(spec.params && typeof spec.params === 'object', `${spec.name}: no params`)
  }
})

test('no excluded inventory rows leaked in', () => {
  for (const spec of fullSpecs) {
    assert.ok(!spec.name.startsWith('base') || !/^base\d+$/.test(spec.name), spec.name)
    assert.ok(!/\/GUI\//.test(spec.binary ?? ''), spec.name)
    assert.ok(!/\.(cmd|bat|dll)$/i.test(spec.binary ?? ''), spec.name)
    assert.ok(!['python', 'python3', 'pipx', 'npm', 'docker'].includes(spec.name), spec.name)
  }
})

test('every full spec projects a valid tool definition', () => {
  let chars = 0
  for (const spec of fullSpecs) {
    const definition = makeDefinition(spec, fakeExecutor, {})
    assert.equal(definition.parameters.type, 'object')
    assert.equal(definition.output.schema.type, 'object')
    chars += JSON.stringify({ name: definition.name, description: definition.description, parameters: definition.parameters }).length
  }
  const tokens = Math.round(chars / 3.5)
  console.log(`[full] schema chars=${chars} tokens≈${tokens}`)
  assert.ok(tokens < 60000, `schema budget exceeded: ${tokens}`)
})
