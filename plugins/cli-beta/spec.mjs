/** Beta tool specs: three launcher extremes, one result contract. */

import { objdumpFacts, tsharkFacts, efindFacts } from './result.mjs'

function required(args, key, tool) {
  const value = args[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${tool}: "${key}" is required unless argv is given`)
  }
  return value
}

function objdumpBuild(args) {
  if (Array.isArray(args.argv)) return { binary: 'objdump', argv: args.argv }
  const file = required(args, 'file', 'objdump')
  const mode = typeof args.mode === 'string' ? args.mode : 'disassemble'
  const argv = []
  switch (mode) {
    case 'disassemble':
      argv.push('-d', '-M', 'intel')
      break
    case 'headers':
      argv.push('-h')
      break
    case 'sections':
      argv.push('-S')
      break
    case 'section':
      argv.push('-s', '-j', required(args, 'section', 'objdump'))
      break
    case 'symbols':
      argv.push('-t')
      break
    case 'all':
      argv.push('-x')
      break
    default:
      throw new Error(`objdump: unknown mode "${mode}"`)
  }
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(file)
  return { binary: 'objdump', argv }
}

function tsharkBuild(args) {
  if (Array.isArray(args.argv)) return { binary: 'tshark', argv: args.argv }
  const pcap = required(args, 'pcap', 'tshark')
  const argv = ['-n', '-r', pcap]
  if (typeof args.displayFilter === 'string' && args.displayFilter.length > 0) argv.push('-Y', args.displayFilter)
  if (typeof args.captureFilter === 'string' && args.captureFilter.length > 0) argv.push('-f', args.captureFilter)
  if (args.limit !== undefined) argv.push('-c', String(args.limit))
  if (Array.isArray(args.fields) && args.fields.length > 0) {
    argv.push('-T', 'fields')
    for (const field of args.fields) argv.push('-e', field)
  }
  if (typeof args.stats === 'string' && args.stats.length > 0) argv.push('-q', '-z', args.stats)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'tshark', argv }
}

function efindBuild(args) {
  if (Array.isArray(args.argv)) return { argv: args.argv }
  const query = required(args, 'query', 'efind')
  const argv = [query]
  if (typeof args.path === 'string' && args.path.length > 0) argv.push('-Path', args.path)
  if (args.max !== undefined) argv.push('-Max', String(args.max))
  if (args.json === true) argv.push('-Json')
  return { argv }
}

export const common = {
  workdir: { type: 'string', description: 'Working directory (Windows or POSIX path).' },
  timeoutMs: { type: 'integer', description: 'Per-call timeout in milliseconds.' },
  extraArgs: { type: 'array', items: { type: 'string' }, description: 'Extra argv elements appended last.' },
  argv: { type: 'array', items: { type: 'string' }, description: 'Full argv override; structured fields are ignored.' },
}

export const betaSpecs = [
  {
    name: 'objdump',
    side: 'wsl',
    launcher: 'direct',
    binary: 'objdump',
    category: ['reverse', 'binary'],
    description: [
      'Run GNU objdump (WSL, argv-only).',
      'Default `-d -M intel`; headers `-h`, sections `-S`, section `-s -j`, symbols `-t`, all `-x`.',
      'Returns summary + facts (format/sections) + bounded raw + full artifact.',
    ].join('\n'),
    params: {
      file: { type: 'string', description: 'File to inspect.' },
      mode: { type: 'string', enum: ['disassemble', 'headers', 'sections', 'section', 'symbols', 'all'], description: 'Output mode.' },
      section: { type: 'string', description: 'Section name when mode=section.' },
    },
    timeoutMs: 60000,
    build: objdumpBuild,
    facts: (stdout) => objdumpFacts(stdout),
    summary: (facts) => (facts ? `${facts.format ?? 'unknown format'}: ${facts.sections.length} sections` : null),
  },
  {
    name: 'tshark',
    side: 'wsl',
    launcher: 'direct',
    binary: 'tshark',
    category: ['forensic'],
    description: [
      'Run tshark (WSL, argv-only).',
      'Defaults `-n -r <pcap>`; displayFilter→-Y, captureFilter→-f, fields→-T fields -e, stats→-q -z.',
      'When fields are given, facts contain one row per packet.',
    ].join('\n'),
    params: {
      pcap: { type: 'string', description: 'Capture file.' },
      displayFilter: { type: 'string', description: 'Display filter (-Y).' },
      captureFilter: { type: 'string', description: 'Capture filter (-f).' },
      fields: { type: 'array', items: { type: 'string' }, description: 'Fields for -T fields -e.' },
      limit: { type: 'integer', description: 'Packet limit (-c).' },
      stats: { type: 'string', description: 'Statistics for -q -z.' },
    },
    timeoutMs: 300000,
    build: tsharkBuild,
    facts: (stdout, args) => tsharkFacts(stdout, args.fields),
    summary: (facts) => (facts ? `${facts.count} field rows` : null),
  },
  {
    name: 'efind',
    side: 'win',
    launcher: 'fixed-pwsh',
    script: 'D:\\CTF\\Toolchain\\scripts\\efind.ps1',
    category: ['misc'],
    description: [
      'Everything search with stale-path filtering (Windows, fixed PowerShell launcher).',
      'Runs `pwsh -NoProfile -File efind.ps1 <query>`; model text is argv, never a PowerShell command string.',
      'facts requires json=true.',
    ].join('\n'),
    params: {
      query: { type: 'string', description: 'Search query.' },
      path: { type: 'string', description: 'Restrict to a path (-Path).' },
      max: { type: 'integer', description: 'Max results (-Max).' },
      json: { type: 'boolean', description: 'JSON output (-Json).' },
    },
    timeoutMs: 60000,
    build: efindBuild,
    facts: (stdout, args) => (args.json ? efindFacts(stdout) : null),
    summary: (facts) => (facts ? `${facts.count} live results (${facts.ghosts} ghosts)` : null),
  },
]
