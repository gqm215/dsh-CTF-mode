import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLaunch, DEFAULT_PWSH, DEFAULT_WSL } from '../../plugins/cli-beta/launcher.mjs'

test('direct WSL launch carries argv without a shell', () => {
  const out = buildLaunch(
    { side: 'wsl', launcher: 'direct', binary: 'objdump', argv: ['-h', 'a b'] },
    { cwd: 'D:\\CTF\\Test', config: {} },
  )
  assert.deepEqual(out.argv, [
    DEFAULT_WSL, '--cd', '/mnt/d/CTF/Test', '-e', '/usr/bin/env',
    'objdump', '-h', 'a b',
  ])
})

test('direct WSL launch injects env names before the binary', () => {
  const out = buildLaunch(
    { side: 'wsl', launcher: 'direct', binary: 'true', argv: [] },
    { cwd: 'D:\\CTF\\Test', env: { LD_LIBRARY_PATH: '.' }, config: {} },
  )
  assert.equal(out.argv.at(-2), 'LD_LIBRARY_PATH=.')
  assert.equal(out.argv.at(-1), 'true')
})

test('direct Windows launch uses the exe directly', () => {
  const out = buildLaunch(
    { side: 'win', launcher: 'direct', binary: 'C:\\tools\\idat.exe', argv: ['-A'] },
    { cwd: 'C:\\work', config: {} },
  )
  assert.deepEqual(out.argv, ['C:\\tools\\idat.exe', '-A'])
})

test('fixed-pwsh launch is a constant launcher plus argv', () => {
  const out = buildLaunch(
    { side: 'win', launcher: 'fixed-pwsh', script: 'C:\\scripts\\efind.ps1', argv: ['a && b'] },
    { cwd: 'C:\\work', config: {} },
  )
  assert.deepEqual(out.argv, [DEFAULT_PWSH, '-NoProfile', '-File', 'C:\\scripts\\efind.ps1', 'a && b'])
})

test('fixed-sh and python launch through WSL with a constant script', () => {
  const sh = buildLaunch(
    { side: 'wsl', launcher: 'fixed-sh', script: '/mnt/d/s.sh', argv: ['x y'] },
    { cwd: 'D:\\CTF', config: {} },
  )
  assert.deepEqual(sh.argv, [
    DEFAULT_WSL, '--cd', '/mnt/d/CTF', '-e', '/bin/sh', '/mnt/d/s.sh', 'x y',
  ])
  const py = buildLaunch(
    { side: 'wsl', launcher: 'python', script: '/mnt/d/s.py', argv: ['x y'] },
    { cwd: 'D:\\CTF', config: {} },
  )
  assert.deepEqual(py.argv, [
    DEFAULT_WSL, '--cd', '/mnt/d/CTF', '-e', '/usr/bin/env', 'python3', '/mnt/d/s.py', 'x y',
  ])
})
