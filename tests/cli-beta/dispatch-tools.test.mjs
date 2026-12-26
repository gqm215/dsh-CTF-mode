import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../../plugins/cli-beta/index-full-dispatch.mjs'

function fakeCtx() {
  const state = { registered: [] }
  const ctx = {
    get: () => undefined,
    subprocess: { spawn: () => { throw new Error('spawn is not used by schema/search') } },
    tools: {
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

test('dispatch row registers one stable CLI entry and no per-tool definitions', () => {
  const state = setup()
  assert.equal(state.registered.length, 1)
  assert.equal(state.registered[0].name, 'ctf_cli')
})

test('the entry has no activation limit and its search covers the full inventory', async () => {
  const tool = setup().registered[0]
  assert.equal('limit' in tool.parameters.properties, false)
  const text = (await tool.execute({ action: 'search', query: 'objdump' }, {})).text
  assert.match(text, /Matches \(/)
  assert.match(text, /\bobjdump\b/)
  const reverse = (await tool.execute({ action: 'search', category: 'reverse' }, {})).text
  assert.match(reverse, /Matches \([1-9][0-9]*\)/)
  assert.match(reverse, /objdump/)
})

test('schema returns the real structured parameters for a tool', async () => {
  const tool = setup().registered[0]
  const text = (await tool.execute({ action: 'schema', tool: 'objdump' }, {})).text
  assert.match(text, /Parameters JSON Schema/)
  assert.match(text, /"file"/)
  assert.match(text, /"headers"/)
})

test('unknown tools and empty search are reported without hiding other tools', async () => {
  const tool = setup().registered[0]
  const unknown = (await tool.execute({ action: 'run', tool: 'definitely_not_a_tool' }, {})).text
  assert.match(unknown, /Unknown CLI tool/)
  const index = (await tool.execute({ action: 'search' }, {})).text
  assert.match(index, /CTF CLI inventory: 353 tools/)
  assert.match(index, /reverse/)
})
