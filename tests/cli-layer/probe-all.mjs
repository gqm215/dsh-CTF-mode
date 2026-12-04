/** Manual probe: run every WSL spec once through the real seam. */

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

const runner = createRunner({ spawn: nodeSpawn })
const envFor = createEnvResolver({ runner, config: {} })

for (const spec of wslSpecs) {
  const definition = makeDefinition(spec, runner, {}, envFor)
  const args = { workdir: process.cwd(), argv: probes[spec.name] ?? ['--help'] }
  let text = ''
  try {
    const result = await definition.execute(args, { signal: new AbortController().signal })
    text = result.text
  } catch (error) {
    text = `THREW: ${error?.message ?? error}`
  }
  const first = text.split('\n').slice(0, 2).join(' | ').slice(0, 160)
  console.log(`${spec.name.padEnd(18)} ${first}`)
}
