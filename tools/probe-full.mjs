/**
 * Probe every full-inventory tool once through the cli-beta executor.
 * Classifies launch / missing / timeout / build-error and writes a report.
 *
 * Run: node tools/probe-full.mjs
 */

import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { fullSpecs, fullStats } from '../plugins/cli-beta/full.mjs'
import { createExecutor } from '../plugins/cli-beta/exec.mjs'
import { makeDefinition } from '../plugins/cli-beta/definition.mjs'
import { nodeSpawn } from '../tests/cli-layer/node-spawn.mjs'

const probes = {
  gdb: ['--version'],
  'gdb-multiarch': ['--version'],
  objdump: ['--version'],
  readelf: ['--version'],
  strings: ['--version'],
  nm: ['--version'],
  tshark: ['-v'],
  nmap: ['--version'],
  ffuf: ['-h'],
  gobuster: ['--help'],
  cdb: ['-?'],
  'testssl.sh': ['--help'],
  sqlite3: ['-version'],
  openssl: ['version'],
  '7z': [],
  efind: ['--help'],
}

const executor = createExecutor({ spawn: nodeSpawn, config: { distro: 'kali-linux' } })
const results = []
const queue = [...fullSpecs]

async function probe(spec) {
  const argv = probes[spec.name] ?? ['--help']
  const definition = makeDefinition(spec, executor, { distro: 'kali-linux' })
  const result = await definition.execute(
    { argv, timeoutMs: 8000 },
    { signal: new AbortController().signal, agent: { session: { header: { cwd: process.cwd() } } } },
  )
  const text = result.raw ?? ''
  let status = 'launched'
  if (/(?:spawn failed|ENOENT|env: .*No such file|command not found)/i.test(text)) status = 'missing'
  else if (result.summary === 'timed out') status = 'no-exit'
  const detail = (result.summary || text.split('\n')[0] || '').slice(0, 140)
  return { name: spec.name, side: spec.side, status, exit: result.exitCode, detail }
}

async function worker() {
  while (queue.length > 0) {
    const spec = queue.shift()
    results.push(await probe(spec))
    if (results.length % 50 === 0) console.log(`[probe] progress ${results.length}/${fullSpecs.length}`)
  }
}

await Promise.all(Array.from({ length: 4 }, worker))
results.sort((a, b) => a.name.localeCompare(b.name))

const counts = results.reduce((acc, item) => {
  acc[item.status] = (acc[item.status] ?? 0) + 1
  return acc
}, {})
const failures = results.filter((item) => item.status !== 'launched')
const lines = [
  '# CLI-FULL-COVERAGE — full inventory probe',
  '',
  `Generated: ${new Date().toISOString()}`,
  '',
  `| 项 | 值 |`,
  `|---|---:|`,
  `| merged specs | ${fullStats.merged} |`,
  `| Tier A | ${fullStats.tierA} |`,
  `| Tier B | ${fullStats.tierB} |`,
  `| WSL / Windows | ${fullStats.bySide.wsl} / ${fullStats.bySide.win} |`,
  `| launched | ${counts.launched ?? 0} |`,
  `| missing | ${counts.missing ?? 0} |`,
  `| no-exit (launched, >3s) | ${counts['no-exit'] ?? 0} |`,
  `| build-error | ${counts['build-error'] ?? 0} |`,
  '',
  '`launched` = the executor started the process (any exit code); it does not judge help/version semantics.',
  '',
  '## Failures',
  '',
  '| name | side | status | detail |',
  '|---|---|---|---|',
]
for (const item of failures) {
  lines.push(`| ${item.name} | ${item.side} | ${item.status} | ${String(item.detail).replace(/\|/g, '\\|')} |`)
}
if (failures.length === 0) lines.push('| — | — | — | none |')
lines.push('')
const out = fileURLToPath(new URL('../docs/v2/CLI-FULL-COVERAGE.md', import.meta.url))
writeFileSync(out, lines.join('\n'))
console.log(`[probe] total=${results.length} launched=${counts.launched ?? 0} no-exit=${counts['no-exit'] ?? 0} missing=${counts.missing ?? 0} build-error=${counts['build-error'] ?? 0}`)
for (const item of failures.slice(0, 40)) console.log(`[probe] ${item.status} ${item.name} (${item.side}) ${item.detail}`)
console.log(`[probe] report=${out}`)
process.exit((counts.missing ?? 0) === 0 && (counts['build-error'] ?? 0) === 0 ? 0 : 1)
