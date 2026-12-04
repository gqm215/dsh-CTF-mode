import assert from 'node:assert/strict'
import test from 'node:test'
import { createRunner } from '../../plugins/cli-layer/exec.mjs'

function fakeHandle({ stdout = '', stderr = '', exitCode = 0 } = {}) {
  return {
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done: Promise.resolve({ exitCode, signal: null }),
    terminate() {},
  }
}

test('wsl launch uses --cd, env and argv only', async () => {
  let seen
  const runner = createRunner({ spawn: (spec) => { seen = spec; return fakeHandle({ stdout: 'ok' }) } })
  const result = await runner.run({
    side: 'wsl',
    binary: 'objdump',
    argv: ['-h', '/mnt/d/x'],
    cwd: 'D:\\CTF',
    env: { LD_LIBRARY_PATH: '.' },
  })
  assert.equal(result.text, 'ok')
  assert.deepEqual(seen.argv, [
    'C:\\Windows\\System32\\wsl.exe',
    '--cd', '/mnt/d/CTF',
    '-e', '/usr/bin/env',
    'LD_LIBRARY_PATH=.',
    'objdump', '-h', '/mnt/d/x',
  ])
  assert.equal(seen.cwd, 'D:\\CTF')
  assert.equal(seen.stdio.stdin, 'ignore')
})

test('windows launch spawns the executable directly', async () => {
  let seen
  const runner = createRunner({ spawn: (spec) => { seen = spec; return fakeHandle({ stdout: 'ok' }) } })
  await runner.run({ side: 'win', binary: 'C:\\Tools\\idat.exe', argv: ['-A'], cwd: 'D:\\CTF' })
  assert.deepEqual(seen.argv, ['C:\\Tools\\idat.exe', '-A'])
  assert.equal(seen.cwd, 'D:\\CTF')
})

test('non-zero exit is reported as a suffix', async () => {
  const runner = createRunner({ spawn: () => fakeHandle({ stderr: 'boom', exitCode: 2 }) })
  const result = await runner.run({ side: 'wsl', binary: 'x', argv: [] })
  assert.equal(result.text, 'boom\n[exit code: 2]')
  assert.equal(result.exitCode, 2)
})

test('timeout aborts and reports the limit', async () => {
  const runner = createRunner({
    spawn: (spec) => ({
      collected: {},
      done: new Promise((_resolve, reject) => {
        spec.signal.addEventListener('abort', () => reject(new Error('aborted')))
      }),
      terminate() {},
    }),
  })
  const result = await runner.run({ side: 'wsl', binary: 'sleep', argv: ['10'], timeoutMs: 10 })
  assert.equal(result.timedOut, true)
  assert.match(result.text, /timed out after 10ms/)
})
