/**
 * Self-test for plugins/wsl-bash.mjs — no DSH runtime required.
 *
 * Run: node tests/wsl-bash.selftest.mjs
 *
 * Covers the pure path/quoting rules, the platform guard, the "one global
 * bash" dedupe, and the spawn contract (argv, cwd, output, exit code).
 */

import assert from 'node:assert/strict'
import { mntToWindows, planWorkdir, quoteBash, apply } from '../plugins/wsl-bash.mjs'

let pass = 0
let fail = 0
function test(name, fn) {
  try {
    fn()
    pass += 1
    console.log('PASS', name)
  } catch (error) {
    fail += 1
    console.log('FAIL', name, '—', error && error.message)
  }
}

function withPlatform(platform, fn) {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    return fn()
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true })
  }
}

function fakeCtx({ existingBash = undefined, spawn } = {}) {
  const state = { registered: [], disposed: 0 }
  const ctx = {
    tools: {
      get: (name) => (name === 'bash' ? existingBash : undefined),
      register: (definition) => {
        state.registered.push(definition)
        return () => { state.disposed += 1 }
      },
    },
    effect: (fn) => fn(),
    subprocess: {
      resolveExecutable: async (p) => p,
      spawn: spawn ?? (() => {
        throw new Error('spawn not stubbed')
      }),
    },
  }
  return { ctx, state }
}

function fakeHandle({ stdout = '', stderr = '', exitCode = 0 } = {}) {
  return {
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done: Promise.resolve({ exitCode, signal: null }),
  }
}

test('mntToWindows translates /mnt drives', () => {
  assert.equal(mntToWindows('/mnt/d/CTF/Test'), 'D:\\CTF\\Test')
  assert.equal(mntToWindows('/mnt/c/Users/Geqim'), 'C:\\Users\\Geqim')
  assert.equal(mntToWindows('/mnt/d'), undefined)
  assert.equal(mntToWindows('/home/x'), undefined)
  assert.equal(mntToWindows(undefined), undefined)
})

test('planWorkdir routes Windows, /mnt, home and other Linux paths', () => {
  assert.deepEqual(planWorkdir('D:\\CTF\\Test'), { cwd: 'D:\\CTF\\Test', prefix: '' })
  assert.deepEqual(planWorkdir('D:/CTF/Test'), { cwd: 'D:/CTF/Test', prefix: '' })
  assert.deepEqual(planWorkdir('/mnt/d/CTF/Test'), { cwd: 'D:\\CTF\\Test', prefix: '' })
  assert.deepEqual(planWorkdir('/home/godfather'), { cwd: undefined, prefix: "cd '/home/godfather' && " })
  assert.deepEqual(planWorkdir('~'), { cwd: undefined, prefix: 'cd "$HOME" && ' })
  assert.deepEqual(planWorkdir('~/CTF_Lab'), { cwd: undefined, prefix: 'cd "$HOME"/\'CTF_Lab\' && ' })
})

test('quoteBash escapes single quotes', () => {
  assert.equal(quoteBash("a'b"), "'a'\\''b'")
  assert.equal(quoteBash('plain'), "'plain'")
})

test('apply registers a global bash on win32', () => {
  const { ctx, state } = fakeCtx()
  withPlatform('win32', () => apply(ctx, {}))
  assert.equal(state.registered.length, 1)
  assert.equal(state.registered[0].name, 'bash')
  assert.match(state.registered[0].description, /WSL/)
  assert.deepEqual(state.registered[0].parameters.required, ['command'])
})

test('apply is a no-op on non-Windows hosts', () => {
  const { ctx, state } = fakeCtx()
  withPlatform('linux', () => apply(ctx, {}))
  assert.equal(state.registered.length, 0)
})

test('apply skips when a global bash already exists (idempotent)', () => {
  const { ctx, state } = fakeCtx({ existingBash: { name: 'bash' } })
  withPlatform('win32', () => apply(ctx, {}))
  assert.equal(state.registered.length, 0)
})

test('execute spawns wsl.exe -e bash -c and returns stdout + exit code', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    spawn: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'hello\n' })
    },
  })
  withPlatform('win32', () => apply(ctx, {}))
  const definition = state.registered[0]
  const result = await definition.execute({ command: 'echo hello' }, { signal: undefined })
  assert.equal(result.text, 'hello\n')
  assert.equal(seen.argv[0], 'C:\\Windows\\System32\\wsl.exe')
  assert.deepEqual(seen.argv.slice(1, 4), ['-e', 'bash', '-c'])
  assert.match(seen.argv[4], /echo hello$/)
  assert.ok(seen.cwd)
  assert.equal(seen.stdio.stdin, 'ignore')
})

test('execute prefixes cd for a non-/mnt workdir and appends exit code', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    spawn: (spec) => {
      seen = spec
      return fakeHandle({ stderr: 'boom', exitCode: 2 })
    },
  })
  withPlatform('win32', () => apply(ctx, {}))
  const definition = state.registered[0]
  const result = await definition.execute(
    { command: 'pwd', workdir: '/home/godfather' },
    { signal: undefined },
  )
  assert.match(seen.argv[4], /cd '\/home\/godfather' && pwd$/)
  assert.equal(result.text, 'boom\n[exit code: 2]')
})

test('execute uses a Windows workdir as spawn cwd', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    spawn: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  withPlatform('win32', () => apply(ctx, {}))
  const definition = state.registered[0]
  await definition.execute({ command: 'pwd', workdir: 'D:\\CTF' }, { signal: undefined })
  assert.equal(seen.cwd, 'D:\\CTF')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
