/** Full inventory: curated core + generated inventory, deduped by name.
 *
 * Disclosure is flat: every spec below registers as its own tool in one list.
 * `shape` only controls how much semantic layer that tool carries; it never
 * decides whether the tool is disclosed.
 */

import { betaSpecs } from './spec.mjs'
import { wslSpecs } from '../cli-layer/manifest.mjs'
import { winSpecs } from '../cli-layer/manifest-win.mjs'
import { tierB as generatedTierB } from './manifest-full.mjs'
import { binwalkFacts, checksecFacts, exiftoolFacts, ffufFacts, foremostFacts, hashcatFacts, nmapFacts, readelfFacts, stringsFacts } from './result.mjs'

const genericBuild = (spec) => (args) => ({
  binary: spec.binary,
  argv: Array.isArray(args.argv) ? args.argv : [],
})

/** Tools that are called in most CTF flows get the `standard` shape: argv plus
 * an optional timeout, so long scans do not need a separate bash call. */
export const DEFAULT_HOT = [
  'angr', 'apktool', 'de4dot', 'dirsearch', 'fcrackzip', 'feroxbuster', 'ffuf',
  'gobuster', 'hakrawler', 'hashid', 'hydra', 'katana', 'ltrace', 'nasm',
  'name-that-hash', 'nikto', 'nmap', 'nuclei', 'one_gadget', 'patchelf',
  'pdfcrack', 'pwn', 'python3_13', 'rar2john', 'rizin', 'ropper', 'rustscan',
  'scalpel', 'searchsploit', 'sqlmap', 'strace', 'subfinder', 'tcpdump', 'httpx',
  'upx', 'vol', 'wafw00f', 'wpscan', 'whatweb', 'zbarimg', 'zip2john',
]

/** Curated specs were written against Ubuntu-26.04, but a few binaries only
 * exist in the kali toolchain. Route those explicitly instead of guessing. */
const DISTRO_OVERRIDE = { checksec: 'kali-linux' }

function tierASpecs() {
  return [
    ...betaSpecs.map((spec) => ({ ...spec, distro: 'Ubuntu-26.04' })),
    ...wslSpecs.map((spec) => ({ ...spec, launcher: spec.launcher ?? 'direct', distro: DISTRO_OVERRIDE[spec.name] ?? 'Ubuntu-26.04' })),
    ...winSpecs.map((spec) => ({ ...spec, launcher: spec.launcher ?? 'direct' })),
  ].filter((spec) => !['cuobjdump', 'nvdisasm', 'ptxas'].includes(spec.name))
}

function tierBSpecs() {
  return generatedTierB.map((spec) => ({
    ...spec,
    distro: 'kali-linux',
    params: {},
    timeoutMs: 60000,
    build: genericBuild(spec),
  }))
}

function mergeSpecs() {
  const tierA = tierASpecs()
  const tierB = tierBSpecs()
  const byName = new Map()
  for (const spec of [...tierA, ...tierB]) {
    if (!byName.has(spec.name)) byName.set(spec.name, spec)
  }
  const coreNames = new Set(tierA.map((spec) => spec.name))
  return { tierA, tierB, merged: [...byName.values()], coreNames }
}

/** GUI/TUI or long-running servers: they never exit on their own, so the
 * definition caps their timeout instead of letting a turn hang for 60s. */
const INTERACTIVE = new Set([
  'jd-gui', 'qsstv', 'cutter', 'sonic-visualiser', 'pulseview', 'gtkwave',
  'guymager', 'scrcpy', 'hexedit', 'frida-server',
])

/** Tools that read a real stdin; they get one optional `stdin` field. */
const STDIN_TOOLS = new Set(['python3_13', 'john', 'hashcat', 'openssl', 'yq'])

/** Timeout classes: a scan or a cracker is not a 60s call. */
const TIMEOUT_MS = {
  nmap: 300000, masscan: 300000, rustscan: 300000,
  ffuf: 300000, gobuster: 300000, feroxbuster: 300000, dirsearch: 300000,
  nuclei: 300000, sqlmap: 300000, nikto: 300000, wpscan: 300000,
  subfinder: 300000, amass: 600000, hydra: 600000,
  john: 1800000, hashcat: 1800000,
  httpx: 120000, whatweb: 120000,
}

/** Tools whose raw view needs more than the 8KB default. */
const MAX_RAW = {
  nmap: 32768,
  tshark: 65536,
  strings: 16384,
  ffuf: 16384,
  binwalk: 16384,
  hashcat: 16384,
  sqlmap: 16384,
  capinfos: 16384,
  nuclei: 16384,
  httpx: 16384,
}

/** Structured facts for the tools whose output a solver reads every time.
 * Kept here so the shared cli-layer manifest stays untouched. */
const FACTS = {
  checksec: {
    facts: checksecFacts,
    summary: (f) => (f ? `${f.relro ?? '?'} RELRO, canary ${f.canary ? 'yes' : 'no'}, NX ${f.nx ? 'yes' : 'no'}, PIE ${f.pie ? 'yes' : 'no'}` : null),
  },
  readelf: {
    facts: readelfFacts,
    summary: (f) => (f ? [f.class, f.machine, f.type].filter(Boolean).join(' ') : null),
  },
  nmap: {
    facts: nmapFacts,
    summary: (f) => (f ? `${f.open}/${f.ports.length} open ports` : null),
  },
  binwalk: {
    facts: binwalkFacts,
    summary: (f) => (f ? `${f.signatures.length} signatures` : null),
  },
  exiftool: {
    facts: exiftoolFacts,
    summary: (f) => (f ? `${Object.keys(f.fields).length} metadata fields` : null),
  },
  strings: {
    facts: stringsFacts,
    summary: (f) => (f ? `${f.count} strings` : null),
  },
  ffuf: {
    facts: ffufFacts,
    summary: (f) => (f ? `${f.count} hits` : null),
  },
  hashcat: {
    facts: hashcatFacts,
    summary: (f) => (f ? `${f.count} devices` : null),
  },
  foremost: {
    facts: foremostFacts,
    summary: (f) => (f ? `${f.processed} files processed` : null),
  },
}

const SHAPE_RANK = { rich: 0, standard: 1, lean: 2 }

/** Attention order is data, not a gate: core first, then hot, then long tail.
 * Every spec stays in the list; ordering only decides who is seen first. */
function byPriority(a, b) {
  const rank = (SHAPE_RANK[a.shape] ?? 3) - (SHAPE_RANK[b.shape] ?? 3)
  if (rank !== 0) return rank
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

/** @param {string[]} hot names that get the `standard` shape */
export function shapeSpecs(hot = DEFAULT_HOT) {
  const { merged, coreNames } = mergeSpecs()
  const hotSet = new Set(hot)
  return merged
    .map((spec) => ({
      ...spec,
      ...(FACTS[spec.name] ?? {}),
      shape: coreNames.has(spec.name) ? 'rich' : hotSet.has(spec.name) ? 'standard' : 'lean',
      timeoutMs: TIMEOUT_MS[spec.name] ?? spec.timeoutMs,
      interactive: INTERACTIVE.has(spec.name) ? true : undefined,
      stdin: STDIN_TOOLS.has(spec.name) ? true : undefined,
      maxRaw: MAX_RAW[spec.name],
    }))
    .sort(byPriority)
}

const base = mergeSpecs()

export const fullSpecs = shapeSpecs()
export const fullStats = {
  tierA: base.tierA.length,
  tierB: base.tierB.length,
  merged: fullSpecs.length,
  bySide: fullSpecs.reduce((acc, spec) => {
    acc[spec.side] = (acc[spec.side] ?? 0) + 1
    return acc
  }, {}),
  byLauncher: fullSpecs.reduce((acc, spec) => {
    const key = spec.launcher ?? 'direct'
    acc[key] = (acc[key] ?? 0) + 1
    return acc
  }, {}),
  byShape: fullSpecs.reduce((acc, spec) => {
    acc[spec.shape] = (acc[spec.shape] ?? 0) + 1
    return acc
  }, {}),
}
