import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../../plugins/cli-layer/index.mjs'

function fakeCtx({ existing = [] } = {}) {
  const state = { registered: [], disposed: 0 }
  return {
    state,
    ctx: {
      tools: {
        get: (name) => (existing.includes(name) ? { name } : undefined),
        register: (definition) => {
          state.registered.push(definition)
          return () => { state.disposed += 1 }
        },
      },
      effect: (fn) => fn(),
      subprocess: { spawn: () => { throw new Error('spawn not expected during registration') } },
    },
  }
}

test('registers the baseline tools on win32', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, {})
  assert.deepEqual(state.registered.map((d) => d.name), ['objdump', 'strings', 'tshark'])
  assert.equal(state.registered[0].parameters.additionalProperties, false)
  assert.equal(typeof state.registered[0].execute, 'function')
})

test('disable list skips a tool', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, { disable: ['strings'] })
  assert.deepEqual(state.registered.map((d) => d.name), ['objdump', 'tshark'])
})

test('enable list is an allowlist', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, { enable: ['tshark'] })
  assert.deepEqual(state.registered.map((d) => d.name), ['tshark'])
})

test('an already-registered name is skipped', () => {
  const { ctx, state } = fakeCtx({ existing: ['objdump'] })
  apply(ctx, {})
  assert.deepEqual(state.registered.map((d) => d.name), ['strings', 'tshark'])
})
