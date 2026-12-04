import assert from 'node:assert/strict'
import test from 'node:test'
import { wslSpecs } from '../../plugins/cli-layer/manifest.mjs'

const byName = Object.fromEntries(wslSpecs.map((spec) => [spec.name, spec]))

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

test('gdb batches -ex commands and uses --args', () => {
  const out = byName.gdb.build({
    program: 'D:\\CTF\\pwn',
    commands: ['b *main+1', 'run'],
    programArgs: ['A', 'D:\\CTF\\in'],
  })
  assert.deepEqual(out.argv, ['-q', '-nx', '-batch', '-ex', 'b *main+1', '-ex', 'run', '--args', '/mnt/d/CTF/pwn', 'A', '/mnt/d/CTF/in'])
})

test('radare2 defaults to -A and ordered -c commands', () => {
  const out = byName.radare2.build({ file: 'a', commands: ['aaa', 'pdf'] })
  assert.deepEqual(out.argv, ['-q', '-2', '-A', '-e', 'scr.color=0', '-c', 'aaa', '-c', 'pdf', 'a'])
})

test('ghidra headless maps project/import/postScript', () => {
  const out = byName['ghidra-headless'].build({
    projectDir: 'D:\\proj',
    projectName: 'p',
    importFile: 'D:\\bin',
    postScript: 'decomp.py',
    deleteProject: true,
  })
  assert.deepEqual(out.argv, ['/mnt/d/proj', 'p', '-import', '/mnt/d/bin', '-postScript', 'decomp.py', '-deleteProject'])
})

test('john puts flags before the hash file', () => {
  const out = byName.john.build({ hashFile: 'D:\\h', format: 'raw-md5', wordlist: 'D:\\w', rules: true })
  assert.deepEqual(out.argv, ['--format=raw-md5', '--wordlist=/mnt/d/w', '--rules', '/mnt/d/h'])
})

test('7z builds action/archive/output', () => {
  const out = byName['7z'].build({ action: 'extract', archive: 'D:\\a.7z', outputDir: 'D:\\out' })
  assert.deepEqual(out.argv, ['x', '/mnt/d/a.7z', '-o/mnt/d/out'])
})
