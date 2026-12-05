import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../../plugins/cli-beta/index-full.mjs'
import { fullSpecs } from '../../plugins/cli-beta/full.mjs'

function fakeCtx() {
  const state = { registered: [], disposed: 0 }
  return {
    state,
    ctx: {
      get: () => undefined,
      tools: {
        get: () => undefined,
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

test('full row registers every spec exactly once', () => {
  const { ctx, state } = fakeCtx()
  const start = performance.now()
  apply(ctx, {})
  const elapsed = performance.now() - start
  console.log(`[full] registered=${state.registered.length} in ${elapsed.toFixed(1)} ms`)
  assert.equal(state.registered.length, fullSpecs.length)
  const names = new Set(state.registered.map((definition) => definition.name))
  assert.equal(names.size, fullSpecs.length)
  assert.ok(elapsed < 500, `registration too slow: ${elapsed} ms`)
})

test('disable list is honored at full scale', () => {
  const { ctx, state } = fakeCtx()
  apply(ctx, { disable: ['objdump', 'tshark', 'efind'] })
  assert.equal(state.registered.length, fullSpecs.length - 3)
})
