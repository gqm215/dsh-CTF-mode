import assert from 'node:assert/strict'
import test from 'node:test'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'
import { fullSpecs } from '../../plugins/cli-beta/full.mjs'
import { binwalkFacts, checksecFacts, exiftoolFacts, ffufFacts, foremostFacts, hashcatFacts, nmapFacts, readelfFacts, stringsFacts } from '../../plugins/cli-beta/result.mjs'

const CHECKsec = `[*] '/usr/bin/ls'
    Arch:       amd64-64-little
    RELRO:      Full RELRO
    Stack:      Canary found
    NX:         NX enabled
    PIE:        PIE enabled
`

const READELF = `ELF Header:
  Magic:   7f 45 4c 46 02 01 01 00 00 00 00 00 00 00 00 00
  Class:                             ELF64
  Data:                              2's complement, little endian
  Type:                              DYN (Position-Independent Executable file)
  Machine:                           Advanced Micro Devices X86-64
  Entry point address:               0x6760
`

const NMAP = `PORT   STATE  SERVICE
22/tcp closed ssh
80/tcp closed http
`

const BINWALK = `
DECIMAL       HEXADECIMAL     DESCRIPTION
--------------------------------------------------------------------------------
13            0xD             GIF image data, version "89a",
`

const EXIF = `ExifTool Version Number         : 13.55
File Type                       : PNG
Image Width                     : 1024
`

test('checksecFacts maps the mitigation lines', () => {
  assert.deepEqual(checksecFacts(CHECKsec), { relro: 'full', canary: true, nx: true, pie: true, fortify: null })
})

test('readelfFacts maps the header fields', () => {
  const facts = readelfFacts(READELF)
  assert.equal(facts.class, 'ELF64')
  assert.match(facts.machine, /X86-64/)
  assert.match(facts.type, /DYN/)
})

test('nmapFacts maps the port table', () => {
  const facts = nmapFacts(NMAP)
  assert.equal(facts.ports.length, 2)
  assert.equal(facts.open, 0)
  assert.deepEqual(facts.ports[0], { port: 22, proto: 'tcp', state: 'closed', service: 'ssh' })
})

test('binwalkFacts maps offset rows', () => {
  const facts = binwalkFacts(BINWALK)
  assert.equal(facts.signatures.length, 1)
  assert.deepEqual(facts.signatures[0], { offset: 13, hex: '0xD', description: 'GIF image data, version "89a",' })
})

test('exiftoolFacts maps key/value rows', () => {
  const facts = exiftoolFacts(EXIF)
  assert.equal(facts.fields['File Type'], 'PNG')
  assert.equal(facts.fields['Image Width'], '1024')
})

test('stringsFacts counts and samples', () => {
  assert.deepEqual(stringsFacts('a\nb\na\n'), { count: 3, sample: ['a', 'b', 'a'] })
})

test('parsers return null instead of inventing facts', () => {
  assert.equal(checksecFacts('hello\n'), null)
  assert.equal(nmapFacts('PORT STATE SERVICE\n'), null)
  assert.equal(binwalkFacts('nothing here\n'), null)
  assert.equal(readelfFacts('hello\n'), null)
})

test('the definition carries facts and a summary for a parsed tool', async () => {
  const spec = fullSpecs.find((item) => item.name === 'nmap')
  const executor = {
    run: async () => ({ stdout: NMAP, stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }),
  }
  const result = await makeDefinition(spec, executor, {}).execute({ argv: [] })
  assert.equal(result.summary, '0/2 open ports')
  assert.equal(result.facts.open, 0)
})

test('ffufFacts extracts status lines', () => {
  const facts = ffufFacts('index                   [Status: 200, Size: 1234, Words: 5, Lines: 2, Duration: 3ms]\n')
  assert.equal(facts.count, 1)
  assert.deepEqual(facts.hits[0], { path: 'index', status: 200, size: 1234 })
})

test('hashcatFacts extracts device blocks', () => {
  const sample = 'OpenCL Platform ID #1\n\n  Backend Device ID #01\n    Type...........: CPU\n    Name...........: cpu-haswell\n    Processor(s)...: 8\n'
  const facts = hashcatFacts(sample)
  assert.equal(facts.count, 1)
  assert.equal(facts.devices[0].type, 'CPU')
  assert.equal(facts.devices[0].processors, '8')
})

test('foremostFacts counts processed inputs', () => {
  assert.deepEqual(foremostFacts('Processing: a.png\n|*|\nProcessing: b.png\n'), { processed: 2 })
  assert.equal(foremostFacts('nothing\n'), null)
})
