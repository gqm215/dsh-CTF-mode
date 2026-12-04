import assert from 'node:assert/strict'
import test from 'node:test'
import { envPairs, expandHome, isWindowsPath, stringArray, toPosix } from '../../plugins/cli-layer/lib.mjs'

test('toPosix translates drives and leaves POSIX paths', () => {
  assert.equal(toPosix('D:\\CTF\\Test'), '/mnt/d/CTF/Test')
  assert.equal(toPosix('C:/Users/Geqim'), '/mnt/c/Users/Geqim')
  assert.equal(toPosix('/home/godfather'), '/home/godfather')
  assert.equal(toPosix('relative/file'), 'relative/file')
  assert.equal(toPosix(undefined), undefined)
})

test('isWindowsPath only matches drive paths', () => {
  assert.equal(isWindowsPath('D:\\x'), true)
  assert.equal(isWindowsPath('d:/x'), true)
  assert.equal(isWindowsPath('/mnt/d/x'), false)
  assert.equal(isWindowsPath('~/x'), false)
})

test('envPairs validates names and flattens values', () => {
  assert.deepEqual(envPairs({ LD_LIBRARY_PATH: '.' }), ['LD_LIBRARY_PATH=.'])
  assert.deepEqual(envPairs(undefined), [])
  assert.throws(() => envPairs({ 'bad name': 'x' }), /invalid environment/)
})

test('stringArray accepts string arrays only', () => {
  assert.deepEqual(stringArray(['-a', '-b'], 'argv'), ['-a', '-b'])
  assert.equal(stringArray(undefined, 'argv'), undefined)
  assert.throws(() => stringArray('x', 'argv'), /array of strings/)
  assert.throws(() => stringArray([1], 'argv'), /array of strings/)
})

test('expandHome resolves ~ and ~/ prefixes', () => {
  assert.equal(expandHome('~/CTF', '/home/u'), '/home/u/CTF')
  assert.equal(expandHome('~', '/home/u'), '/home/u')
  assert.equal(expandHome('/abs', '/home/u'), '/abs')
})
