import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apply } from '../../plugins/cli-beta/index-full.mjs'

function fakeCtx() {
  const entries = []
  return {
    entries,
    get: () => undefined,
    subprocess: { spawn: () => { throw new Error('spawn is not used at registration time') } },
    tools: {
      register(definition) {
        entries.push(definition)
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

test('the flat row is a preset plugin entry, not a bundle-level row', () => {
  const yml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  assert.ok(!yml.includes('name: ./plugins/cli-beta/index-full.mjs'), 'top-level row is back')
  assert.ok(yml.includes('name: dsh-ctf-mode/cli-beta'))
  const preset = yml.indexOf('id: preset-ctf')
  const entry = yml.indexOf('name: dsh-ctf-mode/cli-beta')
  assert.ok(preset >= 0 && entry > preset, 'cli-full entry must sit inside preset-ctf.plugins')
})

test('the package exposes the dispatcher preset entry subpath', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.exports['./cli-beta'], './plugins/cli-beta/index-full-dispatch.mjs')
})

test('the row registers the flat list in the preset scope without the removed when option', () => {
  const ctx = fakeCtx()
  withWin32(() => apply(ctx, { sandbox: 'off', distro: 'kali-linux' }))
  assert.equal(ctx.entries.length, 353)
  assert.equal(new Set(ctx.entries.map((definition) => definition.name)).size, 353)
})
