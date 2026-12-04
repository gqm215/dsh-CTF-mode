import assert from 'node:assert/strict'
import test from 'node:test'
import { winSpecs } from '../../plugins/cli-layer/manifest-win.mjs'
import { createRunner } from '../../plugins/cli-layer/exec.mjs'
import { createEnvResolver } from '../../plugins/cli-layer/env.mjs'
import { makeDefinition } from '../../plugins/cli-layer/definition.mjs'
import { nodeSpawn } from './node-spawn.mjs'

const probes = {
  adb: ['version'],
  vmrun: [],
  jadx: ['--version'],
  es: ['-h'],
  cdb: ['-?'],
}

const runner = createRunner({ spawn: nodeSpawn })
const envFor = createEnvResolver({ runner, config: {} })

for (const spec of winSpecs) {
  if (spec.name === 'idat' || spec.name === 'efind') continue
  test(`launches ${spec.name} through the Windows seam`, async () => {
    const definition = makeDefinition(spec, runner, {}, envFor)
    const result = await definition.execute(
      { workdir: process.cwd(), argv: probes[spec.name] ?? ['--help'] },
      { signal: new AbortController().signal },
    )
    assert.equal(typeof result.text, 'string')
    assert.ok(!/spawn failed|ENOENT/i.test(result.text), `${spec.name}: ${result.text}`)
  })
}
