import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../../plugins/cli-layer/index.mjs'
import { wslSpecs } from '../../plugins/cli-layer/manifest.mjs'
import { winSpecs } from '../../plugins/cli-layer/manifest-win.mjs'

const total = wslSpecs.length + winSpecs.length

function fakeCtx({ existing = [] } = {}) {
  const state = { registered: [], options: [], disposed: 0 }
  return {
    state,
    ctx: {
      tools: {
        get: (name) => (existing.includes(name) ? { name } : undefined),
        register: (definition, options = {}) => {
          state.registered.push(definition)
          state.options.push(options)
          return () => { state.disposed += 1 }
        },
      },
      effect: (fn) => fn(),
      subprocess: { spawn: () => { throw new Error('spawn not expected during registration') } },
    },
  }
}

test('registers every WSL and Windows spec on win32', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, {})
  assert.equal(state.registered.length, total)
  assert.ok(state.registered.some((d) => d.name === 'objdump'))
  assert.ok(state.registered.some((d) => d.name === 'ghidra-headless'))
  assert.equal(state.registered[0].parameters.additionalProperties, false)
  assert.equal(typeof state.registered[0].execute, 'function')
})

test('disable list skips a tool', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, { disable: ['strings', 'nm'] })
  assert.equal(state.registered.length, total - 2)
  assert.ok(!state.registered.some((d) => d.name === 'strings'))
})

test('enable list is an allowlist', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, { enable: ['tshark'] })
  assert.deepEqual(state.registered.map((d) => d.name), ['tshark'])
})

test('an already-registered name is skipped', () => {
  const { ctx, state } = fakeCtx({ existing: ['objdump'] })
  apply(ctx, {})
  assert.equal(state.registered.length, total - 1)
  assert.ok(!state.registered.some((d) => d.name === 'objdump'))
})

test('scope ctf gates tools to the CTF preset', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, { scope: 'ctf' })
  const { when } = state.options[0]
  assert.equal(typeof when, 'function')
  assert.equal(when({ agent: { session: { header: { agentPreset: 'ctf' } } } }), true)
  assert.equal(when({ agent: { session: { header: { agentPreset: 'standard' } } } }), false)
})

test('default scope registers without a condition', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, {})
  assert.equal(state.options[0].when, undefined)
})
