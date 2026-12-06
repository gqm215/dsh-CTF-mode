import assert from 'node:assert/strict'
import test from 'node:test'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'
import { fullSpecs } from '../../plugins/cli-beta/full.mjs'

test('a spec maxRaw wins over the 8KB default', async () => {
  const spec = fullSpecs.find((item) => item.name === 'nmap')
  const executor = { run: async () => ({ stdout: 'x'.repeat(40000), stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }) }
  const result = await makeDefinition(spec, executor, {}).execute({ argv: [] })
  assert.equal(result.raw.length, 32768)
  assert.ok(typeof result.artifact === 'string')
})

test('build receives { config } like the cli-layer contract', async () => {
  let seen
  const spec = {
    name: 'probe',
    side: 'wsl',
    shape: 'lean',
    params: {},
    build: (input, context) => {
      seen = context
      return { binary: '/bin/true', argv: [] }
    },
  }
  const executor = { run: async () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }) }
  await makeDefinition(spec, executor, { distro: 'kali-linux', marker: 'yes' }).execute({ argv: [] })
  assert.deepEqual(seen, { config: { distro: 'kali-linux', marker: 'yes' } })
})

test('scan and cracker tools get their timeout class', () => {
  const byName = new Map(fullSpecs.map((spec) => [spec.name, spec]))
  assert.equal(byName.get('nmap').timeoutMs, 300000)
  assert.equal(byName.get('john').timeoutMs, 1800000)
  assert.equal(byName.get('hashcat').timeoutMs, 1800000)
  assert.equal(byName.get('ffuf').timeoutMs, 300000)
  const definition = makeDefinition(byName.get('nmap'), { run: async () => ({}) }, {})
  assert.equal(definition.timeoutMs, 300000)
})
