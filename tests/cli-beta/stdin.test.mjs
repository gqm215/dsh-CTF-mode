import assert from 'node:assert/strict'
import test from 'node:test'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'
import { createExecutor } from '../../plugins/cli-beta/exec.mjs'
import { fullSpecs } from '../../plugins/cli-beta/full.mjs'
import { nodeSpawn } from '../cli-layer/node-spawn.mjs'

const config = { distro: 'kali-linux', sandbox: 'off' }
const executor = createExecutor({ spawn: nodeSpawn, config })
const env = { agent: { session: { header: { cwd: 'D:\\AI_Lab\\CTF_Agent' } } } }
const py = fullSpecs.find((spec) => spec.name === 'python3_13')

test('stdin reaches the process and stdout comes back', async () => {
  const definition = makeDefinition(py, executor, config)
  const result = await definition.execute({ argv: ['-c', 'import sys;print(sys.stdin.read().upper())'], stdin: 'hello' }, env)
  assert.equal(result.exitCode, 0)
  assert.equal(result.raw.trim(), 'HELLO')
})

test('without stdin the process sees EOF immediately', async () => {
  const definition = makeDefinition(py, executor, config)
  const result = await definition.execute({ argv: ['-c', 'import sys;print(len(sys.stdin.read()))'] }, env)
  assert.equal(result.raw.trim(), '0')
})

test('stdin is exposed in the schema only for the tools that read it', () => {
  assert.ok(py.stdin)
  const stdoutOnly = fullSpecs.find((spec) => spec.name === '7z')
  assert.equal(stdoutOnly.stdin, undefined)
})
