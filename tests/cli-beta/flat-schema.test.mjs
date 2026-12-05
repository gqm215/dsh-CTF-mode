import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_HOT, fullSpecs, fullStats, shapeSpecs } from '../../plugins/cli-beta/full.mjs'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'
import { leanDescription, surface } from '../../plugins/cli-beta/schema.mjs'

const fakeExecutor = {
  run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }),
}

function surfaceOf(spec) {
  const definition = makeDefinition(spec, fakeExecutor, {})
  return {
    definition,
    chars: JSON.stringify({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }).length,
  }
}

const VALID_NAME = /^[a-zA-Z0-9_-]+$/

test('flat disclosure: one list, every tool registered, no tiers in the path', () => {
  assert.equal(fullSpecs.length, 353)
  assert.equal(fullStats.merged, 353)
  const names = new Set()
  for (const spec of fullSpecs) {
    assert.ok(VALID_NAME.test(spec.name), `invalid tool name: ${spec.name}`)
    assert.ok(!names.has(spec.name), `duplicate ${spec.name}`)
    names.add(spec.name)
    assert.ok(['rich', 'standard', 'lean'].includes(spec.shape), `${spec.name}: shape ${spec.shape}`)
  }
  // Shape is per-tool depth; it never changes the set that is registered.
  assert.equal(shapeSpecs([]).length, fullSpecs.length)
  assert.deepEqual(
    shapeSpecs([]).map((spec) => spec.name).sort(),
    fullSpecs.map((spec) => spec.name).sort(),
  )
})

test('shape counts add up to the whole inventory', () => {
  const { rich, standard, lean } = fullStats.byShape
  assert.equal(rich + standard + lean, fullSpecs.length)
  assert.equal(rich, 37)
  assert.equal(standard, 41)
})

test('core tools keep a structured semantic layer', () => {
  for (const spec of fullSpecs.filter((item) => item.shape === 'rich')) {
    const { definition } = surfaceOf(spec)
    const keys = Object.keys(definition.parameters.properties)
    assert.ok(keys.includes('argv'), `${spec.name}: no argv escape hatch`)
    assert.ok(keys.length > 1, `${spec.name}: rich tool with no structured field`)
    assert.ok(definition.description.length >= 45, `${spec.name}: rich description too thin`)
  }
})

test('lean tools carry argv only and say so', () => {
  for (const spec of fullSpecs.filter((item) => item.shape === 'lean')) {
    const { definition } = surfaceOf(spec)
    assert.deepEqual(Object.keys(definition.parameters.properties), ['argv'], spec.name)
    assert.ok(definition.description.includes('argv'), `${spec.name}: description hides the contract`)
    assert.ok(definition.description.length <= 120, `${spec.name}: lean description too long`)
    assert.equal(definition.parameters.additionalProperties, false)
  }
})

test('standard tools add timeout without a structured layer', () => {
  for (const spec of fullSpecs.filter((item) => item.shape === 'standard')) {
    const { definition } = surfaceOf(spec)
    assert.deepEqual(Object.keys(definition.parameters.properties).sort(), ['argv', 'timeoutMs'], spec.name)
  }
})

test('schema budget: 353 tools stay under 33k tokens', () => {
  let chars = 0
  let leanMax = 0
  let standardMax = 0
  for (const spec of fullSpecs) {
    const { chars: size } = surfaceOf(spec)
    chars += size
    if (spec.shape === 'lean') leanMax = Math.max(leanMax, size)
    if (spec.shape === 'standard') standardMax = Math.max(standardMax, size)
  }
  const tokens = Math.round(chars / 3.5)
  console.log(`[flat] chars=${chars} tokens≈${tokens} leanMax=${leanMax} standardMax=${standardMax}`)
  assert.ok(tokens < 33000, `budget exceeded: ${tokens} tokens`)
  assert.ok(leanMax <= 300, `lean tool too large: ${leanMax}`)
  assert.ok(standardMax <= 400, `standard tool too large: ${standardMax}`)
})

test('argv reaches the executor unchanged for a lean tool', async () => {
  const spec = fullSpecs.find((item) => item.shape === 'lean' && item.side === 'wsl')
  assert.ok(spec, 'no lean wsl spec')
  const seen = []
  const executor = {
    run: async (call) => {
      seen.push(call)
      return { stdout: 'ok', stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }
    },
  }
  const definition = makeDefinition(spec, executor, {})
  const payload = ['--help', 'a b; $(id)', '--', '']
  await definition.execute({ argv: payload })
  assert.deepEqual(seen[0].argv, payload)
  assert.equal(seen[0].spec.binary, spec.binary)
})

test('lean calls skip the artifact write when raw is complete', async () => {
  const spec = fullSpecs.find((item) => item.shape === 'lean')
  const executor = {
    run: async () => ({ stdout: 'short', stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }),
  }
  const result = await makeDefinition(spec, executor, {}).execute({ argv: [] })
  assert.equal(result.artifact, undefined)
  assert.equal(result.raw, 'short')
})

test('lean calls keep the artifact when raw is truncated', async () => {
  const spec = fullSpecs.find((item) => item.shape === 'lean')
  const executor = {
    run: async () => ({ stdout: 'x'.repeat(400), stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }),
  }
  const result = await makeDefinition(spec, executor, { maxRaw: 100 }).execute({ argv: [] })
  assert.ok(typeof result.artifact === 'string' && result.artifact.length > 0)
})

test('hot set never leaks a name outside the inventory and never includes core', () => {
  const byName = new Map(fullSpecs.map((spec) => [spec.name, spec]))
  for (const name of DEFAULT_HOT) {
    const spec = byName.get(name)
    if (!spec) continue
    assert.notEqual(spec.shape, 'rich', `${name}: core tool forced to standard`)
    assert.equal(spec.shape, 'standard', `${name}: hot name not shaped standard`)
  }
  assert.equal(DEFAULT_HOT.filter((name) => !byName.has(name)).length, 0)
})

test('lean description is deterministic', () => {
  const spec = fullSpecs.find((item) => item.shape === 'lean')
  assert.equal(leanDescription(spec), `${spec.name} (${spec.side === 'win' ? 'Windows' : `WSL/${spec.distro}`}). argv verbatim, no shell.`)
})

test('surface defaults to rich for specs with structured params', () => {
  const view = surface({ name: 'x', side: 'wsl', params: { file: { type: 'string' } } })
  assert.equal(view.shape, 'rich')
  const lean = surface({ name: 'y', side: 'wsl', params: {} })
  assert.equal(lean.shape, 'lean')
})
