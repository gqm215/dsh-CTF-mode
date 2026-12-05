import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, scopeWhen } from '../../plugins/cli-beta/index-full.mjs'

const activated = (agentPreset) => ({ agent: { session: { header: { agentPreset } } } })

function fakeCtx() {
  const entries = []
  return {
    entries,
    get: () => undefined,
    subprocess: { spawn: () => { throw new Error('spawn is not used at registration time') } },
    tools: {
      get: () => undefined,
      register(definition, options = {}) {
        entries.push({ definition, options })
        return () => {}
      },
    },
    effect(fn) {
      return fn()
    },
  }
}

/** Run `apply` as if on Windows, restoring the real platform afterwards. */
function withWin32(run) {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    return run()
  } finally {
    Object.defineProperty(process, 'platform', { value: original })
  }
}

test('scope ctf gates disclosure on the ctf agent preset', () => {
  const when = scopeWhen({ scope: 'ctf' })
  assert.equal(typeof when, 'function')
  assert.equal(when(activated('ctf')), true)
  assert.equal(when(activated('standard')), false)
  assert.equal(when(activated(undefined)), false)
  assert.equal(when(undefined), false)
  assert.equal(when({}), false)
})

test('no scope means no disclosure predicate', () => {
  assert.equal(scopeWhen({}), undefined)
  assert.equal(scopeWhen(undefined), undefined)
  assert.equal(scopeWhen({ scope: 'global' }), undefined)
})

test('bundle row registers the flat list and attaches the ctf predicate', () => {
  const ctx = fakeCtx()
  withWin32(() => apply(ctx, { scope: 'ctf', sandbox: 'off', distro: 'kali-linux' }))
  assert.equal(ctx.entries.length, 353)
  for (const { options } of ctx.entries) {
    assert.equal(typeof options.when, 'function')
    assert.equal(options.when(activated('ctf')), true)
    assert.equal(options.when(activated('standard')), false)
  }
})

test('without scope the row registers with no when option', () => {
  const ctx = fakeCtx()
  withWin32(() => apply(ctx, { sandbox: 'off', distro: 'kali-linux' }))
  assert.equal(ctx.entries.length, 353)
  for (const { options } of ctx.entries) {
    assert.deepEqual(options, {})
  }
})
