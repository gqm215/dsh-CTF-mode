/**
 * Self-test for plugins/wsl-bash.mjs — no DSH runtime required.
 *
 * Run: node tests/wsl-bash.selftest.mjs
 *
 * Covers the pure path/quoting rules, the platform guard, the "one global
 * bash" dedupe, distro resolution (default Kali, explicit `distro`, missing
 * distro failure), and the spawn contract (argv, cwd, output, exit code).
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

function fakeHandle({ stdout = '', stderr = '', exitCode = 0 } = {}) {
  return {
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done: Promise.resolve({ exitCode, signal: null }),
  }
}

function fakeCtx({
  existingBash = undefined,
  distros = ['kali-linux', 'Ubuntu-26.04', 'Ubuntu-22.04'],
  onCommand,
} = {}) {
  const state = { registered: [], disposed: 0, spawns: [] }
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
      spawn: (spec) => {
        state.spawns.push(spec)
        if (spec.argv[1] === '-l' && spec.argv[2] === '-q') {
          // `wsl -l -q` on this host is UTF-16LE; the plugin strips NULs.
          const text = distros.map((d) => d + '\u0000').join('\r\n') + '\r\n'
          return fakeHandle({ stdout: text })
        }
        return (onCommand ?? (() => fakeHandle({ stdout: 'ok' })))(spec)
      },
    },
  }
  return { ctx, state }
}

function install(ctx, config = {}) {
  withPlatform('win32', () => apply(ctx, config))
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

test('apply registers a global bash on win32 with a distro parameter', () => {
  const { ctx, state } = fakeCtx()
  install(ctx)
  assert.equal(state.registered.length, 1)
  const definition = state.registered[0]
  assert.equal(definition.name, 'bash')
  assert.match(definition.description, /kali-linux/)
  assert.ok(definition.parameters.properties.distro)
  assert.deepEqual(definition.parameters.required, ['command'])
})

test('apply is a no-op on non-Windows hosts', () => {
  const { ctx, state } = fakeCtx()
  withPlatform('linux', () => apply(ctx, {}))
  assert.equal(state.registered.length, 0)
})

test('apply skips when a global bash already exists (idempotent)', () => {
  const { ctx, state } = fakeCtx({ existingBash: { name: 'bash' } })
  install(ctx)
  assert.equal(state.registered.length, 0)
})

test('execute defaults to kali-linux and spawns wsl -d ... -e bash -c', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'hello\n' })
    },
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'echo hello' }, { signal: undefined })
  assert.equal(result.text, 'hello\n')
  assert.equal(seen.argv[0], 'C:\\Windows\\System32\\wsl.exe')
  assert.deepEqual(seen.argv.slice(1, 6), ['-d', 'kali-linux', '-e', 'bash', '-c'])
  assert.match(seen.argv[6], /echo hello$/)
  assert.ok(seen.cwd)
  assert.equal(seen.stdio.stdin, 'ignore')
})

test('execute passes an explicit distro through', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx)
  await state.registered[0].execute({ command: 'true', distro: 'Ubuntu-26.04' }, { signal: undefined })
  assert.equal(seen.argv[2], 'Ubuntu-26.04')
})

test('a bad distro fails loudly and lists installed distros without running the command', async () => {
  const { ctx, state } = fakeCtx()
  install(ctx)
  const before = state.spawns.length
  const result = await state.registered[0].execute(
    { command: 'touch /tmp/must-not-exist', distro: 'NoSuchDistro' },
    { signal: undefined },
  )
  assert.match(result.text, /^\[config error\] /)
  assert.match(result.text, /not installed; installed: kali-linux, Ubuntu-26\.04, Ubuntu-22\.04/)
  assert.doesNotMatch(result.text, /\[exit code:/)
  assert.equal(state.spawns.length, before + 1, 'only the distro list call happened')
})

test('a missing default falls back only through distroPreference', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    distros: ['Ubuntu-26.04'],
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx, { defaultDistro: 'kali-linux', distroPreference: ['Ubuntu-26.04'] })
  await state.registered[0].execute({ command: 'true' }, { signal: undefined })
  assert.equal(seen.argv[2], 'Ubuntu-26.04')
})

test('a missing default with no matching preference errors out', async () => {
  const { ctx, state } = fakeCtx({ distros: ['Ubuntu-26.04'] })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'true' }, { signal: undefined })
  assert.match(result.text, /^\[config error\] /)
  assert.match(result.text, /default distro 'kali-linux' is not installed/)
  assert.match(result.text, /Ubuntu-26\.04/)
  assert.doesNotMatch(result.text, /\[exit code:/)
})

test('a spawn failure is a config error, not an exit code', async () => {
  const { ctx, state } = fakeCtx({
    onCommand: () => {
      throw new Error('boom')
    },
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'true' }, { signal: undefined })
  assert.match(result.text, /^\[config error\] bash spawn failed: boom/)
  assert.doesNotMatch(result.text, /\[exit code:/)
})

test('execute prefixes cd for a non-/mnt workdir and appends exit code', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stderr: 'boom', exitCode: 2 })
    },
  })
  install(ctx)
  const result = await state.registered[0].execute(
    { command: 'pwd', workdir: '/home/godfather' },
    { signal: undefined },
  )
  assert.match(seen.argv[6], /cd '\/home\/godfather' && pwd$/)
  assert.equal(result.text, 'boom\n[exit code: 2]')
})

test('execute uses a Windows workdir as spawn cwd', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx)
  await state.registered[0].execute({ command: 'pwd', workdir: 'D:\\CTF' }, { signal: undefined })
  assert.equal(seen.cwd, 'D:\\CTF')
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
