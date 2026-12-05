import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createExecutor } from '../../plugins/cli-beta/exec.mjs'
import { toPosix } from '../../plugins/cli-layer/lib.mjs'
import { nodeSpawn } from '../cli-layer/node-spawn.mjs'

const probe = fileURLToPath(new URL('../../plugins/cli-beta/probe/', import.meta.url))
const py = toPosix(probe + 'argv_echo.py')
const sh = toPosix(probe + 'argv_echo.sh')
const ps1 = probe + 'argv_echo.ps1'
const executor = createExecutor({ spawn: nodeSpawn, config: {} })

const payloads = [
  'plain',
  'with space',
  'a && b',
  'semi; colon',
  '$HOME',
  '`id`',
  'star * question ?',
  'quote"double',
  "quote'single",
  '中文 payload',
  'newline\ninside',
  '; rm -rf /',
]

async function echoArgs(spec) {
  const result = await executor.run({ spec, cwd: process.cwd(), timeoutMs: 30000 })
  assert.equal(result.exitCode, 0, result.stderr)
  return JSON.parse(result.stdout).args
}

test('direct WSL preserves every payload as one argv element', async () => {
  const got = await echoArgs({
    side: 'wsl',
    launcher: 'direct',
    binary: '/usr/bin/env',
    argv: ['python3', py, ...payloads],
  })
  assert.deepEqual(got, payloads)
})

test('fixed-sh preserves every payload as one argv element', async () => {
  const got = await echoArgs({ side: 'wsl', launcher: 'fixed-sh', script: sh, argv: payloads })
  assert.deepEqual(got, payloads)
})

test('python launcher preserves every payload as one argv element', async () => {
  const got = await echoArgs({ side: 'wsl', launcher: 'python', script: py, argv: payloads })
  assert.deepEqual(got, payloads)
})

test('fixed-pwsh preserves every payload as one argv element', async () => {
  const got = await echoArgs({ side: 'win', launcher: 'fixed-pwsh', script: ps1, argv: payloads })
  assert.deepEqual(got, payloads)
})
