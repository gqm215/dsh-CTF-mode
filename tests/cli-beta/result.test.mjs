import assert from 'node:assert/strict'
import test from 'node:test'
import { efindFacts, makeResult, objdumpFacts, tsharkFacts } from '../../plugins/cli-beta/result.mjs'

test('tsharkFacts maps tab-separated lines to named rows', () => {
  const facts = tsharkFacts('a.com\t/index\nb.com\t/x\n', ['http.host', 'http.request.uri'])
  assert.equal(facts.count, 2)
  assert.deepEqual(facts.rows[0], { 'http.host': 'a.com', 'http.request.uri': '/index' })
})

test('tsharkFacts returns null without fields', () => {
  assert.equal(tsharkFacts('x', []), null)
})

test('objdumpFacts extracts format and section names', () => {
  const facts = objdumpFacts('/bin/true:     file format elf64-x86-64\n\nSections:\nIdx Name          Size\n  0 .interp       0000001c\n  1 .note.gnu.property 00000020\n')
  assert.equal(facts.format, 'elf64-x86-64')
  assert.deepEqual(facts.sections, ['.interp', '.note.gnu.property'])
})

test('efindFacts parses the script JSON shape (results/count/ghosts)', () => {
  assert.deepEqual(efindFacts('[{"path":"a"}]'), { count: 1, ghosts: 0, items: [{ path: 'a' }] })
  assert.deepEqual(efindFacts('{"count":1,"ghosts":1,"results":[{"path":"a"}]}'), {
    count: 1,
    ghosts: 1,
    items: [{ path: 'a' }],
  })
  assert.deepEqual(efindFacts('{"items":[{"path":"a"},{"path":"b"}]}'), {
    count: 2,
    ghosts: 0,
    items: [{ path: 'a' }, { path: 'b' }],
  })
  assert.equal(efindFacts('not json'), null)
})

test('makeResult keeps summary/raw, drops empty optional fields', () => {
  const result = makeResult({ stdout: 'TShark 4.6.4\nrest\n', exitCode: 0, sandbox: 'full' })
  assert.match(result.summary, /^TShark 4\.6\.4/)
  assert.equal(result.raw, 'TShark 4.6.4\nrest')
  assert.equal(result.sandbox, 'full')
  assert.equal('facts' in result, false)
  assert.equal('artifact' in result, false)
})

test('makeResult accepts an explicit summary', () => {
  const result = makeResult({ stdout: 'ignored', maxRaw: 4, summaryText: '3 live results' })
  assert.equal(result.summary, '3 live results')
  assert.equal(result.raw, 'igno')
})

test('makeResult reports exit code and timeout', () => {
  const failed = makeResult({ stdout: '', stderr: 'boom', exitCode: 2 })
  assert.match(failed.summary, /^exit 2: boom/)
  assert.equal(failed.exitCode, 2)
  const timed = makeResult({ stdout: '', stderr: '', timedOut: true })
  assert.equal(timed.summary, 'timed out')
})

test('objdumpFacts returns null when the output has no file-format line', () => {
  assert.equal(objdumpFacts('GNU objdump (GNU Binutils for Ubuntu) 2.46\n'), null)
})
