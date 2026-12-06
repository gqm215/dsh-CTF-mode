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
    const expected = spec.stdin ? ['argv', 'stdin'] : ['argv']
    assert.deepEqual(Object.keys(definition.parameters.properties), expected, spec.name)
    assert.ok(definition.description.includes('argv'), `${spec.name}: description hides the contract`)
    assert.ok(definition.description.length <= 120, `${spec.name}: lean description too long`)
    assert.equal(definition.parameters.additionalProperties, false)
  }
})

test('standard tools add timeout without a structured layer', () => {
  for (const spec of fullSpecs.filter((item) => item.shape === 'standard')) {
    const { definition } = surfaceOf(spec)
    const expected = spec.stdin ? ['argv', 'stdin', 'timeoutMs'] : ['argv', 'timeoutMs']
    assert.deepEqual(Object.keys(definition.parameters.properties).sort(), expected, spec.name)
  }
})

test('schema budget: 353 tools stay under 34k tokens', () => {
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
  assert.ok(tokens < 34000, `budget exceeded: ${tokens} tokens`)
  assert.ok(leanMax <= 360, `lean tool too large: ${leanMax}`)
  assert.ok(standardMax <= 480, `standard tool too large: ${standardMax}`)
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

test('lean description carries name, category, runtime and the argv contract', () => {
  const spec = fullSpecs.find((item) => item.shape === 'lean')
  const description = leanDescription(spec)
  const runtime = spec.side === 'win' ? 'Windows' : `WSL/${spec.distro}`
  assert.ok(description.startsWith(`${spec.name} — `), description)
  assert.ok(description.includes(`(${runtime})`), description)
  assert.ok(description.includes('argv verbatim, no shell'), description)
})

test('registration order encodes priority: rich, then standard, then lean', () => {
  const rank = { rich: 0, standard: 1, lean: 2 }
  for (let i = 1; i < fullSpecs.length; i += 1) {
    assert.ok(
      rank[fullSpecs[i].shape] >= rank[fullSpecs[i - 1].shape],
      `order broken at ${i}: ${fullSpecs[i - 1].name}(${fullSpecs[i - 1].shape}) before ${fullSpecs[i].name}(${fullSpecs[i].shape})`,
    )
  }
  for (const shape of ['rich', 'standard', 'lean']) {
    const names = fullSpecs.filter((spec) => spec.shape === shape).map((spec) => spec.name)
    assert.deepEqual(names, [...names].sort(), `${shape} group is not alphabetical`)
  }
})

test('curated tools that only exist in kali are routed there', () => {
  const byName = new Map(fullSpecs.map((spec) => [spec.name, spec]))
  const checksec = byName.get('checksec')
  assert.ok(checksec, 'checksec missing')
  assert.equal(checksec.distro, 'kali-linux')
  assert.ok(!checksec.description.includes('not installed'), 'stale availability text')
})

test('interactive tools are capped at 10s and stay marked', () => {
  const interactive = fullSpecs.filter((spec) => spec.interactive)
  assert.ok(interactive.length >= 8, `only ${interactive.length} interactive specs`)
  for (const spec of interactive) {
    const definition = makeDefinition(spec, fakeExecutor, {})
    assert.ok(definition.timeoutMs <= 10000, `${spec.name}: ${definition.timeoutMs}ms`)
  }
  assert.ok(interactive.some((spec) => spec.name === 'jd-gui'))
})

test('sanitized names explain what the binary is', () => {
  const byName = new Map(fullSpecs.map((spec) => [spec.name, spec]))
  const expectations = {
    r2: 'alias of radare2',
    rizin: 'radare2 fork',
    vol: 'alias of volatility3',
    python3_13: 'CPython 3.13',
    lua5_4: 'Lua 5.4',
    rip_pl: 'original name rip.pl',
    testssl_sh: 'original name testssl.sh',
  }
  for (const [name, needle] of Object.entries(expectations)) {
    const spec = byName.get(name)
    assert.ok(spec, `${name} missing`)
    assert.ok(leanDescription(spec).includes(needle), `${name}: ${leanDescription(spec)}`)
  }
})

test('surface defaults to rich for specs with structured params', () => {
  const view = surface({ name: 'x', side: 'wsl', params: { file: { type: 'string' } } })
  assert.equal(view.shape, 'rich')
  const lean = surface({ name: 'y', side: 'wsl', params: {} })
  assert.equal(lean.shape, 'lean')
})
