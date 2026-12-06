#!/usr/bin/env node
/** Preflight: check every registered binary where its spec says it lives.
 *
 * Run before a solve (or after a toolchain update). Exit 1 when a binary is
 * missing from its assigned distro, so CI and a human both notice.
 *
 *   node tools/preflight.mjs
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fullSpecs } from '../plugins/cli-beta/full.mjs'

const WSL = process.env.CTF_WSL_EXE ?? 'C:\\Windows\\System32\\wsl.exe'

function binaryOf(spec) {
  try {
    const built = spec.build({ argv: ['--help'] }, { config: { distro: spec.distro ?? 'kali-linux' } })
    return built?.binary ?? spec.binary ?? null
  } catch {
    return spec.binary ?? null
  }
}

function quote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function checkDistro(distro, bins) {
  const paths = bins.filter((bin) => bin.startsWith('/'))
  const names = bins.filter((bin) => !bin.startsWith('/'))
  const script = [
    ...paths.map((path) => `[ -x ${quote(path)} ] || echo 'MISS ${path}'`),
    ...names.map((name) => `command -v ${quote(name)} >/dev/null 2>&1 || echo 'MISS ${name}'`),
  ].join('\n')
  const result = spawnSync(WSL, ['-d', distro, '-e', 'bash', '-lc', script], { encoding: 'utf8', timeout: 120000 })
  if (result.error) throw result.error
  return new Set(
    (result.stdout || '')
      .split('\n')
      .filter((line) => line.startsWith('MISS '))
      .map((line) => line.slice(5)),
  )
}

const wsl = fullSpecs.filter((spec) => spec.side === 'wsl').map((spec) => ({ ...spec, bin: binaryOf(spec) }))
const win = fullSpecs.filter((spec) => spec.side === 'win').map((spec) => ({ ...spec, bin: binaryOf(spec) }))

const scriptsByDistro = new Map()
for (const spec of wsl) {
  if (spec.bin || !spec.script) continue
  const distro = spec.distro ?? 'kali-linux'
  if (!scriptsByDistro.has(distro)) scriptsByDistro.set(distro, [])
  scriptsByDistro.get(distro).push(spec.script)
}
const winScripts = win.filter((spec) => !spec.bin && spec.script).map((spec) => spec.script)

const byDistro = new Map()
for (const spec of wsl) {
  if (!spec.bin) continue
  const distro = spec.distro ?? 'kali-linux'
  if (!byDistro.has(distro)) byDistro.set(distro, new Set())
  byDistro.get(distro).add(spec.bin)
}

const rows = []
for (const [distro, bins] of byDistro) {
  const extra = scriptsByDistro.get(distro) ?? []
  const missing = checkDistro(distro, [...bins, ...extra])
  for (const bin of bins) rows.push({ distro, bin, missing: missing.has(bin) })
  for (const script of extra) rows.push({ distro, bin: script, script: true, missing: missing.has(script) })
}

const missingWsl = rows.filter((row) => row.missing)
const winMissing = win.filter((spec) => spec.bin && !existsSync(spec.bin))
const winScriptMissing = winScripts.filter((script) => !existsSync(script))
const noBinary = [...wsl, ...win].filter((spec) => !spec.bin && !spec.script).map((spec) => spec.name)

const report = {
  specs: fullSpecs.length,
  wslChecked: rows.length,
  wslMissing: missingWsl,
  winChecked: win.filter((spec) => spec.bin).length,
  winMissing: winMissing.map((spec) => ({ name: spec.name, bin: spec.bin })),
  scriptsChecked: rows.filter((row) => row.script).length + winScripts.length,
  winScriptMissing,
  noBinary,
}
console.log(JSON.stringify(report, null, 2))
process.exit(missingWsl.length > 0 || winMissing.length > 0 ? 1 : 0)
