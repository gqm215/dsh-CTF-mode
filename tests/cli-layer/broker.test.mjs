import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { BrokerClient } from '../../plugins/cli-layer/broker/client.mjs'
import { toPosix } from '../../plugins/cli-layer/lib.mjs'

const scriptPath = toPosix(fileURLToPath(new URL('../../plugins/cli-layer/broker/broker.py', import.meta.url)))
const cwd = toPosix(process.cwd())

function client() {
  return new BrokerClient({ scriptPath })
}

test('broker runs a program and returns stdout + exit code', async () => {
  const broker = client()
  try {
    const result = await broker.request({ binary: 'objdump', argv: ['--version'], cwd, timeoutMs: 30000 })
    assert.equal(result.exitCode, 0)
    assert.match(result.text, /GNU objdump/)
  } finally {
    broker.stop()
  }
})

test('broker cancel returns quickly', async () => {
  const broker = client()
  try {
    const controller = new AbortController()
    const started = Date.now()
    const pending = broker.request({
      binary: 'sleep',
      argv: ['10'],
      cwd,
      timeoutMs: 30000,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 100)
    const result = await pending
    assert.match(result.text, /\[cancelled\]/)
    assert.ok(Date.now() - started < 3000)
  } finally {
    broker.stop()
  }
})

test('broker enforces its own timeout', async () => {
  const broker = client()
  try {
    const started = Date.now()
    const result = await broker.request({ binary: 'sleep', argv: ['10'], cwd, timeoutMs: 200 })
    assert.match(result.text, /\[timed out\]/)
    assert.ok(Date.now() - started < 3000)
  } finally {
    broker.stop()
  }
})

test('broker handles concurrent requests', async () => {
  const broker = client()
  try {
    const started = Date.now()
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        broker.request({ binary: 'sleep', argv: ['0.15'], cwd, timeoutMs: 10000 }),
      ),
    )
    assert.deepEqual(results.map((result) => result.exitCode), [0, 0, 0, 0])
    assert.ok(Date.now() - started < 2000)
  } finally {
    broker.stop()
  }
})

test('broker reports a missing executable as an error', async () => {
  const broker = client()
  try {
    const result = await broker.request({ binary: 'definitely-not-a-tool', argv: [], cwd, timeoutMs: 5000 })
    assert.match(result.text, /broker error/)
    assert.match(result.text, /No such file/)
  } finally {
    broker.stop()
  }
})
