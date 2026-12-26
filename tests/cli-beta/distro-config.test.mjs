import assert from 'node:assert/strict'
import test from 'node:test'
import { specsForConfig } from '../../plugins/cli-beta/index-full.mjs'
import { fullSpecs, shapeSpecs } from '../../plugins/cli-beta/full.mjs'

test('the row-configured distro is authoritative for WSL specs', () => {
  const specs = specsForConfig({ distro: 'Ubuntu-24.04' })
  const wsl = specs.filter((spec) => spec.side === 'wsl')
  assert.ok(wsl.length > 0)
  for (const spec of wsl) assert.equal(spec.distro, 'Ubuntu-24.04', spec.name)
})

test('the default row distro is kali-linux', () => {
  const wsl = specsForConfig({}).filter((spec) => spec.side === 'wsl')
  assert.ok(wsl.length > 0)
  for (const spec of wsl) assert.equal(spec.distro, 'kali-linux', spec.name)
})

test('non-WSL specs keep their own runtime metadata', () => {
  const configured = specsForConfig({ distro: 'Ubuntu-24.04' })
  const original = new Map(fullSpecs.map((spec) => [spec.name, spec]))
  for (const spec of configured.filter((item) => item.side !== 'wsl')) {
    assert.equal(spec.distro, original.get(spec.name).distro, spec.name)
  }
})

test('a hot-shape configuration still maps every WSL spec', () => {
  const specs = specsForConfig({ hot: ['objdump'], distro: 'Ubuntu-24.04' })
  assert.equal(specs.length, fullSpecs.length)
  assert.equal(specs.length, shapeSpecs(['objdump']).length)
  for (const spec of specs.filter((item) => item.side === 'wsl')) {
    assert.equal(spec.distro, 'Ubuntu-24.04', spec.name)
  }
})
