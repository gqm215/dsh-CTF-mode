/**
 * Self-test for plugins/wsl-bash.mjs — no DSH runtime required.
 *
 * Run: node tests/wsl-bash.selftest.mjs
 *
 * Covers the pure path/quoting rules, the platform guard, the "one global
 * bash" dedupe, distro resolution (default Kali, explicit `distro`, missing
 * distro failure), the spawn contract (argv, cwd, output, exit code), the
 * default `pipefail` wrapper (and its opt-out), and exit/signal/unavailable/
 * timeout status reporting (including partial output kept on timeout).
 */

import assert from 'node:assert/strict'
import { mntToWindows, planWorkdir, quoteBash, apply } from '../plugins/wsl-bash.mjs'

// The plugin's default PATH prefix; asserted literally so wrapper ordering is
// covered, not just the presence of a substring.
const DEFAULT_PATH_PREFIX =
  'export PATH="$HOME/CTF_Lab/Toolchain/bin:$HOME/.local/bin:$HOME/bin:$PATH"; '

let pass = 0
let fail = 0
async function test(name, fn) {
  try {
    await fn()
    pass += 1
    console.log('PASS', name)
  } catch (error) {
    fail += 1
    console.log('FAIL', name, '—', error && error.message)
  }
}

function countExitMarkers(text) {
  return (text.match(/\[exit code:/g) || []).length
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

function fakeHandle({ stdout = '', stderr = '', exitCode = 0, signal = null, done } = {}) {
  return {
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done: done ?? Promise.resolve({ exitCode, signal }),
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

await test('mntToWindows translates /mnt drives', () => {
  assert.equal(mntToWindows('/mnt/d/CTF/Test'), 'D:\\CTF\\Test')
  assert.equal(mntToWindows('/mnt/c/Users/Geqim'), 'C:\\Users\\Geqim')
  assert.equal(mntToWindows('/mnt/d'), undefined)
  assert.equal(mntToWindows('/home/x'), undefined)
  assert.equal(mntToWindows(undefined), undefined)
})

await test('planWorkdir routes Windows, /mnt, home and other Linux paths', () => {
  assert.deepEqual(planWorkdir('D:\\CTF\\Test'), { cwd: 'D:\\CTF\\Test', prefix: '' })
  assert.deepEqual(planWorkdir('D:/CTF/Test'), { cwd: 'D:/CTF/Test', prefix: '' })
  assert.deepEqual(planWorkdir('/mnt/d/CTF/Test'), { cwd: 'D:\\CTF\\Test', prefix: '' })
  assert.deepEqual(planWorkdir('/home/godfather'), { cwd: undefined, prefix: "cd '/home/godfather' && " })
  assert.deepEqual(planWorkdir('~'), { cwd: undefined, prefix: 'cd "$HOME" && ' })
  assert.deepEqual(planWorkdir('~/CTF_Lab'), { cwd: undefined, prefix: 'cd "$HOME"/\'CTF_Lab\' && ' })
})

await test('quoteBash escapes single quotes', () => {
  assert.equal(quoteBash("a'b"), "'a'\\''b'")
  assert.equal(quoteBash('plain'), "'plain'")
})

await test('apply registers a global bash on win32 with a distro parameter', () => {
  const { ctx, state } = fakeCtx()
  install(ctx)
  assert.equal(state.registered.length, 1)
  const definition = state.registered[0]
  assert.equal(definition.name, 'bash')
  assert.match(definition.description, /kali-linux/)
  assert.match(definition.description, /pipefail/)
  assert.ok(definition.parameters.properties.distro)
  assert.deepEqual(definition.parameters.required, ['command'])
})

await test('apply is a no-op on non-Windows hosts', () => {
  const { ctx, state } = fakeCtx()
  withPlatform('linux', () => apply(ctx, {}))
  assert.equal(state.registered.length, 0)
})

await test('apply skips when a global bash already exists (idempotent)', () => {
  const { ctx, state } = fakeCtx({ existingBash: { name: 'bash' } })
  install(ctx)
  assert.equal(state.registered.length, 0)
})

await test('execute defaults to kali-linux, enables pipefail, and reports [exit code: 0]', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'hello\n' })
    },
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'echo hello' }, { signal: undefined })
  // Success is shown explicitly, with no extra blank line after the output.
  assert.equal(result.text, 'hello\n[exit code: 0]')
  assert.equal(seen.argv[0], 'C:\\Windows\\System32\\wsl.exe')
  assert.deepEqual(seen.argv.slice(1, 6), ['-d', 'kali-linux', '-e', 'bash', '-c'])
  const wrapped = seen.argv[6]
  // pipefail comes after the PATH export and before the user's command.
  assert.equal(wrapped, DEFAULT_PATH_PREFIX + 'set -o pipefail; echo hello')
  assert.ok(wrapped.indexOf('export PATH=') < wrapped.indexOf('set -o pipefail'))
  assert.ok(wrapped.indexOf('set -o pipefail') < wrapped.indexOf('echo hello'))
  // pipefail only: no errexit / set -e style option is injected.
  assert.doesNotMatch(wrapped, /\berrexit\b/)
  assert.doesNotMatch(wrapped, /\bset\s+-[a-zA-Z]*e[a-zA-Z]*(?:\s|$)/)
  assert.ok(seen.cwd)
  assert.equal(seen.stdio.stdin, 'ignore')
})

await test('execute passes an explicit distro through and still reports exit 0', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'true', distro: 'Ubuntu-26.04' }, { signal: undefined })
  assert.equal(seen.argv[2], 'Ubuntu-26.04')
  assert.equal(result.text, 'ok\n[exit code: 0]')
})

await test('a bad distro fails loudly and lists installed distros without running the command', async () => {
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

await test('a missing default falls back only through distroPreference', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    distros: ['Ubuntu-26.04'],
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx, { defaultDistro: 'kali-linux', distroPreference: ['Ubuntu-26.04'] })
  const result = await state.registered[0].execute({ command: 'true' }, { signal: undefined })
  assert.equal(seen.argv[2], 'Ubuntu-26.04')
  assert.equal(result.text, 'ok\n[exit code: 0]')
})

await test('a missing default with no matching preference errors out', async () => {
  const { ctx, state } = fakeCtx({ distros: ['Ubuntu-26.04'] })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'true' }, { signal: undefined })
  assert.match(result.text, /^\[config error\] /)
  assert.match(result.text, /default distro 'kali-linux' is not installed/)
  assert.match(result.text, /Ubuntu-26\.04/)
  assert.doesNotMatch(result.text, /\[exit code:/)
})

await test('a spawn failure is a config error, not an exit code', async () => {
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

await test('a cd prefix keeps its && gate, then enables pipefail, then runs the command', async () => {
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
  const wrapped = seen.argv[6]
  // `cd ... && set -o pipefail && pwd`: a failed cd skips both the option and
  // the command (a `;` after pipefail would have run pwd anyway).
  assert.equal(wrapped, DEFAULT_PATH_PREFIX + "cd '/home/godfather' && set -o pipefail && pwd")
  assert.match(wrapped, /cd '\/home\/godfather' && set -o pipefail && pwd$/)
  assert.doesNotMatch(wrapped, /set -o pipefail;/)
  assert.equal(result.text, 'boom\n[exit code: 2]')
})

await test('execute uses a Windows workdir as spawn cwd and keeps the default wrapper', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'pwd', workdir: 'D:\\CTF' }, { signal: undefined })
  assert.equal(seen.cwd, 'D:\\CTF')
  assert.equal(seen.argv[6], DEFAULT_PATH_PREFIX + 'set -o pipefail; pwd')
  assert.equal(result.text, 'ok\n[exit code: 0]')
})

await test('config.pipefail=false disables the wrapper but keeps old cd/export behaviour', async () => {
  const seen = []
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen.push(spec)
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx, { pipefail: false })
  const definition = state.registered[0]

  const plain = await definition.execute({ command: 'echo hi' }, { signal: undefined })
  assert.equal(plain.text, 'ok\n[exit code: 0]')
  assert.equal(seen[0].argv[6], DEFAULT_PATH_PREFIX + 'echo hi')
  assert.doesNotMatch(seen[0].argv[6], /pipefail/)

  const inDir = await definition.execute({ command: 'pwd', workdir: '/home/godfather' }, { signal: undefined })
  assert.equal(inDir.text, 'ok\n[exit code: 0]')
  assert.equal(seen[1].argv[6], DEFAULT_PATH_PREFIX + "cd '/home/godfather' && pwd")
  assert.doesNotMatch(seen[1].argv[6], /pipefail/)
})

await test('pipefail is inserted after a custom pathPrefix and before the command', async () => {
  let seen
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      return fakeHandle({ stdout: 'ok' })
    },
  })
  install(ctx, { pathPrefix: 'export CUSTOM=1; ' })
  await state.registered[0].execute({ command: 'printf hi' }, { signal: undefined })
  assert.equal(seen.argv[6], 'export CUSTOM=1; set -o pipefail; printf hi')
})

await test('exit code 0 is shown even when the command produces no output, exactly once', async () => {
  const { ctx, state } = fakeCtx({
    onCommand: () => fakeHandle({ stdout: '', stderr: '', exitCode: 0 }),
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'true' }, { signal: undefined })
  assert.equal(result.text, '[exit code: 0]')
  assert.equal(countExitMarkers(result.text), 1)
})

await test('non-zero exit preserves stdout and stderr and appends the marker once', async () => {
  const { ctx, state } = fakeCtx({
    onCommand: () => fakeHandle({ stdout: 'out', stderr: 'err', exitCode: 7 }),
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'false' }, { signal: undefined })
  assert.equal(result.text, 'out\nerr\n[exit code: 7]')
  assert.equal(countExitMarkers(result.text), 1)
  assert.ok(result.text.endsWith('[exit code: 7]'))
})

await test('a signal without an exit code is reported as [signal: NAME]', async () => {
  const { ctx, state } = fakeCtx({
    onCommand: () => fakeHandle({ stdout: 'partial', exitCode: null, signal: 'SIGKILL' }),
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'sleep 60' }, { signal: undefined })
  assert.equal(result.text, 'partial\n[signal: SIGKILL]')
  assert.doesNotMatch(result.text, /\[exit code:/)
  assert.ok(result.text.endsWith('[signal: SIGKILL]'))
})

await test('a timed-out resolve keeps partial stdout/stderr and appends only [timed out after Nms]', async () => {
  let seen
  let settle
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      seen = spec
      const done = new Promise((resolve) => {
        // Kept ref'd so the event loop stays alive past the plugin's unref'd
        // timeout timer; the backend resolves late, after the abort.
        settle = setTimeout(() => resolve({ exitCode: null, signal: 'SIGTERM' }), 80)
      })
      return fakeHandle({ stdout: 'partial-out', stderr: 'partial-err', done })
    },
  })
  install(ctx)
  try {
    const result = await state.registered[0].execute({ command: 'sleep 10', timeoutMs: 20 }, { signal: undefined })
    // Output produced before the abort is kept; the late signal is not a status.
    assert.equal(result.text, 'partial-out\npartial-err\n[timed out after 20ms]')
    assert.doesNotMatch(result.text, /\[exit code:/)
    assert.doesNotMatch(result.text, /\[signal:/)
    assert.ok(result.text.endsWith('[timed out after 20ms]'))
    assert.equal(seen.signal.aborted, true)
  } finally {
    clearTimeout(settle)
  }
})

await test('a timed-out rejection still reads partial stdout/stderr and appends only [timed out after Nms]', async () => {
  let keepAlive
  const { ctx, state } = fakeCtx({
    onCommand: (spec) => {
      const done = new Promise((_resolve, reject) => {
        spec.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
      return fakeHandle({ stdout: 'partial-out', stderr: 'partial-err', done })
    },
  })
  install(ctx)
  // Keep the event loop alive until the plugin's unref'd timer aborts.
  keepAlive = setTimeout(() => {}, 2000)
  try {
    const result = await state.registered[0].execute({ command: 'sleep 10', timeoutMs: 20 }, { signal: undefined })
    assert.equal(result.text, 'partial-out\npartial-err\n[timed out after 20ms]')
    assert.doesNotMatch(result.text, /\[exit code:/)
    assert.doesNotMatch(result.text, /\[signal:/)
    assert.ok(result.text.endsWith('[timed out after 20ms]'))
  } finally {
    clearTimeout(keepAlive)
  }
})

await test('missing exitCode and signal keeps stdout and reports [exit status unavailable], never exit 0', async () => {
  let calls = 0
  const { ctx, state } = fakeCtx({
    onCommand: () => {
      calls += 1
      return calls === 1
        ? fakeHandle({ stdout: 'some output\n', exitCode: null, signal: null })
        : fakeHandle({ stdout: '', stderr: '', exitCode: null, signal: null })
    },
  })
  install(ctx)
  const withOutput = await state.registered[0].execute({ command: 'mystery-one' }, { signal: undefined })
  assert.equal(withOutput.text, 'some output\n[exit status unavailable]')
  assert.doesNotMatch(withOutput.text, /\[exit code:/)
  assert.ok(withOutput.text.endsWith('[exit status unavailable]'))

  const withoutOutput = await state.registered[0].execute({ command: 'mystery-two' }, { signal: undefined })
  assert.equal(withoutOutput.text, '[exit status unavailable]')
  assert.doesNotMatch(withoutOutput.text, /\[exit code:/)
})

await test('an exit marker already printed last by the command is not duplicated', async () => {
  const { ctx, state } = fakeCtx({
    onCommand: () => fakeHandle({ stdout: 'report\n[exit code: 3]\n', exitCode: 3 }),
  })
  install(ctx)
  const result = await state.registered[0].execute({ command: 'echo report; exit 3' }, { signal: undefined })
  assert.equal(result.text, 'report\n[exit code: 3]')
  assert.equal(countExitMarkers(result.text), 1)
  assert.ok(result.text.endsWith('[exit code: 3]'))
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
