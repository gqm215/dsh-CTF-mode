/** Manual broker smoke: start, exec, cancel, timeout, concurrency. */

import { fileURLToPath } from 'node:url'
import { BrokerClient } from '../../plugins/cli-layer/broker/client.mjs'
import { toPosix } from '../../plugins/cli-layer/lib.mjs'

const scriptPath = toPosix(fileURLToPath(new URL('../../plugins/cli-layer/broker/broker.py', import.meta.url)))
const cwd = toPosix(process.cwd())
const client = new BrokerClient({ scriptPath })

try {
  console.log('start', await client.start().then(() => 'ready'))
  const version = await client.request({ binary: 'objdump', argv: ['--version'], cwd, timeoutMs: 30000 })
  console.log('objdump:', version.text.split('\n')[0], 'exit', version.exitCode)

  const started = Date.now()
  const controller = new AbortController()
  const pending = client.request({ binary: 'sleep', argv: ['10'], cwd, timeoutMs: 30000, signal: controller.signal })
  setTimeout(() => controller.abort(), 150)
  const cancelled = await pending
  console.log('cancel:', JSON.stringify(cancelled.text), 'elapsed', Date.now() - started)

  const timed = await client.request({ binary: 'sleep', argv: ['10'], cwd, timeoutMs: 200 })
  console.log('timeout:', JSON.stringify(timed.text), 'elapsed', Date.now() - started)

  const parallel = await Promise.all(
    Array.from({ length: 4 }, () => client.request({ binary: 'sleep', argv: ['0.1'], cwd, timeoutMs: 10000 })),
  )
  console.log('parallel exits:', parallel.map((r) => r.exitCode).join(','))

  const missing = await client.request({ binary: 'definitely-not-a-tool', argv: [], cwd, timeoutMs: 5000 })
  console.log('missing:', missing.text)
} finally {
  client.stop()
}
