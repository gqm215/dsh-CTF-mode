import assert from 'node:assert/strict'
import test from 'node:test'
import { specs } from '../../plugins/cli-layer/manifest.mjs'

const byName = Object.fromEntries(specs.map((spec) => [spec.name, spec]))

test('objdump defaults to Intel disassembly and translates the file path', () => {
  const out = byName.objdump.build({ file: 'D:\\CTF\\a.bin' })
  assert.deepEqual(out, { binary: 'objdump', argv: ['-d', '-M', 'intel', '/mnt/d/CTF/a.bin'] })
})

test('objdump modes map to fixed flags', () => {
  assert.deepEqual(byName.objdump.build({ file: 'a', mode: 'headers' }).argv, ['-h', 'a'])
  assert.deepEqual(byName.objdump.build({ file: 'a', mode: 'section', section: '.text' }).argv, ['-s', '-j', '.text', 'a'])
  assert.throws(() => byName.objdump.build({ file: 'a', mode: 'nope' }), /unknown mode/)
})

test('strings applies length and offset flags before the file', () => {
  const out = byName.strings.build({ file: 'D:/x/y', minLength: 6, offset: 'x' })
  assert.deepEqual(out, { binary: 'strings', argv: ['-a', '-n', '6', '-t', 'x', '/mnt/d/x/y'] })
})

test('tshark builds display/capture filters, fields, limit and stats', () => {
  const out = byName.tshark.build({
    pcap: 'D:\\CTF\\a.pcap',
    captureFilter: 'tcp port 80',
    displayFilter: 'http.request',
    fields: ['http.host', 'http.request.uri'],
    limit: 5,
    stats: 'io,phs',
  })
  assert.deepEqual(out.argv, [
    '-n', '-r', '/mnt/d/CTF/a.pcap',
    '-f', 'tcp port 80',
    '-Y', 'http.request',
    '-c', '5',
    '-T', 'fields', '-e', 'http.host', '-e', 'http.request.uri',
    '-q', '-z', 'io,phs',
  ])
})

test('argv override bypasses structured fields', () => {
  const out = byName.tshark.build({ argv: ['-r', 'x.pcap', '-V'] })
  assert.deepEqual(out, { binary: 'tshark', argv: ['-r', 'x.pcap', '-V'] })
})

test('missing required field throws unless argv is given', () => {
  assert.throws(() => byName.objdump.build({}), /file.*required/)
  assert.doesNotThrow(() => byName.objdump.build({ argv: ['-h'] }))
})
