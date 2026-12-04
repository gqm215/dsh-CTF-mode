import assert from 'node:assert/strict'
import test from 'node:test'
import { createRunner } from '../../plugins/cli-layer/exec.mjs'
import { createBrokerPool } from '../../plugins/cli-layer/broker/pool.mjs'
import { nodeSpawn } from './node-spawn.mjs'

const exec = { agent: { session: { header: { id: 'test-root' } } } }

test('runner prefers the broker for WSL tools', async () => {
  const pool = createBrokerPool({ config: {} })
  const runner = createRunner({ spawn: nodeSpawn, config: {} })
  try {
    const result = await runner.run({
      side: 'wsl',
      binary: 'tshark',
      argv: ['-v'],
      cwd: process.cwd(),
      timeoutMs: 30000,
      broker: pool,
      exec,
    })
    assert.match(result.text, /TShark/i)
    assert.equal(result.exitCode, 0)
  } finally {
    pool.dispose()
  }
})

test('broker=off leaves the direct path in charge', async () => {
  const pool = createBrokerPool({ config: { broker: 'off' } })
  const result = await pool.run({ exec, binary: 'objdump', argv: ['--version'], cwd: process.cwd(), timeoutMs: 30000 })
  assert.equal(result, undefined)
  pool.dispose()
})
