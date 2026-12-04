import assert from 'node:assert/strict'
import test from 'node:test'
import { wslSpecs } from '../../plugins/cli-layer/manifest.mjs'
import { createRunner } from '../../plugins/cli-layer/exec.mjs'
import { createEnvResolver } from '../../plugins/cli-layer/env.mjs'
import { makeDefinition } from '../../plugins/cli-layer/definition.mjs'
import { nodeSpawn } from './node-spawn.mjs'

const probes = {
  gdb: ['--version'],
  'gdb-multiarch': ['--version'],
  radare2: ['-v'],
  rabin2: ['-h'],
  objdump: ['--version'],
  readelf: ['--version'],
  strings: ['--version'],
  nm: ['--version'],
  'ghidra-headless': ['-help'],
  ROPgadget: ['--help'],
  'qemu-user': ['-version'],
  checksec: ['--help'],
  openssl: ['version'],
  'pari-gp': ['-v'],
  gcc: ['--version'],
  java: ['-version'],
  tshark: ['-v'],
  capinfos: ['-h'],
  binwalk: ['--help'],
  exiftool: ['-ver'],
  foremost: ['-V'],
  sleuthkit: ['-V'],
  volatility3: ['-h'],
  '7z': [],
  sqlite3: ['-version'],
  steghide: ['--version'],
  stegseek: ['--version'],
  zsteg: ['-h'],
  hashcat: ['--version'],
  john: ['--help'],
  cuobjdump: ['--version'],
  nvdisasm: ['--version'],
  ptxas: ['--version'],
}

const missing = new Set(['checksec', 'cuobjdump', 'nvdisasm', 'ptxas'])
const runner = createRunner({ spawn: nodeSpawn })
const envFor = createEnvResolver({ runner, config: {} })

for (const spec of wslSpecs) {
  test(`launches ${spec.name} through the WSL seam`, async () => {
    const definition = makeDefinition(spec, runner, {}, envFor)
    const result = await definition.execute(
      { workdir: process.cwd(), argv: probes[spec.name] ?? ['--help'] },
      { signal: new AbortController().signal },
    )
    assert.equal(typeof result.text, 'string')
    if (missing.has(spec.name)) {
      assert.match(result.text, /No such file or directory/, `${spec.name}: ${result.text}`)
    } else {
      assert.ok(!/No such file or directory/.test(result.text), `${spec.name}: ${result.text}`)
    }
  })
}
