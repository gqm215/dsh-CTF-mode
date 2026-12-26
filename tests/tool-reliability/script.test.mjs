/**
 * run_script (tool-reliability) tests — no DSH runtime required.
 *
 * Run (Linux):   /usr/bin/node --test tests/tool-reliability/script.test.mjs
 * Run (Windows): "/mnt/c/Program Files/nodejs/node.exe" --test tests/tool-reliability/script.test.mjs
 *
 * The same file runs on both platforms: under Linux it exercises the native
 * bash/python3 path; under Windows node it exercises the real WSL bridge
 * (`wsl.exe -d kali-linux ...`), including a Chinese workdir.
 *
 * The local adapter below implements the ctx.subprocess.spawn contract used by
 * the plugin (collect + spill + abort -> process-group kill) over
 * node:child_process, so the end-to-end tests run real interpreters.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn as spawnChild } from 'node:child_process'
import {
  closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, writeSync,
} from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  apply,
  createRunScriptDefinition,
  inject,
  name as pluginName,
  runScriptOutputSchema,
  runScriptParameters,
} from '../../plugins/tool-reliability/index.mjs'
import {
  createScriptRunner,
  normalizeScriptConfig,
  planScriptInvocation as planFromScript,
  validateScriptArgs,
} from '../../plugins/tool-reliability/script.mjs'
import {
  createProcessRunner,
  envPairs,
  planScriptInvocation,
  scriptExtension,
  windowsPathToWslPath,
  wslPathToWindows,
} from '../../plugins/tool-reliability/runtime.mjs'
import { makeToolResult } from '../../plugins/tool-reliability/result.mjs'

const IS_WINDOWS = process.platform === 'win32'
const DOMAIN = IS_WINDOWS ? 'wsl:kali-linux' : 'linux'

// ---------------------------------------------------------------------------
// ctx.subprocess.spawn adapter over real child processes
// ---------------------------------------------------------------------------

let providerSpillSeq = 0

/** Bounded tail collector with the provider's lazy full-stream spill semantics. */
class TestCollector {
  constructor(maxBytes, spill, dir, label) {
    this.maxBytes = maxBytes
    this.spillLimit = spill && typeof spill.maxBytes === 'number' ? spill.maxBytes : undefined
    this.dir = dir
    this.label = label
    this.chunks = []
    this.bytes = 0
    this.total = 0
    this.dropped = false
    this.fd = undefined
    this.file = undefined
    this.disabled = this.spillLimit === undefined
  }

  push(chunk) {
    this.total += chunk.length
    const overflows = this.bytes + chunk.length > this.maxBytes
    if (!this.disabled && (overflows || this.fd !== undefined)) this.#spill(chunk)
    this.chunks.push(chunk)
    this.bytes += chunk.length
    while (this.bytes > this.maxBytes) {
      const head = this.chunks[0]
      const excess = this.bytes - this.maxBytes
      if (head.length <= excess) {
        this.chunks.shift()
        this.bytes -= head.length
      } else {
        this.chunks[0] = head.subarray(excess)
        this.bytes -= excess
      }
      this.dropped = true
    }
  }

  #spill(chunk) {
    if (this.total > this.spillLimit) {
      this.#discard()
      return
    }
    try {
      if (this.fd === undefined) {
        this.file = path.join(this.dir, `provider-${process.pid}-${++providerSpillSeq}-${this.label}.log`)
        this.fd = openSync(this.file, 'wx', 0o600)
        for (const prior of this.chunks) writeSync(this.fd, prior)
      }
      writeSync(this.fd, chunk)
    } catch {
      this.#discard()
    }
  }

  #discard() {
    try {
      if (this.fd !== undefined) closeSync(this.fd)
    } catch { /* already closed */ }
    if (this.file !== undefined) {
      try { unlinkSync(this.file) } catch { /* already gone */ }
    }
    this.fd = undefined
    this.file = undefined
    this.disabled = true
  }

  finalize() {
    try {
      if (this.fd !== undefined) closeSync(this.fd)
    } catch { /* already closed */ }
    this.fd = undefined
  }

  readFrom(offset = 0) {
    const windowStart = this.total - this.bytes
    const buffer = Buffer.concat(this.chunks, this.bytes)
    const localStart = Math.max(0, offset - windowStart)
    return {
      text: buffer.subarray(localStart).toString('utf8'),
      nextOffset: this.total,
      lossy: offset < windowStart,
      ...(this.file !== undefined ? { spillPath: this.file } : {}),
    }
  }
}

function killTree(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return
  if (IS_WINDOWS) {
    try {
      spawnChild('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch { /* fall through */ }
    try { child.kill() } catch { /* already gone */ }
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch {
    try { child.kill(signal) } catch { /* already gone */ }
  }
}

/** Create a spawn(spec) adapter and its private provider spill directory. */
function createNodeSpawn() {
  const spillDir = mkdtempSync(path.join(tmpdir(), 'dsh-script-provider-'))
  const launches = []

  function spawn(spec) {
    const outMode = spec.stdio && spec.stdio.stdout
    const errMode = spec.stdio && spec.stdio.stderr
    const stdinMode = spec.stdio && spec.stdio.stdin
    const stdinData = typeof stdinMode === 'object' && stdinMode !== null ? stdinMode.data : undefined
    const child = spawnChild(spec.argv[0], spec.argv.slice(1), {
      cwd: spec.cwd,
      env: { ...process.env, ...(spec.env || {}) },
      stdio: [stdinMode === 'ignore' || stdinMode === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      detached: !IS_WINDOWS,
      windowsHide: true,
    })
    launches.push({ spec, child })

    const stdout = new TestCollector(outMode && typeof outMode === 'object' ? outMode.maxBytes : 0, outMode && outMode.spill, spillDir, 'stdout')
    const stderr = new TestCollector(errMode && typeof errMode === 'object' ? errMode.maxBytes : 0, errMode && errMode.spill, spillDir, 'stderr')
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    if (child.stdin) {
      child.stdin.on('error', () => { /* child exited before reading stdin (EPIPE) */ })
      if (stdinMode !== 'ignore' && stdinMode !== undefined) child.stdin.end(stdinData === undefined ? '' : stdinData)
    }

    let settled = false
    let escalation
    const terminate = () => {
      if (settled) return
      killTree(child, 'SIGTERM')
      const grace = Number.isFinite(spec.graceMs) && spec.graceMs > 0 ? spec.graceMs : 3000
      if (escalation === undefined) {
        escalation = setTimeout(() => {
          if (!settled) killTree(child, 'SIGKILL')
        }, grace)
        escalation.unref?.()
      }
    }
    if (spec.signal) {
      if (spec.signal.aborted) terminate()
      else spec.signal.addEventListener('abort', terminate, { once: true })
    }

    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      clearTimeout(escalation)
      stdout.finalize()
      stderr.finalize()
      spec.signal?.removeEventListener?.('abort', terminate)
    }
    const done = new Promise((resolve, reject) => {
      let spawnError
      child.on('error', (error) => {
        spawnError = error
        if (settled) return
        settled = true
        finish()
        reject(error)
      })
      child.on('close', (exitCode, signal) => {
        if (settled) return
        settled = true
        finish()
        if (spawnError) return
        // For detached children Node reports (code, signal) directly.
        resolve({ exitCode: typeof exitCode === 'number' ? exitCode : null, signal: signal ?? null })
      })
    })

    return {
      collected: {
        stdout: { readFrom: (offset) => stdout.readFrom(offset) },
        stderr: { readFrom: (offset) => stderr.readFrom(offset) },
      },
      done,
      terminate,
      waitForExit: async () => true,
    }
  }

  return {
    spawn,
    launches,
    spillDir,
    cleanup: () => rmSync(spillDir, { recursive: true, force: true }),
  }
}

// ---------------------------------------------------------------------------
// Fake ctx / helpers
// ---------------------------------------------------------------------------

function createFakeCtx(spawn) {
  const state = { registered: [], disposed: 0 }
  const ctx = {
    tools: {
      get: (toolName) => state.registered.find((entry) => entry.name === toolName),
      register: (definition) => {
        state.registered.push(definition)
        return () => { state.disposed += 1 }
      },
    },
    effect: (fn) => fn(),
    subprocess: { spawn },
  }
  return { ctx, state }
}

async function runTool(adapter, config, args, exec = {}) {
  const { ctx, state } = createFakeCtx(adapter.spawn)
  apply(ctx, config)
  assert.equal(state.registered.length, 1, 'run_script should be registered')
  return state.registered[0].execute(args, exec)
}

async function makeChineseWorkdir() {
  const base = await mkdtemp(path.join(tmpdir(), 'dsh-script-测试-'))
  const dir = path.join(base, '工作 目录')
  await mkdir(dir, { recursive: true })
  return { base, dir }
}

/** Host-side temp directory of the script launched by the last spawn. */
function tempDirOfLastLaunch(adapter, language) {
  const last = adapter.launches[adapter.launches.length - 1]
  assert.ok(last, 'expected at least one spawn')
  const ext = scriptExtension(language)
  const raw = last.spec.argv.find((arg) => typeof arg === 'string' && arg.includes('dsh-run-script-') && arg.endsWith(`script${ext}`))
  assert.ok(raw, `script path not found in argv: ${JSON.stringify(last.spec.argv)}`)
  const hostPath = IS_WINDOWS ? (wslPathToWindows(raw) ?? raw) : raw
  return path.dirname(hostPath)
}

/** Remove spill files written by the plugin itself (provider spills die with the adapter). */
function cleanupOwnSpills(adapter, result) {
  const ref = result?.spill_ref
  if (!ref || typeof ref !== 'object') return
  const ownDirs = new Set()
  for (const file of [ref.stdout, ref.stderr]) {
    if (typeof file !== 'string') continue
    if (file === adapter.spillDir || file.startsWith(adapter.spillDir + path.sep)) continue
    try { unlinkSync(file) } catch { /* already gone */ }
    const dir = path.dirname(file)
    if (path.basename(dir).startsWith('dsh-run-script-spills-')) ownDirs.add(dir)
  }
  // The plugin's own spill directory is a random private mkdtemp directory;
  // once its files are removed it is empty and can be removed non-recursively.
  for (const dir of ownDirs) {
    try { rmdirSync(dir) } catch { /* not empty (other spill files) or already gone */ }
  }
}

function expectedPwd(hostDir) {
  return IS_WINDOWS ? windowsPathToWslPath(hostDir) : hostDir
}

// ---------------------------------------------------------------------------
// Pure planner / helper tests
// ---------------------------------------------------------------------------

test('planScriptInvocation is re-exported from script.mjs (same function)', () => {
  assert.equal(planFromScript, planScriptInvocation)
  assert.equal(typeof planFromScript, 'function')
})

test('planScriptInvocation: linux bash builds argv without embedding code', () => {
  const plan = planScriptInvocation({
    language: 'bash',
    platform: 'linux',
    scriptPath: '/tmp/dsh-run-script-abc/script.sh',
    args: ['hello world', "it's", '--flag'],
    workdir: './sub dir',
    hostCwd: '/work/root',
    env: { FOO: 'bar baz', EMPTY: '' },
  })
  assert.equal(plan.transport, 'posix')
  assert.equal(plan.platform, 'linux')
  assert.equal(plan.executionDomain, 'linux')
  assert.equal(plan.interpreter, 'bash')
  assert.deepEqual(plan.argv, ['bash', '/tmp/dsh-run-script-abc/script.sh', 'hello world', "it's", '--flag'])
  assert.equal(plan.cwd, '/work/root/sub dir')
  assert.equal(plan.scriptPath, '/tmp/dsh-run-script-abc/script.sh')
  assert.deepEqual(plan.args, ['hello world', "it's", '--flag'])
  assert.deepEqual(plan.env, { FOO: 'bar baz', EMPTY: '' })
})

test('planScriptInvocation: linux python resolves ~ and falls back to session cwd', () => {
  const sessionPlan = planScriptInvocation({
    language: 'python',
    platform: 'linux',
    scriptPath: '/tmp/s.py',
    hostCwd: '/host/cwd',
    sessionCwd: '/session/cwd',
    homeDir: '/home/tester',
  })
  assert.deepEqual(sessionPlan.argv, ['python3', '/tmp/s.py'])
  assert.equal(sessionPlan.cwd, '/session/cwd')
  assert.equal(sessionPlan.env, undefined)

  const homePlan = planScriptInvocation({
    language: 'python',
    platform: 'linux',
    scriptPath: '/tmp/s.py',
    workdir: '~/CTF 题',
    hostCwd: '/host/cwd',
    homeDir: '/home/tester',
  })
  assert.equal(homePlan.cwd, '/home/tester/CTF 题')

  const explicitPlan = planScriptInvocation({
    language: 'python',
    platform: 'linux',
    scriptPath: '/tmp/s.py',
    workdir: 'sub',
    sessionCwd: '/session/cwd',
    hostCwd: '/host/cwd',
  })
  assert.equal(explicitPlan.cwd, '/host/cwd/sub')
})

test('planScriptInvocation: linux powershell uses pwsh -NoProfile -NonInteractive -File', () => {
  const plan = planScriptInvocation({
    language: 'powershell',
    platform: 'linux',
    scriptPath: '/tmp/s.ps1',
    args: ['-Name', '值 1'],
    workdir: '/tmp',
    hostCwd: '/host',
  })
  assert.deepEqual(plan.argv, ['pwsh', '-NoProfile', '-NonInteractive', '-File', '/tmp/s.ps1', '-Name', '值 1'])
  assert.equal(plan.executionDomain, 'linux')
  assert.equal(plan.transport, 'posix')
})

test('planScriptInvocation: win32 powershell is native pwsh -File with a Windows cwd', () => {
  const plan = planScriptInvocation({
    language: 'powershell',
    platform: 'win32',
    scriptPath: 'C:\\Temp\\dsh\\script.ps1',
    args: ['-Name', '值 1'],
    workdir: 'D:\\CTF\\题目',
    hostCwd: 'C:\\Temp',
    env: { FOO: 'bar' },
    homeDir: 'C:\\Users\\tester',
  })
  assert.equal(plan.transport, 'win32')
  assert.equal(plan.executionDomain, 'windows')
  assert.equal(plan.interpreter, 'pwsh')
  assert.deepEqual(plan.argv, ['pwsh', '-NoProfile', '-NonInteractive', '-File', 'C:\\Temp\\dsh\\script.ps1', '-Name', '值 1'])
  assert.equal(plan.cwd, 'D:\\CTF\\题目')
  assert.deepEqual(plan.env, { FOO: 'bar' })

  const mntPlan = planScriptInvocation({
    language: 'powershell',
    platform: 'win32',
    scriptPath: 'C:\\Temp\\s.ps1',
    workdir: '/mnt/e/CTF/题',
    hostCwd: 'C:\\Temp',
    homeDir: 'C:\\Users\\tester',
  })
  assert.equal(mntPlan.cwd, 'E:\\CTF\\题')

  const homePlan = planScriptInvocation({
    language: 'powershell',
    platform: 'win32',
    scriptPath: 'C:\\Temp\\s.ps1',
    workdir: '~',
    hostCwd: 'C:\\Temp',
    homeDir: 'C:\\Users\\tester',
  })
  assert.equal(homePlan.cwd, 'C:\\Users\\tester')
})

test('planScriptInvocation: win32 bash runs the temp script inside the configured WSL distro', () => {
  const plan = planScriptInvocation({
    language: 'bash',
    platform: 'win32',
    scriptPath: 'C:\\Users\\测试 用户\\AppData\\Local\\Temp\\dsh-run-script-x\\script.sh',
    args: ['a b', "x'y", '中文'],
    workdir: 'E:\\CTF\\题目 一',
    hostCwd: 'C:\\Users\\测试 用户\\AppData\\Local\\Temp',
    distro: 'kali-linux',
  })
  assert.equal(plan.transport, 'wsl')
  assert.equal(plan.executionDomain, 'wsl:kali-linux')
  assert.equal(plan.interpreter, 'bash')
  assert.deepEqual(plan.argv, [
    'C:\\Windows\\System32\\wsl.exe', '-d', 'kali-linux', '--cd', '/mnt/e/CTF/题目 一', '-e', 'bash',
    '/mnt/c/Users/测试 用户/AppData/Local/Temp/dsh-run-script-x/script.sh', 'a b', "x'y", '中文',
  ])
  assert.equal(plan.cwd, 'C:\\Users\\测试 用户\\AppData\\Local\\Temp')
  assert.equal(plan.scriptPath, '/mnt/c/Users/测试 用户/AppData/Local/Temp/dsh-run-script-x/script.sh')
  assert.equal(plan.env, undefined)
})

test('planScriptInvocation: win32 bash/python defaults to kali-linux and env travels via /usr/bin/env', () => {
  const plan = planScriptInvocation({
    language: 'python',
    platform: 'win32',
    scriptPath: 'C:\\Temp\\dsh\\script.py',
    args: ['--x'],
    workdir: 'D:\\CTF\\Test',
    hostCwd: 'C:\\Temp',
    distro: 'Ubuntu-24.04',
    env: { FOO: 'bar baz', EMPTY: '' },
  })
  assert.deepEqual(plan.argv, [
    'C:\\Windows\\System32\\wsl.exe', '-d', 'Ubuntu-24.04', '--cd', '/mnt/d/CTF/Test', '-e',
    '/usr/bin/env', 'FOO=bar baz', 'EMPTY=', 'python3', '/mnt/c/Temp/dsh/script.py', '--x',
  ])
  assert.equal(plan.executionDomain, 'wsl:Ubuntu-24.04')
  assert.equal(plan.env, undefined)

  const defaultPlan = planScriptInvocation({
    language: 'bash', platform: 'win32', scriptPath: 'C:\\Temp\\s.sh', hostCwd: 'C:\\Temp', workdir: 'C:\\Temp',
  })
  assert.equal(defaultPlan.distro, 'kali-linux')
  assert.equal(defaultPlan.executionDomain, 'wsl:kali-linux')
  assert.ok(defaultPlan.argv.includes('-d'))
  assert.equal(defaultPlan.argv[defaultPlan.argv.indexOf('-d') + 1], 'kali-linux')
})

test('planScriptInvocation: WSL workdir spellings (drive, /mnt, POSIX, ~, relative, session)', () => {
  const base = {
    language: 'bash', platform: 'win32', scriptPath: 'C:\\Temp\\s.sh', hostCwd: 'D:\\CTF', distro: 'kali-linux',
  }
  const cdOf = (extra) => {
    const argv = planScriptInvocation({ ...base, ...extra }).argv
    return argv[argv.indexOf('--cd') + 1]
  }
  assert.equal(cdOf({ workdir: '/mnt/e/CTF/Test' }), '/mnt/e/CTF/Test')
  assert.equal(cdOf({ workdir: '/home/kali/题' }), '/home/kali/题')
  assert.equal(cdOf({ workdir: '~/CTF' }), '~/CTF')
  assert.equal(cdOf({ workdir: '~\\CTF\\题' }), '~/CTF/题')
  assert.equal(cdOf({ workdir: '~' }), '~')
  assert.equal(cdOf({ workdir: 'sub\\dir' }), '/mnt/d/CTF/sub/dir')
  assert.equal(cdOf({ workdir: 'D:/CTF/题 目' }), '/mnt/d/CTF/题 目')
  assert.equal(cdOf({ sessionCwd: 'E:\\会话' }), '/mnt/e/会话')
  assert.equal(cdOf({}), '/mnt/d/CTF')
  assert.equal(cdOf({ workdir: '/mnt/e/CTF', sessionCwd: 'E:\\会话' }), '/mnt/e/CTF')
})

test('planScriptInvocation: interpreter overrides and failures', () => {
  const bash = planScriptInvocation({
    language: 'bash', platform: 'linux', scriptPath: '/tmp/s.sh', workdir: '/tmp', hostCwd: '/tmp',
    interpreters: { bash: '/opt/custom/bash' },
  })
  assert.equal(bash.argv[0], '/opt/custom/bash')
  const py = planScriptInvocation({
    language: 'python', platform: 'win32', scriptPath: 'C:\\Temp\\s.py', workdir: 'C:\\Temp', hostCwd: 'C:\\Temp',
    interpreters: { python: 'python3.12' },
  })
  assert.ok(py.argv.includes('python3.12'))
  const ps = planScriptInvocation({
    language: 'powershell', platform: 'linux', scriptPath: '/tmp/s.ps1', workdir: '/tmp', hostCwd: '/tmp',
    interpreters: { powershell: '/opt/pwsh' },
  })
  assert.equal(ps.argv[0], '/opt/pwsh')

  assert.throws(() => planScriptInvocation({ language: 'ruby', scriptPath: '/tmp/s' }), /unsupported language/)
  assert.throws(() => planScriptInvocation({ language: 'bash', scriptPath: '' }), /scriptPath/)
  assert.throws(() => planScriptInvocation({ language: 'bash', scriptPath: '/tmp/s.sh', args: [1] }), /array of strings/)
  assert.throws(() => planScriptInvocation({ language: 'bash', scriptPath: '/tmp/s.sh', args: ['a\0b'] }), /NUL/)
  assert.throws(() => planScriptInvocation({ language: 'bash', scriptPath: '/tmp/s.sh', env: { 'BAD-NAME': 'x' } }), /invalid environment/)
})

test('windowsPathToWslPath / wslPathToWindows translate drives and pass POSIX paths through', () => {
  assert.equal(windowsPathToWslPath('C:\\Users\\a b\\x'), '/mnt/c/Users/a b/x')
  assert.equal(windowsPathToWslPath('D:/CTF/题'), '/mnt/d/CTF/题')
  assert.equal(windowsPathToWslPath('C:\\'), '/mnt/c/')
  assert.equal(windowsPathToWslPath('/home/x'), '/home/x')
  assert.equal(windowsPathToWslPath('\\\\wsl$\\kali-linux\\home\\x'), '/home/x')
  assert.equal(windowsPathToWslPath('\\\\wsl.localhost\\Ubuntu-24.04\\home\\y'), '/home/y')

  assert.equal(wslPathToWindows('/mnt/e/CTF/x y'), 'E:\\CTF\\x y')
  assert.equal(wslPathToWindows('/mnt/e'), 'E:\\')
  assert.equal(wslPathToWindows('/home/x'), undefined)
  assert.equal(wslPathToWindows('C:\\x'), undefined)
})

test('envPairs validates names and values', () => {
  assert.deepEqual(envPairs(undefined), [])
  assert.deepEqual(envPairs(null), [])
  assert.deepEqual(envPairs({ A: '1', B: 'x y=z' }), ['A=1', 'B=x y=z'])
  assert.throws(() => envPairs({ '1BAD': 'x' }), /invalid environment variable name/)
  assert.throws(() => envPairs({ 'BAD-NAME': 'x' }), /invalid environment variable name/)
  assert.throws(() => envPairs({ A: 1 }), /must be a string/)
  assert.throws(() => envPairs({ A: 'x\0y' }), /NUL/)
  assert.throws(() => envPairs(['A=1']), /must be an object/)
})

test('normalizeScriptConfig applies defaults and ignores invalid config values', () => {
  const defaults = normalizeScriptConfig(undefined)
  assert.equal(defaults.distro, 'kali-linux')
  assert.equal(defaults.timeoutMs, 120000)
  assert.equal(defaults.maxOutputBytes, 65536)
  assert.equal(defaults.maxChars, undefined)
  assert.equal(defaults.validateDistro, true)

  const custom = normalizeScriptConfig({
    distro: '  Ubuntu-24.04 ', wslExe: ' C:\\wsl.exe ', timeoutMs: 5000, maxOutputBytes: 1024,
    maxChars: 600, spillMaxBytes: 4096, graceMs: 40, hardStopSlackMs: 10,
    bashPath: '/bin/bash', pythonPath: 'python3.12', pwshPath: '/usr/bin/pwsh', validateDistro: false,
  })
  assert.equal(custom.distro, 'Ubuntu-24.04')
  assert.equal(custom.wslExe, 'C:\\wsl.exe')
  assert.equal(custom.timeoutMs, 5000)
  assert.equal(custom.maxOutputBytes, 1024)
  assert.equal(custom.maxChars, 600)
  assert.equal(custom.spillMaxBytes, 4096)
  assert.equal(custom.graceMs, 40)
  assert.equal(custom.hardStopSlackMs, 10)
  assert.equal(custom.bashPath, '/bin/bash')
  assert.equal(custom.pythonPath, 'python3.12')
  assert.equal(custom.pwshPath, '/usr/bin/pwsh')
  assert.equal(custom.validateDistro, false)

  const bogus = normalizeScriptConfig({
    distro: '   ', timeoutMs: -1, maxOutputBytes: 1.5, maxChars: 0, graceMs: 'fast', spillMaxBytes: -3,
  })
  assert.equal(bogus.distro, 'kali-linux')
  assert.equal(bogus.timeoutMs, 120000)
  assert.equal(bogus.maxOutputBytes, 65536)
  assert.equal(bogus.maxChars, undefined)
  assert.equal(bogus.graceMs, 3000)
  assert.equal(bogus.spillMaxBytes, 32 * 1024 * 1024)
})

// ---------------------------------------------------------------------------
// Schema / registration tests
// ---------------------------------------------------------------------------

const ALLOWED_SCHEMA_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
])

function assertSchemaSubset(node, where = '$') {
  assert.ok(node !== null && typeof node === 'object' && !Array.isArray(node), `${where}: schema node must be an object`)
  for (const key of Object.keys(node)) {
    assert.ok(ALLOWED_SCHEMA_KEYWORDS.has(key), `${where}: keyword "${key}" is outside the DSH JSON-Schema subset`)
  }
  if (Object.hasOwn(node, 'type')) {
    assert.ok(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(node.type), `${where}: bad type ${node.type}`)
  }
  if (Object.hasOwn(node, 'oneOf')) {
    assert.ok(!Object.hasOwn(node, 'type'), `${where}: oneOf cannot sit beside type`)
    assert.ok(Array.isArray(node.oneOf) && node.oneOf.length >= 2, `${where}: oneOf needs at least two branches`)
    node.oneOf.forEach((branch, index) => assertSchemaSubset(branch, `${where}.oneOf[${index}]`))
  }
  if (node.properties !== undefined) {
    for (const [key, child] of Object.entries(node.properties)) {
      assertSchemaSubset(child, `${where}.properties.${key}`)
    }
  }
  if (node.items !== undefined) assertSchemaSubset(node.items, `${where}.items`)
}

test('plugin exports name/inject and registers the run_script definition', (t) => {
  assert.equal(pluginName, 'tool-reliability')
  assert.deepEqual([...inject].sort(), ['subprocess', 'tools'])

  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const { ctx, state } = createFakeCtx(adapter.spawn)
  const disposer = apply(ctx, { distro: 'kali-linux', timeoutMs: 120000, maxOutputBytes: 65536 })
  assert.equal(typeof disposer, 'function')
  assert.equal(state.registered.length, 1)
  const definition = state.registered[0]
  assert.equal(definition.name, 'run_script')
  assert.equal(typeof definition.description, 'string')
  assert.match(definition.description, /bash/)
  assert.match(definition.description, /python/)
  assert.match(definition.description, /powershell/)
  assert.equal(typeof definition.execute, 'function')
  assert.equal(typeof definition.output.render, 'function')
  assert.equal(typeof definition.presentCall, 'function')
  assert.deepEqual(definition.presentCall({ language: 'python', workdir: '/tmp' }), {
    card: 'terminal', title: 'run_script', description: 'Run python script', cwd: '/tmp',
  })
  disposer()
  assert.equal(state.disposed, 1)
})

test('run_script parameter schema follows the task contract', () => {
  assert.equal(runScriptParameters.type, 'object')
  assert.equal(runScriptParameters.additionalProperties, false)
  assert.deepEqual(runScriptParameters.required, ['language', 'code'])
  assert.deepEqual(Object.keys(runScriptParameters.properties).sort(), ['args', 'code', 'env', 'language', 'stdin', 'timeoutMs', 'workdir'])
  assert.deepEqual(runScriptParameters.properties.language.enum, ['bash', 'python', 'powershell'])
  assert.equal(runScriptParameters.properties.code.type, 'string')
  assert.equal(runScriptParameters.properties.args.type, 'array')
  assert.equal(runScriptParameters.properties.args.items.type, 'string')
  assert.equal(runScriptParameters.properties.workdir.type, 'string')
  assert.equal(runScriptParameters.properties.stdin.type, 'string')
  assert.equal(runScriptParameters.properties.timeoutMs.type, 'integer')
  assert.equal(runScriptParameters.properties.env.type, 'object')
  assertSchemaSubset(runScriptParameters, 'parameters')
})

test('output schema stays inside the DSH JSON-Schema subset and matches the ToolResult keys', () => {
  assertSchemaSubset(runScriptOutputSchema, 'output')
  const sample = makeToolResult({
    transportOk: true,
    exitCode: 0,
    signal: null,
    timedOut: false,
    timeoutMs: 1000,
    stdout: 'hello\n',
    stderr: '',
    durationMs: 5,
    executionDomain: 'linux',
    spillRef: null,
    maxChars: 8000,
  })
  assert.deepEqual(Object.keys(runScriptOutputSchema.properties), Object.keys(sample))
  assert.deepEqual([...runScriptOutputSchema.required].sort(), Object.keys(sample).sort())
  assert.deepEqual(runScriptOutputSchema.properties.status.enum, ['ok', 'nonzero_exit', 'signalled', 'timeout', 'cancelled', 'config_error'])
  assert.equal(runScriptOutputSchema.properties.cancelled.type, 'boolean')
  assert.ok(Object.keys(sample).indexOf('cancelled') === Object.keys(sample).indexOf('timed_out') + 1,
    'cancelled sits directly after timed_out')
  assert.equal(sample.cancelled, false, 'makeToolResult echoes cancelled as a boolean even when omitted')
  assert.equal(runScriptOutputSchema.properties.diagnostics.additionalProperties, false)
  assert.deepEqual(runScriptOutputSchema.properties.spill_ref.oneOf.map((branch) => branch.type), ['null', 'string', 'object'])
  // A spillRef object and a string are both expressible.
  const objectSample = makeToolResult({ exitCode: 0, spillRef: { stdout: '/tmp/a', stderr: null }, maxChars: 8000 })
  assert.deepEqual(Object.keys(objectSample), Object.keys(sample))
})

test('apply is idempotent when a global run_script already exists', () => {
  let registrations = 0
  let spawns = 0
  const ctx = {
    tools: {
      get: (toolName) => (toolName === 'run_script' ? { name: 'run_script' } : undefined),
      register: () => { registrations += 1; return () => {} },
    },
    effect: (fn) => fn(),
    subprocess: { spawn: () => { spawns += 1; throw new Error('must not spawn') } },
  }
  const disposer = apply(ctx, {})
  assert.equal(typeof disposer, 'function')
  assert.equal(registrations, 0)
  assert.equal(spawns, 0)
})

test('createRunScriptDefinition builds an equivalent definition without apply', () => {
  const adapter = createNodeSpawn()
  const definition = createRunScriptDefinition({ spawn: adapter.spawn, config: { timeoutMs: 5000 } })
  assert.equal(definition.name, 'run_script')
  assert.equal(definition.output.schema, runScriptOutputSchema)
  assert.deepEqual(definition.output.render(null, { text: 'rendered' }), [{ type: 'text', text: 'rendered' }])
  adapter.cleanup()
})

test('validateScriptArgs accepts clean arguments and normalises optional fields', () => {
  const ok = validateScriptArgs({
    language: 'python', code: 'print(1)', args: ['a', ''], workdir: '/tmp', stdin: '', timeoutMs: 10,
    env: { FOO: 'bar' },
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.value, {
    language: 'python', code: 'print(1)', args: ['a', ''], workdir: '/tmp', stdin: '', timeoutMs: 10, env: { FOO: 'bar' },
  })
  const minimal = validateScriptArgs({ language: 'bash', code: '' })
  assert.equal(minimal.ok, true)
  assert.deepEqual(minimal.value, { language: 'bash', code: '', args: [], workdir: undefined, stdin: undefined, timeoutMs: undefined, env: undefined })
})

// ---------------------------------------------------------------------------
// Argument validation → config_error (no process is started)
// ---------------------------------------------------------------------------

test('invalid arguments return config_error and never spawn', async (t) => {
  const spawnCalls = []
  const adapter = { spawn: (spec) => { spawnCalls.push(spec); throw new Error('spawn must not be called for invalid args') } }
  const { ctx, state } = createFakeCtx(adapter.spawn)
  apply(ctx, {})
  const definition = state.registered[0]

  const cases = [
    [null, /arguments must be a JSON object/],
    [[], /arguments must be a JSON object/],
    ['bash', /arguments must be a JSON object/],
    [{}, /language must be one of/],
    [{ language: 'ruby', code: 'puts 1' }, /language must be one of/],
    [{ language: 'bash' }, /code must be a string/],
    [{ language: 'bash', code: 42 }, /code must be a string/],
    [{ language: 'bash', code: 'echo hi', args: 'nope' }, /args must be an array/],
    [{ language: 'bash', code: 'echo hi', args: [1] }, /args\[0\] must be a string/],
    [{ language: 'bash', code: 'echo hi', args: ['a\0b'] }, /NUL/],
    [{ language: 'bash', code: 'echo hi', workdir: 7 }, /workdir must be a string/],
    [{ language: 'bash', code: 'echo hi', workdir: '/tmp\0x' }, /NUL/],
    [{ language: 'bash', code: 'echo hi', stdin: { data: 'x' } }, /stdin must be a string/],
    [{ language: 'bash', code: 'echo hi', timeoutMs: 0 }, /timeoutMs must be a positive integer/],
    [{ language: 'bash', code: 'echo hi', timeoutMs: 1.5 }, /timeoutMs must be a positive integer/],
    [{ language: 'bash', code: 'echo hi', timeoutMs: 'soon' }, /timeoutMs must be a positive integer/],
    [{ language: 'bash', code: 'echo hi', env: { 'BAD-NAME': 'x' } }, /env name/],
    [{ language: 'bash', code: 'echo hi', env: { A: 1 } }, /env\.A must be a string/],
    [{ language: 'bash', code: 'echo hi', env: ['A=1'] }, /env must be an object/],
    [{ language: 'bash', code: 'echo hi', env: null }, /env must be an object/],
    [{ language: 'bash', code: 'echo hi', extra: true }, /unknown argument/],
  ]
  for (const [args, pattern] of cases) {
    const result = await definition.execute(args, {})
    assert.equal(result.ok, false, `expected not ok for ${JSON.stringify(args)}`)
    assert.equal(result.status, 'config_error')
    assert.equal(result.error_class, 'config_error')
    assert.equal(result.transport_ok, false)
    assert.equal(result.exit_code, null)
    assert.equal(result.signal, null)
    assert.equal(result.timed_out, false)
    assert.equal(result.cancelled, false)
    assert.equal(result.output_truncated, false)
    assert.match(result.text, /^\[config error\]/)
    assert.doesNotMatch(result.text, /\[exit code:/)
    assert.doesNotMatch(result.text, /\[timed out/)
    assert.match(result.text, pattern)
  }
  assert.equal(spawnCalls.length, 0)
})

test('a pre-aborted signal never spawns (not even the WSL distro listing) and reports cancelled', async () => {
  let spawnCalls = 0
  const { ctx, state } = createFakeCtx(() => { spawnCalls += 1; throw new Error('must not spawn') })
  apply(ctx, {})
  const controller = new AbortController()
  controller.abort(new Error('already cancelled'))
  const result = await state.registered[0].execute({ language: 'bash', code: 'echo hi' }, { signal: controller.signal })
  assert.equal(spawnCalls, 0)
  assert.equal(result.ok, false)
  assert.equal(result.status, 'cancelled')
  assert.equal(result.error_class, 'cancelled')
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.equal(result.cancelled, true)
  // The transport is healthy — cancellation is not a configuration error.
  assert.equal(result.transport_ok, true)
  // No process ran, so there is no process output and no fabricated exit.
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, '')
  assert.equal(result.output_chars, 0)
  assert.equal(result.text, '[cancelled]')
  assert.doesNotMatch(result.text, /\[exit code:|\[config error\]|\[timed out/)
})

// ---------------------------------------------------------------------------
// Spawn / transport failures → config_error
// ---------------------------------------------------------------------------

test('synchronous spawn throw becomes config_error and still removes the temp script', async () => {
  const specs = []
  const { ctx, state } = createFakeCtx((spec) => {
    specs.push(spec)
    throw new Error('simulated spawn ENOENT')
  })
  apply(ctx, { validateDistro: false })
  const result = await state.registered[0].execute({ language: 'bash', code: 'echo should-not-run' }, {})
  assert.equal(result.status, 'config_error')
  assert.equal(result.ok, false)
  assert.equal(result.error_class, 'config_error')
  assert.equal(result.transport_ok, false)
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  // The attempted execution domain is still reported for a spawn failure.
  assert.equal(result.execution_domain, DOMAIN)
  assert.match(result.text, /^\[config error\]/)
  assert.match(result.text, /simulated spawn ENOENT/)
  assert.doesNotMatch(result.text, /\[exit code:/)
  assert.equal(specs.length, 1)
  const scriptArg = specs[0].argv.find((arg) => arg.includes('dsh-run-script-') && arg.endsWith('script.sh'))
  assert.ok(scriptArg, 'script file missing from argv')
  const hostScript = IS_WINDOWS ? wslPathToWindows(scriptArg) : scriptArg
  assert.equal(existsSync(path.dirname(hostScript)), false, 'temp script dir must be cleaned up after spawn failure')
  // The code never appeared in argv: only the temp file path did.
  for (const arg of specs[0].argv) assert.ok(!arg.includes('echo should-not-run'))
})

test('missing interpreter / launcher (async ENOENT) becomes config_error, not a fake exit code', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const config = IS_WINDOWS
    ? { wslExe: 'C:\\definitely-missing\\wsl.exe', validateDistro: false, timeoutMs: 10000 }
    : { bashPath: '/definitely/missing/interpreter-for-test', timeoutMs: 10000 }
  const result = await runTool(adapter, config, { language: 'bash', code: 'echo never' })
  assert.equal(result.status, 'config_error')
  assert.equal(result.ok, false)
  assert.equal(result.transport_ok, false)
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.match(result.text, /^\[config error\]/)
  assert.match(result.text, /failed to start|ENOENT|not found/i)
  assert.doesNotMatch(result.text, /\[exit code:/)
})

test('a non-existent working directory fails as config_error (native) without a fake exit', { skip: IS_WINDOWS }, async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const result = await runTool(adapter, { timeoutMs: 10000 }, {
    language: 'bash', code: 'echo never', workdir: '/definitely/not/a/real/dir-for-run-script',
  })
  assert.equal(result.status, 'config_error')
  assert.equal(result.exit_code, null)
  assert.equal(result.transport_ok, false)
  assert.match(result.text, /^\[config error\]/)
  assert.doesNotMatch(result.text, /\[exit code:/)
})

// ---------------------------------------------------------------------------
// WSL planning/runtime without a real Windows host (fabricated spawn)
// ---------------------------------------------------------------------------

function fakeHandleFor({ stdout = '', stderr = '', exitCode = 0, signal = null } = {}) {
  return {
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done: Promise.resolve({ exitCode, signal }),
    terminate() {},
    waitForExit: async () => true,
  }
}

test('WSL runtime lists distros once, verifies the configured distro, then spawns the planned argv', async () => {
  const calls = []
  const spawn = (spec) => {
    calls.push(spec)
    if (spec.argv.includes('-l')) {
      // UTF-16LE-through-UTF-8 decoding artefact: interleaved NULs.
      return fakeHandleFor({ stdout: 'kali-linux\u0000\r\nUbuntu-24.04\u0000\r\n' })
    }
    return fakeHandleFor({ stdout: 'wsl-ok\n', stderr: '', exitCode: 0 })
  }
  const runner = createProcessRunner({ spawn, config: { distro: 'kali-linux', validateDistro: true, maxOutputBytes: 1024 } })
  const invocation = planScriptInvocation({
    language: 'python', platform: 'win32', scriptPath: 'C:\\Temp\\dsh\\script.py', args: ['a b'],
    workdir: 'E:\\CTF\\题', hostCwd: 'C:\\Temp', distro: 'kali-linux',
  })
  const first = await runner.execute(invocation, { timeoutMs: 5000 })
  assert.equal(first.transportOk, true)
  assert.equal(first.exitCode, 0)
  assert.equal(first.signal, null)
  assert.equal(first.timedOut, false)
  assert.equal(first.stdout, 'wsl-ok\n')
  assert.equal(first.executionDomain, 'wsl:kali-linux')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].argv, ['C:\\Windows\\System32\\wsl.exe', '-l', '-q'])
  assert.deepEqual(calls[1].argv, invocation.argv)
  assert.equal(calls[1].cwd, 'C:\\Temp')
  assert.deepEqual(calls[1].stdio.stdout.spill, { maxBytes: 32 * 1024 * 1024 })
  assert.deepEqual(calls[1].stdio.stderr.spill, { maxBytes: 32 * 1024 * 1024 })
  assert.deepEqual(calls[1].stdio.stdin, 'ignore')

  // Second call reuses the cached distro list (only the script spawn).
  const second = await runner.execute(invocation, { timeoutMs: 5000 })
  assert.equal(second.transportOk, true)
  assert.equal(calls.length, 3)
})

test('WSL missing distro is a config_error before any script starts; makeToolResult keeps it exit-free', async () => {
  const calls = []
  const spawn = (spec) => {
    calls.push(spec)
    return fakeHandleFor({ stdout: 'kali-linux\u0000\r\nUbuntu-24.04\u0000\r\n' })
  }
  const runner = createProcessRunner({ spawn, config: { distro: 'missing-distro', validateDistro: true } })
  const invocation = planScriptInvocation({
    language: 'bash', platform: 'win32', scriptPath: 'C:\\Temp\\s.sh', workdir: 'C:\\Temp', hostCwd: 'C:\\Temp', distro: 'missing-distro',
  })
  const outcome = await runner.execute(invocation, { timeoutMs: 5000 })
  assert.equal(outcome.transportOk, false)
  assert.match(outcome.stderr, /WSL distro 'missing-distro' is not installed; installed: kali-linux, Ubuntu-24\.04/)
  assert.equal(calls.length, 1, 'only the listing may run')
  assert.deepEqual(calls[0].argv, ['C:\\Windows\\System32\\wsl.exe', '-l', '-q'])

  const result = makeToolResult({
    transportOk: outcome.transportOk,
    exitCode: outcome.exitCode,
    signal: outcome.signal,
    timedOut: outcome.timedOut,
    timeoutMs: outcome.timeoutMs,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    durationMs: outcome.durationMs,
    executionDomain: outcome.executionDomain,
    spillRef: outcome.spillRef,
  })
  assert.equal(result.status, 'config_error')
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.match(result.text, /^\[config error\]/)
  assert.match(result.text, /missing-distro/)
  assert.doesNotMatch(result.text, /\[exit code:/)
})

test('WSL distro listing failures (wsl.exe missing / no distros) are config_errors', async () => {
  const throwing = createProcessRunner({
    spawn: () => { throw new Error('spawn wsl.exe ENOENT') },
    config: { distro: 'kali-linux', validateDistro: true },
  })
  const invocation = planScriptInvocation({
    language: 'bash', platform: 'win32', scriptPath: 'C:\\Temp\\s.sh', workdir: 'C:\\Temp', hostCwd: 'C:\\Temp',
  })
  const missing = await throwing.execute(invocation, { timeoutMs: 5000 })
  assert.equal(missing.transportOk, false)
  assert.match(missing.stderr, /cannot list WSL distributions/)

  const empty = createProcessRunner({
    spawn: () => fakeHandleFor({ stdout: '', stderr: 'no distributions' }),
    config: { distro: 'kali-linux', validateDistro: true },
  })
  const none = await empty.execute(invocation, { timeoutMs: 5000 })
  assert.equal(none.transportOk, false)
  assert.match(none.stderr, /no WSL distributions are installed/)
})

// ---------------------------------------------------------------------------
// Real end-to-end: bash / python
// ---------------------------------------------------------------------------

test('e2e: bash multiline script, positional args, Chinese workdir, stdin, env, exit 0', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const { base, dir } = await makeChineseWorkdir()
  t.after(() => rm(base, { recursive: true, force: true }))

  const code = [
    '#!/usr/bin/env bash',
    'set -u',
    'first="line one"',
    'second="line two"',
    'printf "first=%s\\n" "$first"',
    'printf "second=%s\\n" "$second"',
    'printf "arg1=[%s]\\n" "$1"',
    'printf "arg2=[%s]\\n" "$2"',
    'printf "argc=%s\\n" "$#"',
    'printf "pwd=[%s]\\n" "$PWD"',
    'IFS= read -r input_line || input_line=""',
    'printf "stdin=[%s]\\n" "$input_line"',
    'printf "env=[%s]\\n" "${RUN_SCRIPT_TEST:-unset}"',
    'printf "unicode=%s\\n" "结果-42"',
  ].join('\n')

  const result = await runTool(adapter, { distro: 'kali-linux', timeoutMs: 30000 }, {
    language: 'bash',
    code,
    args: ['hello world', "it's quoted"],
    workdir: dir,
    stdin: '来自 stdin 的行\n',
    env: { RUN_SCRIPT_TEST: '值 with spaces' },
  })

  assert.equal(result.ok, true)
  assert.equal(result.status, 'ok')
  assert.equal(result.error_class, null)
  assert.equal(result.transport_ok, true)
  assert.equal(result.exit_code, 0)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.equal(result.execution_domain, DOMAIN)
  assert.equal(typeof result.duration_ms, 'number')
  assert.ok(result.duration_ms >= 0)
  assert.equal(result.stderr, '')
  assert.equal(result.output_truncated, false)
  assert.equal(result.output_chars, result.stdout.length + result.stderr.length)
  assert.equal(result.spill_ref, null)

  const out = result.stdout
  assert.ok(out.includes('first=line one'), out)
  assert.ok(out.includes('second=line two'), out)
  assert.ok(out.includes('arg1=[hello world]'), out)
  assert.ok(out.includes("arg2=[it's quoted]"), out)
  assert.ok(out.includes('argc=2'), out)
  assert.ok(out.includes(`pwd=[${expectedPwd(dir)}]`), out)
  assert.ok(out.includes('stdin=[来自 stdin 的行]'), out)
  assert.ok(out.includes('env=[值 with spaces]'), out)
  assert.ok(out.includes('unicode=结果-42'), out)

  assert.ok(result.text.startsWith(out))
  assert.equal(result.text.trimEnd().split('\n').at(-1), '[exit code: 0]')
  assert.equal(result.text.split('\n').filter((line) => line === '[exit code: 0]').length, 1)

  // temp script cleaned up after the call; code never travelled in argv
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'bash')), false)
  const lastSpec = adapter.launches[adapter.launches.length - 1].spec
  for (const arg of lastSpec.argv) assert.ok(!arg.includes('first="line one"'), 'script code leaked into argv')
  if (!IS_WINDOWS) {
    assert.equal(lastSpec.argv[0], 'bash')
    assert.ok(lastSpec.argv[1].endsWith('script.sh'))
    assert.deepEqual(lastSpec.argv.slice(2), ['hello world', "it's quoted"])
  }
})

test('e2e: bash exits 0 with empty output and still reports [exit code: 0]', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const result = await runTool(adapter, { timeoutMs: 30000 }, { language: 'bash', code: 'true' })
  assert.equal(result.status, 'ok')
  assert.equal(result.ok, true)
  assert.equal(result.exit_code, 0)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, '')
  assert.equal(result.output_chars, 0)
  assert.equal(result.text, '[exit code: 0]')
  assert.equal(result.output_truncated, false)
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'bash')), false)
})

test('e2e: bash non-zero exit keeps stdout/stderr separate and reports nonzero_exit', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const code = [
    'printf "out-line-1\\n"',
    'printf "out-line-2\\n"',
    'printf "err-line-1\\n" >&2',
    'printf "err-line-2\\n" >&2',
    'exit 3',
  ].join('\n')
  const result = await runTool(adapter, { timeoutMs: 30000 }, { language: 'bash', code })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'nonzero_exit')
  assert.equal(result.error_class, 'nonzero_exit')
  assert.equal(result.transport_ok, true)
  assert.equal(result.exit_code, 3)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.equal(result.execution_domain, DOMAIN)
  assert.equal(result.stdout, 'out-line-1\nout-line-2\n')
  assert.equal(result.stderr, 'err-line-1\nerr-line-2\n')
  assert.equal(result.output_chars, result.stdout.length + result.stderr.length)
  assert.ok(result.text.startsWith(result.stdout))
  assert.ok(result.text.includes(result.stderr))
  assert.equal(result.text.split('\n').at(-1), '[exit code: 3]')
  assert.equal(result.text.split('\n').filter((line) => line === '[exit code: 3]').length, 1)
  assert.doesNotMatch(result.text, /\[config error\]/)
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'bash')), false)
})

test('e2e: python multiline script, sys.argv, stdin, unicode output, env, Chinese workdir', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const { base, dir } = await makeChineseWorkdir()
  t.after(() => rm(base, { recursive: true, force: true }))

  const code = [
    'import os, sys',
    'sys.stdout.reconfigure(encoding="utf-8")',
    'sys.stdin.reconfigure(encoding="utf-8")',
    'def main():',
    '    print("py-start")',
    '    print("arg1=" + sys.argv[1])',
    '    print("arg2=" + sys.argv[2])',
    '    print("argc=%d" % len(sys.argv))',
    '    data = sys.stdin.read()',
    '    lines = data.splitlines()',
    '    print("stdin-len=%d" % len(data))',
    '    print("stdin-first=" + lines[0])',
    '    print("env=" + os.environ.get("RUN_SCRIPT_PY", ""))',
    '    print("cwd=" + os.getcwd())',
    '    print("中文=通过")',
    '    total = sum(i for i in range(1, 6))',
    '    print("sum=%d" % total)',
    'main()',
  ].join('\n')

  const result = await runTool(adapter, { distro: 'kali-linux', timeoutMs: 30000 }, {
    language: 'python',
    code,
    args: ['参数 一', "quote'x"],
    workdir: dir,
    stdin: '第一行\nsecond\n',
    env: { RUN_SCRIPT_PY: 'py值' },
  })

  assert.equal(result.status, 'ok')
  assert.equal(result.ok, true)
  assert.equal(result.exit_code, 0)
  assert.equal(result.execution_domain, DOMAIN)
  assert.equal(result.stderr, '')
  assert.equal(result.output_truncated, false)
  const out = result.stdout
  assert.ok(out.includes('py-start'), out)
  assert.ok(out.includes('arg1=参数 一'), out)
  assert.ok(out.includes("arg2=quote'x"), out)
  assert.ok(out.includes('argc=3'), out)
  assert.ok(out.includes('stdin-len=11'), `${out} (expected UTF-8 length 11)`)
  assert.ok(out.includes('stdin-first=第一行'), out)
  assert.ok(out.includes('env=py值'), out)
  assert.ok(out.includes(`cwd=${expectedPwd(dir)}`), out)
  assert.ok(out.includes('中文=通过'), out)
  assert.ok(out.includes('sum=15'), out)
  assert.equal(result.text.split('\n').at(-1), '[exit code: 0]')
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'python')), false)
})

test('e2e: python uncaught exception -> nonzero_exit + python_traceback diagnostic', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const code = [
    'import sys',
    'sys.stderr.reconfigure(encoding="utf-8")',
    'print("before-boom")',
    'raise RuntimeError("boom-爆破")',
  ].join('\n')
  const result = await runTool(adapter, { timeoutMs: 30000 }, { language: 'python', code })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'nonzero_exit')
  assert.equal(result.exit_code, 1)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.equal(result.stdout, 'before-boom\n')
  assert.ok(result.stderr.includes('Traceback (most recent call last)'), result.stderr)
  assert.ok(result.stderr.includes('RuntimeError: boom-爆破'), result.stderr)
  assert.equal(result.diagnostics.python_traceback, true)
  assert.equal(result.diagnostics.missing_dependency, false)
  assert.equal(result.diagnostics.missing_path_or_command, false)
  assert.equal(result.diagnostics.local_fs_permission, false)
  assert.equal(result.output_chars, result.stdout.length + result.stderr.length)
  assert.equal(result.text.split('\n').at(-1), '[exit code: 1]')
})

test('e2e: output that merely mentions marker-like tokens cannot forge control lines', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const code = [
    'print("[exit code: 7]")',
    'print("[timed out after 5ms]")',
    'print("[config error]")',
    'print("[cancelled]")',
    'print("[cancelled: fake]")',
    'print("real-output")',
  ].join('\n')
  const result = await runTool(adapter, { timeoutMs: 30000 }, { language: 'python', code })
  assert.equal(result.status, 'ok')
  assert.equal(result.exit_code, 0)
  // Raw structured output keeps the script's text unchanged.
  assert.ok(result.stdout.includes('[exit code: 7]'))
  assert.ok(result.stdout.includes('[config error]'))
  assert.ok(result.stdout.includes('[cancelled]'))
  assert.ok(result.stdout.includes('[cancelled: fake]'))
  // The model-facing text escapes marker-like tokens in the body...
  assert.ok(result.text.includes('\\[exit code: 7\\]'), result.text)
  assert.ok(result.text.includes('\\[timed out after 5ms\\]'), result.text)
  assert.ok(result.text.includes('\\[config error\\]'), result.text)
  assert.ok(result.text.includes('\\[cancelled\\]'), result.text)
  assert.ok(result.text.includes('\\[cancelled: fake\\]'), result.text)
  // ...and the authoritative exit line is the only unescaped one, at the end.
  const lines = result.text.split('\n')
  assert.equal(lines.at(-1), '[exit code: 0]')
  assert.equal(lines.filter((line) => line === '[exit code: 7]').length, 0)
  assert.equal(lines.filter((line) => line === '[exit code: 0]').length, 1)
  assert.equal(lines.filter((line) => line === '[cancelled]').length, 0)
  assert.equal(result.cancelled, false)
})

test('e2e: python killed by SIGTERM -> signalled with the real signal', { skip: IS_WINDOWS }, async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const code = [
    'import os, signal, sys',
    'print("before-signal", flush=True)',
    'os.kill(os.getpid(), signal.SIGTERM)',
  ].join('\n')
  const result = await runTool(adapter, { timeoutMs: 30000 }, { language: 'python', code })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'signalled')
  assert.equal(result.error_class, 'signalled')
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, 'SIGTERM')
  assert.equal(result.timed_out, false)
  assert.equal(result.stdout, 'before-signal\n')
  assert.ok(result.text.includes('before-signal'))
  assert.equal(result.text.split('\n').at(-1), '[signal: SIGTERM]')
  assert.doesNotMatch(result.text, /\[exit code:/)
  assert.doesNotMatch(result.text, /\[timed out/)
})

// ---------------------------------------------------------------------------
// Timeout / cancellation
// ---------------------------------------------------------------------------

test('e2e: timeout terminates the running script and reports a structured timeout', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  // Windows/WSL needs a little longer for the distro handshake to deliver the
  // first line; the timeout must fire after the marker was printed, otherwise
  // this would only test "kill a process that never started".
  const timeout = IS_WINDOWS ? 1500 : 300
  const started = Date.now()
  const result = await runTool(adapter, { timeoutMs: 20000, graceMs: 500 }, {
    language: 'bash',
    code: 'printf "started-timeout\\n"; sleep 30; printf "never-reached\\n"',
    timeoutMs: timeout,
  })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 15000, `timeout took too long: ${elapsed}ms`)
  assert.equal(result.ok, false)
  assert.equal(result.status, 'timeout')
  assert.equal(result.error_class, 'timeout')
  assert.equal(result.timed_out, true)
  assert.equal(result.cancelled, false)
  assert.equal(result.transport_ok, true)
  assert.equal(result.execution_domain, DOMAIN)
  assert.ok(result.stdout.includes('started-timeout'), result.stdout)
  assert.ok(!result.stdout.includes('never-reached'), result.stdout)
  assert.equal(result.text.split('\n').at(-1), `[timed out after ${timeout}ms]`)
  assert.ok(result.text.endsWith(`[timed out after ${timeout}ms]`))
  assert.doesNotMatch(result.text, /\[config error\]/)
  if (result.exit_code === null) {
    assert.doesNotMatch(result.text, /\[exit code:/)
  } else {
    // On Windows a terminated wsl.exe can surface a numeric exit code; the
    // contract still reports status=timeout plus both authoritative markers.
    assert.equal(typeof result.exit_code, 'number')
    assert.ok(result.text.includes(`[exit code: ${result.exit_code}]`))
  }
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'bash')), false)
})

test('per-call timeoutMs is capped by the plugin timeoutMs setting', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const started = Date.now()
  const result = await runTool(adapter, { timeoutMs: 250, graceMs: 500 }, {
    language: 'bash',
    code: 'sleep 30',
    timeoutMs: 60000,
  })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 15000, `capped timeout took too long: ${elapsed}ms`)
  assert.equal(result.status, 'timeout')
  assert.equal(result.timed_out, true)
  assert.equal(result.cancelled, false)
  assert.match(result.text, /\[timed out after 250ms\]$/)
  // The configured cap (250ms) was used, not the requested 60000ms.
  assert.doesNotMatch(result.text, /60000ms/)
  if (result.exit_code !== null) assert.equal(typeof result.exit_code, 'number')
})

test('external AbortSignal cancels a running script without reporting timeout', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const controller = new AbortController()
  // Abort only after the script has actually emitted its first line. On
  // Windows/WSL the distro handshake can take longer than a fixed short delay,
  // and aborting before the interpreter starts proves nothing about output
  // capture. The child's stdout listener below observes the same stream the
  // adapter collects, so "before-cancel" is already in the collector when the
  // abort fires.
  const racing = {
    spawn: (spec) => {
      const handle = adapter.spawn(spec)
      const isListing = spec.argv.includes('-l') && spec.argv.includes('-q')
      if (!isListing) {
        const child = adapter.launches[adapter.launches.length - 1].child
        let seen = ''
        child.stdout.on('data', (chunk) => {
          seen += chunk.toString('utf8')
          if (!controller.signal.aborted && seen.includes('before-cancel')) {
            controller.abort(new Error('user cancelled'))
          }
        })
      }
      return handle
    },
  }
  const fallbackAbort = setTimeout(() => {
    if (!controller.signal.aborted) controller.abort(new Error('fallback cancel'))
  }, 8000)
  const started = Date.now()
  const result = await runTool(racing, { timeoutMs: 30000, graceMs: 500 }, {
    language: 'bash',
    code: 'printf "before-cancel\\n"; sleep 30; printf "never-reached\\n"',
  }, { signal: controller.signal })
  clearTimeout(fallbackAbort)
  const elapsed = Date.now() - started
  assert.ok(elapsed < 15000, `cancellation took too long: ${elapsed}ms`)
  assert.equal(controller.signal.aborted, true, 'the abort must have fired')
  assert.equal(result.ok, false)
  assert.notEqual(result.status, 'timeout')
  assert.notEqual(result.status, 'ok')
  assert.equal(result.timed_out, false)
  // The caller's AbortSignal fired, so the cancelled fact is echoed even
  // though a real signal/exit still wins status precedence below.
  assert.equal(result.cancelled, true)
  assert.equal(result.transport_ok, true)
  assert.ok(result.stdout.includes('before-cancel'), result.stdout)
  assert.ok(!result.stdout.includes('never-reached'))
  assert.doesNotMatch(result.text, /\[timed out/)
  assert.equal(result.text.split('\n').at(-1), '[cancelled]')
  if (IS_WINDOWS) {
    // wsl.exe surfaces the Linux exit as a status; signalled or nonzero both mean "stopped by cancellation".
    assert.ok(['signalled', 'nonzero_exit'].includes(result.status), `unexpected status ${result.status}: ${result.text}`)
  } else {
    assert.equal(result.status, 'signalled')
    assert.equal(result.signal, 'SIGTERM')
    assert.equal(result.exit_code, null)
    assert.ok(result.text.endsWith('[signal: SIGTERM]\n[cancelled]'), result.text)
  }
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'bash')), false)
})

test('hard stop: a provider that never settles done is terminated after grace and does not hang', async (t) => {
  let terminateCalls = 0
  let releases = []
  const spawn = (spec) => {
    // Simulate a wedged provider: done only resolves when the test releases it.
    const done = new Promise((resolve) => { releases.push(() => resolve({ exitCode: 0, signal: null })) })
    return {
      collected: {
        stdout: { readFrom: () => ({ text: 'partial-output\n', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      done,
      terminate: () => { terminateCalls += 1 },
      waitForExit: async () => true,
    }
  }
  const runner = createScriptRunner({
    spawn,
    config: { timeoutMs: 60, graceMs: 20, hardStopSlackMs: 30, validateDistro: false },
  })
  const started = Date.now()
  const result = await runner.run({ language: 'bash', code: 'echo partial-output' }, {})
  const elapsed = Date.now() - started
  assert.ok(elapsed < 3000, `hard stop waited too long: ${elapsed}ms`)
  assert.ok(terminateCalls >= 1, 'the wedged process range must be terminated')
  assert.equal(result.status, 'timeout')
  assert.equal(result.timed_out, true)
  assert.equal(result.cancelled, false)
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.ok(result.stdout.includes('partial-output'))
  assert.match(result.text, /\[timed out after 60ms\]$/)
  assert.doesNotMatch(result.text, /\[exit code:/)
  // Let the simulated provider settle so no dangling promises remain.
  for (const release of releases) release()
  await new Promise((resolve) => setImmediate(resolve))
})

// ---------------------------------------------------------------------------
// Cancellation (F1): an externally aborted call must never be reported as ok
// ---------------------------------------------------------------------------

test('cancelled: external abort with a provider whose done never settles ends cancelled after the hard stop and keeps partial output', async () => {
  const controller = new AbortController()
  let spawnCalls = 0
  let terminateCalls = 0
  const releases = []
  const spawn = () => {
    spawnCalls += 1
    // Wedged provider: done only resolves when the test releases it.
    const done = new Promise((resolve) => { releases.push(() => resolve({ exitCode: 0, signal: null })) })
    setTimeout(() => controller.abort(new Error('user cancelled')), 25)
    return {
      collected: {
        stdout: { readFrom: () => ({ text: 'partial-before-cancel\n', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      done,
      terminate: () => { terminateCalls += 1 },
      waitForExit: async () => true,
    }
  }
  const runner = createScriptRunner({
    spawn,
    config: { timeoutMs: 5000, graceMs: 20, hardStopSlackMs: 30, validateDistro: false },
  })
  const started = Date.now()
  const result = await runner.run({ language: 'bash', code: 'echo partial-before-cancel' }, { signal: controller.signal })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 3000, `cancel hard stop waited too long: ${elapsed}ms`)
  assert.equal(spawnCalls, 1)
  assert.ok(terminateCalls >= 1, 'the wedged process range must be terminated')
  assert.equal(result.ok, false)
  assert.equal(result.status, 'cancelled')
  assert.equal(result.error_class, 'cancelled')
  assert.equal(result.transport_ok, true)
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.equal(result.cancelled, true)
  // Captured output is not discarded just because the provider never settled.
  assert.equal(result.stdout, 'partial-before-cancel\n')
  assert.equal(result.stderr, '')
  assert.ok(result.text.startsWith('partial-before-cancel\n'))
  assert.equal(result.text.split('\n').at(-1), '[cancelled]')
  assert.doesNotMatch(result.text, /\[exit code:|\[signal:|\[timed out|\[config error\]/)
  // Let the simulated provider settle so no dangling promises remain.
  for (const release of releases) release()
  await new Promise((resolve) => setImmediate(resolve))
})

test('cancelled: a provider whose done rejects after the external abort is cancelled, not ok or config_error', async () => {
  const controller = new AbortController()
  let spawnCalls = 0
  let rejections = 0
  const spawn = (spec) => {
    spawnCalls += 1
    let rejectDone
    const done = new Promise((_, reject) => { rejectDone = reject })
    // Emulate a provider whose termination procedure rejects done once the
    // runtime's controller aborts the spawn signal.
    spec.signal?.addEventListener('abort', () => {
      rejections += 1
      rejectDone(new Error('process range terminated by abort'))
    }, { once: true })
    setTimeout(() => controller.abort(new Error('user cancelled')), 25)
    return {
      collected: {
        stdout: { readFrom: () => ({ text: 'partial-reject\n', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: 'cleanup notice\n', nextOffset: 0, lossy: false }) },
      },
      done,
      terminate: () => {},
      waitForExit: async () => true,
    }
  }
  const runner = createScriptRunner({
    spawn,
    config: { timeoutMs: 5000, graceMs: 20, hardStopSlackMs: 30, validateDistro: false },
  })
  const started = Date.now()
  const result = await runner.run({ language: 'bash', code: 'echo partial-reject' }, { signal: controller.signal })
  const elapsed = Date.now() - started
  assert.ok(elapsed < 3000, `rejected-done cancellation waited too long: ${elapsed}ms`)
  assert.equal(spawnCalls, 1)
  assert.ok(rejections >= 1, 'the provider must have rejected done after the abort')
  assert.equal(result.ok, false)
  assert.equal(result.status, 'cancelled')
  assert.equal(result.error_class, 'cancelled')
  assert.equal(result.transport_ok, true)
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.equal(result.timed_out, false)
  assert.equal(result.cancelled, true)
  assert.equal(result.stdout, 'partial-reject\n')
  assert.equal(result.stderr, 'cleanup notice\n')
  assert.ok(result.text.includes('partial-reject'))
  assert.ok(result.text.includes('cleanup notice'))
  assert.equal(result.text.split('\n').at(-1), '[cancelled]')
  assert.doesNotMatch(result.text, /\[config error\]|\[exit code:|\[signal:|\[timed out/)
})

test('cancelled precedence: real non-zero exit or signal still wins status; zero or absent exit becomes cancelled', async () => {
  const scenarios = [
    {
      name: 'zero exit', outcome: { exitCode: 0, signal: null },
      status: 'cancelled', errorClass: 'cancelled', exitCode: 0, signal: null,
      suffix: ['[exit code: 0]', '[cancelled]'], exitMarkers: 1,
    },
    {
      name: 'absent exit', outcome: { exitCode: null, signal: null },
      status: 'cancelled', errorClass: 'cancelled', exitCode: null, signal: null,
      suffix: ['[cancelled]'], exitMarkers: 0,
    },
    {
      name: 'non-zero exit', outcome: { exitCode: 7, signal: null },
      status: 'nonzero_exit', errorClass: 'nonzero_exit', exitCode: 7, signal: null,
      suffix: ['[exit code: 7]', '[cancelled]'], exitMarkers: 1,
    },
    {
      name: 'real signal', outcome: { exitCode: null, signal: 'SIGKILL' },
      status: 'signalled', errorClass: 'signalled', exitCode: null, signal: 'SIGKILL',
      suffix: ['[signal: SIGKILL]', '[cancelled]'], exitMarkers: 0,
    },
    {
      name: 'signal with numeric exit', outcome: { exitCode: 9, signal: 'SIGTERM' },
      status: 'signalled', errorClass: 'signalled', exitCode: 9, signal: 'SIGTERM',
      suffix: ['[exit code: 9]', '[signal: SIGTERM]', '[cancelled]'], exitMarkers: 1,
    },
  ]
  for (const scenario of scenarios) {
    const controller = new AbortController()
    const spawn = (spec) => {
      let resolveDone
      const done = new Promise((resolve) => { resolveDone = resolve })
      spec.signal?.addEventListener('abort', () => resolveDone(scenario.outcome), { once: true })
      setTimeout(() => controller.abort(new Error('user cancelled')), 20)
      return {
        collected: {
          stdout: { readFrom: () => ({ text: `body-${scenario.name}\n`, nextOffset: 0, lossy: false }) },
          stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        },
        done,
        terminate: () => {},
        waitForExit: async () => true,
      }
    }
    const runner = createScriptRunner({
      spawn,
      config: { timeoutMs: 5000, graceMs: 20, hardStopSlackMs: 30, validateDistro: false },
    })
    const result = await runner.run({ language: 'bash', code: 'echo body' }, { signal: controller.signal })
    assert.equal(result.cancelled, true, `${scenario.name}: cancelled fact must be echoed`)
    assert.equal(result.status, scenario.status, scenario.name)
    assert.equal(result.error_class, scenario.errorClass, scenario.name)
    assert.equal(result.ok, false, scenario.name)
    assert.equal(result.exit_code, scenario.exitCode, scenario.name)
    assert.equal(result.signal, scenario.signal, scenario.name)
    assert.equal(result.timed_out, false, scenario.name)
    assert.equal(result.transport_ok, true, scenario.name)
    assert.ok(result.stdout.includes(`body-${scenario.name}`), scenario.name)
    const lines = result.text.split('\n')
    assert.deepEqual(lines.slice(-scenario.suffix.length), scenario.suffix, scenario.name)
    assert.equal(lines.filter((line) => line.startsWith('[exit code:')).length, scenario.exitMarkers, scenario.name)
  }
})

test('cancelled fact marker survives timeout precedence when the caller also aborts', async () => {
  const controller = new AbortController()
  let terminateCalls = 0
  const spawn = () => {
    const done = new Promise(() => {})
    // Timeout fires at 40ms; the external abort follows at 90ms while the hard
    // stop is still pending (40ms + grace 100ms + slack 20ms).
    setTimeout(() => controller.abort(new Error('user cancelled too')), 90)
    return {
      collected: {
        stdout: { readFrom: () => ({ text: 'timeout-cancel\n', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      done,
      terminate: () => { terminateCalls += 1 },
      waitForExit: async () => true,
    }
  }
  const runner = createScriptRunner({
    spawn,
    config: { timeoutMs: 40, graceMs: 100, hardStopSlackMs: 20, validateDistro: false },
  })
  const result = await runner.run({ language: 'bash', code: 'echo timeout-cancel' }, { signal: controller.signal })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'timeout')
  assert.equal(result.error_class, 'timeout')
  assert.equal(result.timed_out, true)
  assert.equal(result.cancelled, true)
  assert.equal(result.exit_code, null)
  assert.equal(result.signal, null)
  assert.ok(terminateCalls >= 1)
  assert.ok(result.stdout.includes('timeout-cancel'))
  const lines = result.text.split('\n')
  assert.deepEqual(lines.slice(-2), ['[timed out after 40ms]', '[cancelled]'])
  assert.equal(lines.filter((line) => line === '[cancelled]').length, 1)
})

test('cancelled: an AbortSignal during the WSL distro pre-flight yields a cancelled transport outcome', async () => {
  const controller = new AbortController()
  let spawnCalls = 0
  const spawn = (spec) => {
    spawnCalls += 1
    const done = new Promise((_, reject) => {
      spec.signal?.addEventListener('abort', () => reject(new Error('listing aborted')), { once: true })
    })
    setTimeout(() => controller.abort(new Error('user cancelled')), 20)
    return {
      collected: {
        stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      done,
      terminate: () => {},
      waitForExit: async () => true,
    }
  }
  const runner = createProcessRunner({ spawn, config: { distro: 'kali-linux', validateDistro: true } })
  const invocation = planScriptInvocation({
    language: 'bash', platform: 'win32', scriptPath: 'C:\\Temp\\s.sh', workdir: 'C:\\Temp', hostCwd: 'C:\\Temp', distro: 'kali-linux',
  })
  const outcome = await runner.execute(invocation, { timeoutMs: 5000, signal: controller.signal })
  assert.equal(spawnCalls, 1, 'only the distro listing may have been attempted')
  assert.equal(outcome.transportOk, true)
  assert.equal(outcome.cancelled, true)
  assert.equal(outcome.exitCode, null)
  assert.equal(outcome.signal, null)
  assert.equal(outcome.timedOut, false)
  const result = makeToolResult({
    transportOk: outcome.transportOk,
    exitCode: outcome.exitCode,
    signal: outcome.signal,
    timedOut: outcome.timedOut,
    cancelled: outcome.cancelled,
    timeoutMs: outcome.timeoutMs,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    durationMs: outcome.durationMs,
    executionDomain: outcome.executionDomain,
    spillRef: outcome.spillRef,
  })
  assert.equal(result.status, 'cancelled')
  assert.equal(result.error_class, 'cancelled')
  assert.equal(result.ok, false)
  assert.equal(result.transport_ok, true)
  assert.equal(result.cancelled, true)
  assert.equal(result.text, '[cancelled]')
})

// ---------------------------------------------------------------------------
// Spill (provider byte cap + result display budget)
// ---------------------------------------------------------------------------

test('e2e spill: output beyond maxOutputBytes keeps complete per-stream spill files and head+tail display', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const outHead = 'OUT-HEAD|'
  const outTail = '|OUT-TAIL'
  const errHead = 'ERR-HEAD|'
  const errTail = '|ERR-TAIL'
  const outBody = 'o'.repeat(1200)
  const errBody = 'e'.repeat(900)
  const expectedOut = outHead + outBody + outTail
  const expectedErr = errHead + errBody + errTail
  const code = [
    'import sys',
    'sys.stdout.write(' + JSON.stringify(outHead) + ' + ' + JSON.stringify(outBody) + ' + ' + JSON.stringify(outTail) + ')',
    'sys.stderr.write(' + JSON.stringify(errHead) + ' + ' + JSON.stringify(errBody) + ' + ' + JSON.stringify(errTail) + ')',
  ].join('\n')

  const config = { timeoutMs: 30000, maxOutputBytes: 256, spillMaxBytes: 4 * 1024 * 1024, maxChars: 500 }
  const result = await runTool(adapter, config, { language: 'python', code })
  t.after(() => cleanupOwnSpills(adapter, result))

  assert.equal(result.status, 'ok')
  assert.equal(result.ok, true)
  assert.equal(result.exit_code, 0)
  assert.equal(result.execution_domain, DOMAIN)
  // output_chars and diagnostics are computed on the complete raw streams.
  assert.equal(result.output_chars, expectedOut.length + expectedErr.length)
  assert.equal(result.output_truncated, true)
  assert.ok(result.stdout.length + result.stderr.length <= 500, `display budget exceeded: ${result.stdout.length}+${result.stderr.length}`)
  assert.deepEqual(result.diagnostics, {
    python_traceback: false, missing_dependency: false, missing_path_or_command: false, local_fs_permission: false,
  })

  // Structured fields keep head + marker + tail and the marker carries the stream's spill path.
  assert.ok(result.stdout.startsWith(outHead), result.stdout.slice(0, 80))
  assert.ok(result.stdout.endsWith(outTail), result.stdout.slice(-80))
  assert.match(result.stdout, /\[output truncated: \d+ chars omitted; full output: /)
  assert.ok(result.stderr.startsWith(errHead), result.stderr.slice(0, 80))
  assert.ok(result.stderr.endsWith(errTail), result.stderr.slice(-80))
  assert.match(result.stderr, /\[output truncated: \d+ chars omitted; full output: /)

  assert.ok(result.spill_ref !== null && typeof result.spill_ref === 'object')
  const outPath = result.spill_ref.stdout
  const errPath = result.spill_ref.stderr
  assert.equal(typeof outPath, 'string')
  assert.equal(typeof errPath, 'string')
  assert.equal(path.dirname(outPath), adapter.spillDir, 'provider spill should be reused when available')
  assert.equal(path.dirname(errPath), adapter.spillDir)
  assert.equal(readFileSync(outPath, 'utf8'), expectedOut)
  assert.equal(readFileSync(errPath, 'utf8'), expectedErr)
  // The path appears inside the structured truncation marker.
  assert.ok(result.stdout.includes(outPath))
  assert.ok(result.stderr.includes(errPath))
  // Model-facing text: body carries the markers, then the authoritative exit line.
  assert.ok(result.text.includes(outPath))
  assert.ok(result.text.includes(errPath))
  const lines = result.text.split('\n')
  assert.equal(lines.at(-1), '[exit code: 0]')
  assert.ok(lines.some((line) => line.startsWith('OUT-HEAD|')))
  assert.ok(lines.some((line) => line.startsWith('ERR-HEAD|')))
  // Temp script is gone; spill files stay available after the call.
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'python')), false)
  assert.ok(existsSync(outPath))
  assert.ok(existsSync(errPath))
})

test('e2e spill: display-budget truncation below maxOutputBytes still preserves complete outputs', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const expectedOut = 'S-' + '汉'.repeat(800) + '-S'
  const expectedErr = 'TINY-ERR'
  const code = [
    'import sys',
    'sys.stdout.reconfigure(encoding="utf-8")',
    'sys.stderr.reconfigure(encoding="utf-8")',
    'sys.stdout.write("S-" + "汉" * 800 + "-S")',
    'sys.stderr.write("TINY-ERR")',
  ].join('\n')

  // 2404 stdout bytes + 8 stderr bytes are far below maxOutputBytes (65536),
  // so the provider never spills; the result budget (400) still truncates.
  const config = { timeoutMs: 30000, maxOutputBytes: 65536, maxChars: 400 }
  const result = await runTool(adapter, config, { language: 'python', code })
  t.after(() => cleanupOwnSpills(adapter, result))

  assert.equal(result.status, 'ok')
  assert.equal(result.exit_code, 0)
  assert.equal(result.output_chars, expectedOut.length + expectedErr.length)
  assert.equal(result.output_chars, 804 + 8)
  assert.equal(result.output_truncated, true)
  assert.ok(result.stdout.length + result.stderr.length <= 400)
  // The small stderr stream is kept whole; the large stdout stream is truncated.
  assert.equal(result.stderr, expectedErr)
  assert.ok(result.stdout.startsWith('S-'))
  assert.ok(result.stdout.endsWith('-S'))
  assert.match(result.stdout, /\[output truncated: \d+ chars omitted; full output: /)
  assert.ok(!result.stdout.includes(expectedOut), 'stdout should not contain the whole 804-char stream')

  assert.ok(result.spill_ref !== null && typeof result.spill_ref === 'object')
  const outPath = result.spill_ref.stdout
  const errPath = result.spill_ref.stderr
  assert.equal(typeof outPath, 'string')
  assert.equal(typeof errPath, 'string')
  // These are plugin-owned spill files (provider did not overflow).
  assert.notEqual(path.dirname(outPath), adapter.spillDir)
  assert.ok(!outPath.startsWith(adapter.spillDir + path.sep))
  const ownDir = path.dirname(outPath)
  assert.equal(path.dirname(errPath), ownDir)
  assert.equal(path.dirname(ownDir), tmpdir())
  assert.ok(path.basename(ownDir).startsWith('dsh-run-script-spills-'), ownDir)
  assert.notEqual(ownDir, path.join(tmpdir(), 'dsh-run-script-spills'))
  if (!IS_WINDOWS) {
    assert.equal(statSync(ownDir).mode & 0o777, 0o700, 'own spill directory must be private (0700)')
    assert.equal(statSync(outPath).mode & 0o777, 0o600, 'own spill file must be private (0600)')
  }
  assert.equal(readFileSync(outPath, 'utf8'), expectedOut)
  assert.equal(readFileSync(errPath, 'utf8'), expectedErr)
  assert.ok(result.stdout.includes(outPath))
  assert.equal(result.text.split('\n').at(-1), '[exit code: 0]')
  // Spill files survive the call and the temp script removal.
  assert.ok(existsSync(outPath))
  assert.ok(existsSync(errPath))
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'python')), false)
})

test('own spill directory is a random mkdtemp directory cached per runner (concurrent calls share it)', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const config = { timeoutMs: 30000, maxOutputBytes: 65536, maxChars: 120 }
  const { ctx, state } = createFakeCtx(adapter.spawn)
  apply(ctx, config)
  const definition = state.registered[0]
  const code = 'import sys\nsys.stdout.write("X" * 300)\n'

  // Two concurrent calls on the SAME runner must await one cached mkdtemp
  // Promise instead of creating two directories.
  const [first, second] = await Promise.all([
    definition.execute({ language: 'python', code }, {}),
    definition.execute({ language: 'python', code }, {}),
  ])
  t.after(() => { cleanupOwnSpills(adapter, first); cleanupOwnSpills(adapter, second) })
  for (const result of [first, second]) {
    assert.equal(result.status, 'ok')
    assert.equal(result.exit_code, 0)
    assert.equal(result.output_chars, 300)
    assert.equal(result.output_truncated, true)
    assert.ok(result.spill_ref !== null && typeof result.spill_ref === 'object')
    assert.equal(typeof result.spill_ref.stdout, 'string')
    assert.equal(typeof result.spill_ref.stderr, 'string')
    assert.equal(readFileSync(result.spill_ref.stdout, 'utf8'), 'X'.repeat(300))
    assert.equal(readFileSync(result.spill_ref.stderr, 'utf8'), '')
  }
  const dirOne = path.dirname(first.spill_ref.stdout)
  const dirTwo = path.dirname(second.spill_ref.stdout)
  assert.equal(dirOne, dirTwo, 'concurrent spills in one runner must share the cached directory')
  assert.equal(path.dirname(first.spill_ref.stderr), dirOne)
  assert.equal(path.dirname(dirOne), tmpdir())
  assert.ok(path.basename(dirOne).startsWith('dsh-run-script-spills-'), dirOne)
  assert.notEqual(dirOne, path.join(tmpdir(), 'dsh-run-script-spills'))
  assert.ok(!dirOne.startsWith(adapter.spillDir + path.sep))
  if (!IS_WINDOWS) {
    assert.equal(statSync(dirOne).mode & 0o777, 0o700, 'private spill directory mode')
    assert.equal(statSync(first.spill_ref.stdout).mode & 0o777, 0o600, 'private spill file mode')
  }

  // A second runner instance owns a different random spill directory.
  const third = await runTool(adapter, config, { language: 'python', code })
  t.after(() => cleanupOwnSpills(adapter, third))
  assert.equal(third.status, 'ok')
  assert.equal(third.output_chars, 300)
  assert.equal(third.output_truncated, true)
  const dirThree = path.dirname(third.spill_ref.stdout)
  assert.notEqual(dirThree, dirOne, 'each runner instance must own a separate spill directory')
  assert.equal(path.dirname(dirThree), tmpdir())
  assert.ok(path.basename(dirThree).startsWith('dsh-run-script-spills-'), dirThree)
  assert.equal(readFileSync(third.spill_ref.stdout, 'utf8'), 'X'.repeat(300))
})

test('spill overflow beyond spillMaxBytes degrades honestly: retained tail plus an explicit notice', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const code = 'import sys\nsys.stdout.write("x" * 500)\n'
  const config = { timeoutMs: 30000, maxOutputBytes: 64, spillMaxBytes: 128, maxChars: 2000 }
  const result = await runTool(adapter, config, { language: 'python', code })
  t.after(() => cleanupOwnSpills(adapter, result))
  assert.equal(result.status, 'ok')
  assert.equal(result.exit_code, 0)
  // The provider dropped the oversized spill; only the 64-byte tail arrived.
  assert.equal(result.spill_ref, null)
  assert.ok(result.stdout.startsWith('[run_script] complete stdout output was unavailable'), result.stdout.slice(0, 140))
  assert.ok(result.stdout.endsWith('x'.repeat(64)))
  assert.ok(!result.stdout.includes('x'.repeat(65)))
  assert.ok(result.text.includes('[run_script] complete stdout output was unavailable'))
  assert.equal(result.text.split('\n').at(-1), '[exit code: 0]')
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'python')), false)
})

test('oversized stderr also spills/references correctly while stdout stays whole', async (t) => {
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const expectedOut = 'small-stdout\n'
  const expectedErr = 'E' + 'r'.repeat(3000) + 'E'
  const code = [
    'import sys',
    'sys.stdout.write("small-stdout\\n")',
    'sys.stderr.write("E" + "r" * 3000 + "E")',
  ].join('\n')
  const result = await runTool(adapter, { timeoutMs: 30000, maxOutputBytes: 512, maxChars: 300 }, { language: 'python', code })
  t.after(() => cleanupOwnSpills(adapter, result))
  assert.equal(result.status, 'ok')
  assert.equal(result.output_chars, expectedOut.length + expectedErr.length)
  assert.equal(result.output_truncated, true)
  assert.equal(result.stdout, expectedOut)
  assert.ok(result.stderr.startsWith('E'))
  assert.ok(result.stderr.endsWith('E'))
  assert.ok(result.stderr.length <= 300)
  assert.ok(result.spill_ref !== null && typeof result.spill_ref === 'object')
  assert.equal(readFileSync(result.spill_ref.stderr, 'utf8'), expectedErr)
  assert.equal(readFileSync(result.spill_ref.stdout, 'utf8'), expectedOut)
  assert.ok(result.stderr.includes(result.spill_ref.stderr))
  assert.equal(result.text.split('\n').at(-1), '[exit code: 0]')
})

// ---------------------------------------------------------------------------
// Optional PowerShell e2e when pwsh exists locally
// ---------------------------------------------------------------------------

test('e2e: powershell (skipped when pwsh is not installed)', async (t) => {
  const available = await new Promise((resolve) => {
    let child
    try {
      child = spawnChild(IS_WINDOWS ? 'pwsh.exe' : 'pwsh', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], {
        stdio: 'ignore', windowsHide: true,
      })
    } catch {
      resolve(false)
      return
    }
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
  if (!available) {
    t.skip('pwsh is not installed on this host')
    return
  }
  const adapter = createNodeSpawn()
  t.after(() => adapter.cleanup())
  const { base, dir } = await makeChineseWorkdir()
  t.after(() => rm(base, { recursive: true, force: true }))
  const code = [
    'param([string]$First, [string]$Second)',
    'Write-Output "ps-start"',
    'Write-Output ("first=" + $First)',
    'Write-Output ("second=" + $Second)',
    'Write-Output ("sum=" + (6 * 7))',
  ].join('\n')
  const result = await runTool(adapter, { timeoutMs: 30000 }, {
    language: 'powershell', code, args: ['-First', '值 一', '-Second', "it's"], workdir: dir, stdin: 'ignored\n',
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.exit_code, 0)
  assert.equal(result.execution_domain, IS_WINDOWS ? 'windows' : 'linux')
  assert.ok(result.stdout.includes('ps-start'), result.stdout)
  assert.ok(result.stdout.includes('first=值 一'), result.stdout)
  assert.ok(result.stdout.includes("second=it's"), result.stdout)
  assert.ok(result.stdout.includes('sum=42'), result.stdout)
  assert.equal(result.text.split('\n').at(-1), '[exit code: 0]')
  assert.equal(existsSync(tempDirOfLastLaunch(adapter, 'powershell')), false)
})
