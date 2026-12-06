import assert from 'node:assert/strict'
import test from 'node:test'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'
import { fullSpecs } from '../../plugins/cli-beta/full.mjs'

const base = { stdout: '', stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }

test('a missing binary becomes an actionable summary', async () => {
  const spec = fullSpecs.find((item) => item.name === 'checksec')
  const executor = { run: async () => ({ ...base, exitCode: 127, stderr: "env: 'checksec': No such file or directory" }) }
  const result = await makeDefinition(spec, executor, {}).execute({ argv: [] })
  assert.match(result.summary, /binary not found in kali-linux/)
  assert.match(result.summary, /checksec/)
  assert.equal(result.exitCode, 127)
})

test('an interactive tool that never exits says so', async () => {
  const spec = fullSpecs.find((item) => item.interactive)
  const executor = { run: async () => ({ ...base, exitCode: null, timedOut: true }) }
  const result = await makeDefinition(spec, executor, {}).execute({ argv: [] })
  assert.match(result.summary, /interactive tool did not exit/)
})

test('a timeout becomes a clear summary', async () => {
  const spec = fullSpecs.find((item) => item.name === '7z')
  const executor = { run: async () => ({ ...base, exitCode: null, timedOut: true }) }
  const result = await makeDefinition(spec, executor, {}).execute({ argv: [] })
  assert.match(result.summary, /timed out after \d+ms/)
})

test('a spawn failure becomes a clear summary', async () => {
  const spec = fullSpecs.find((item) => item.name === '7z')
  const executor = { run: async () => ({ ...base, exitCode: null, stderr: 'spawn failed: ENOENT' }) }
  const result = await makeDefinition(spec, executor, {}).execute({ argv: [] })
  assert.match(result.summary, /could not start/)
})
