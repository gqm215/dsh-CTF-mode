import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../../plugins/cli-beta/index-full-lazy.mjs'

function fakeCtx() {
  const state = { included: undefined, registered: [] }
  const ctx = {
    get: () => undefined,
    subprocess: { spawn: () => { throw new Error('spawn is not used at registration time') } },
    tools: {
      include(registry) {
        state.included = registry
        return () => {}
      },
      register(definition) {
        state.registered.push(definition)
        return () => {}
      },
    },
    effect(fn) { return fn() },
  }
  return { ctx, state }
}

function withWin32(run) {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try { return run() } finally { Object.defineProperty(process, 'platform', { value: original }) }
}

function setup() {
  const { ctx, state } = fakeCtx()
  withWin32(() => apply(ctx, { sandbox: 'off', distro: 'kali-linux' }))
  return state
}

test('lazy row registers only the discovery tool with the tool service', () => {
  const state = setup()
  assert.equal(state.registered.length, 1)
  assert.equal(state.registered[0].name, 'cli_tools')
  assert.equal(state.included.getAll(undefined).length, 353)
})

test('no CLI tool is visible to an Agent until it is activated', () => {
  const state = setup()
  const agent = {}
  assert.deepEqual(state.included.getAll(agent).map((d) => d.name), [])
  assert.equal(state.included.get('objdump', agent), undefined)
  assert.equal(state.included.get('objdump', undefined)?.name, 'objdump')
})

test('cli_tools names activates only the named tools for that Agent', async () => {
  const state = setup()
  const agent = {}
  const other = {}
  const text = (await state.registered[0].execute({ names: ['objdump', 'strings'] }, { agent })).text
  assert.match(text, /Activated 2 CLI tools/)
  assert.deepEqual(state.included.getAll(agent).map((d) => d.name).sort(), ['objdump', 'strings'])
  assert.equal(state.included.get('objdump', agent)?.name, 'objdump')
  assert.deepEqual(state.included.getAll(other), [])
  // The returned schema is the real rich definition, not a stub.
  const props = state.included.get('objdump', agent).parameters.properties
  for (const field of ['file', 'mode', 'section']) assert.ok(field in props, field)
  assert.equal(state.included.get('objdump', agent).deferLoading, true)
})

test('cli_tools query activates a bounded set and r2 resolves to radare2', async () => {
  const state = setup()
  const agent = {}
  const result = (await state.registered[0].execute({ query: 'r2' }, { agent })).text
  assert.match(result, /radare2/)
  assert.ok(state.included.getAll(agent).some((d) => d.name === 'radare2'))
  const state2 = setup()
  const agent2 = {}
  const text = (await state2.registered[0].execute({ category: 'reverse', limit: 3 }, { agent: agent2 })).text
  assert.match(text, /Activated 3 CLI tools/)
  assert.equal(state2.included.getAll(agent2).length, 3)
})

test('unknown names and the no-argument index are reported without activating anything', async () => {
  const state = setup()
  const agent = {}
  const unknown = (await state.registered[0].execute({ names: ['definitely_not_a_tool'] }, { agent })).text
  assert.match(unknown, /Unknown CLI tool name/)
  assert.equal(state.included.getAll(agent).length, 0)
  const index = (await state.registered[0].execute({}, { agent })).text
  assert.match(index, /CLI tools are lazy-loaded/)
  assert.match(index, /reverse/)
  assert.equal(state.included.getAll(agent).length, 0)
})
