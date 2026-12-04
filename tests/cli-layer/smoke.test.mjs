import assert from 'node:assert/strict'
import test from 'node:test'
import { createRunner } from '../../plugins/cli-layer/exec.mjs'
import { nodeSpawn } from './node-spawn.mjs'

const runner = createRunner({ spawn: nodeSpawn })

test('objdump --version runs through WSL direct', async () => {
  const result = await runner.run({ side: 'wsl', binary: 'objdump', argv: ['--version'], cwd: process.cwd() })
  assert.equal(result.exitCode, 0)
  assert.match(result.text, /GNU objdump/)
})

test('strings --version runs through WSL direct', async () => {
  const result = await runner.run({ side: 'wsl', binary: 'strings', argv: ['--version'], cwd: process.cwd() })
  assert.equal(result.exitCode, 0)
  assert.match(result.text, /GNU strings/)
})

test('tshark -v runs through WSL direct', async () => {
  const result = await runner.run({ side: 'wsl', binary: 'tshark', argv: ['-v'], cwd: process.cwd() })
  assert.equal(result.exitCode, 0)
  assert.match(result.text, /TShark/i)
})
