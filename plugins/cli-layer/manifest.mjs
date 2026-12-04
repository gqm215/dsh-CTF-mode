/** Tool declarations for the cli-layer baseline (slice 1: objdump, strings, tshark). */

import { toPosix } from './lib.mjs'

function requireField(args, key, tool) {
  const value = args[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${tool}: "${key}" is required unless argv is given`)
  }
  return value
}

function buildObjdump(args) {
  if (Array.isArray(args.argv)) return { binary: 'objdump', argv: args.argv }
  const file = requireField(args, 'file', 'objdump')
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
      argv.push('-s', '-j', requireField(args, 'section', 'objdump'))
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
  argv.push(toPosix(file))
  return { binary: 'objdump', argv }
}

function buildStrings(args) {
  if (Array.isArray(args.argv)) return { binary: 'strings', argv: args.argv }
  const file = requireField(args, 'file', 'strings')
  const argv = ['-a']
  if (args.minLength !== undefined) argv.push('-n', String(args.minLength))
  if (typeof args.encoding === 'string') argv.push('-e', args.encoding)
  if (typeof args.offset === 'string') argv.push('-t', args.offset)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(toPosix(file))
  return { binary: 'strings', argv }
}

function buildTshark(args) {
  if (Array.isArray(args.argv)) return { binary: 'tshark', argv: args.argv }
  const pcap = requireField(args, 'pcap', 'tshark')
  const argv = ['-n', '-r', toPosix(pcap)]
  if (typeof args.captureFilter === 'string' && args.captureFilter.length > 0) {
    argv.push('-f', args.captureFilter)
  }
  if (typeof args.displayFilter === 'string' && args.displayFilter.length > 0) {
    argv.push('-Y', args.displayFilter)
  }
  if (args.limit !== undefined) argv.push('-c', String(args.limit))
  if (Array.isArray(args.fields) && args.fields.length > 0) {
    argv.push('-T', 'fields')
    for (const field of args.fields) argv.push('-e', String(field))
  }
  if (typeof args.stats === 'string' && args.stats.length > 0) {
    argv.push('-q', '-z', args.stats)
  }
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'tshark', argv }
}

export const specs = [
  {
    name: 'objdump',
    side: 'wsl',
    category: ['reverse', 'binary'],
    description: [
      'Run GNU objdump on a file (WSL, argv-only).',
      'Default mode is `disassemble` -> `-d -M intel`; modes: headers `-h`, sections `-S`, section `-s -j <section>`, symbols `-t`, all `-x`.',
      '`argv` overrides the structured fields; `extraArgs` appends flags.',
    ].join('\n'),
    params: {
      file: { type: 'string', description: 'File to inspect (Windows or POSIX path).' },
      mode: {
        type: 'string',
        enum: ['disassemble', 'headers', 'sections', 'section', 'symbols', 'all'],
        description: 'Output mode; defaults to disassemble.',
      },
      section: { type: 'string', description: 'Section name when mode is "section".' },
    },
    timeoutMs: 60000,
    build: buildObjdump,
  },
  {
    name: 'strings',
    side: 'wsl',
    category: ['reverse', 'binary'],
    description: [
      'List printable strings in a file (WSL, argv-only).',
      'Defaults: `-a` (all sections), `-n 4`. `minLength` -> `-n`, `encoding` -> `-e`, `offset` -> `-t`.',
      '`argv` overrides the structured fields; `extraArgs` appends flags.',
    ].join('\n'),
    params: {
      file: { type: 'string', description: 'File to scan (Windows or POSIX path).' },
      minLength: { type: 'integer', minimum: 1, description: 'Minimum string length; default 4.' },
      encoding: {
        type: 'string',
        enum: ['s', 'S', 'b', 'l', 'B', 'L'],
        description: 'Character encoding passed to -e.',
      },
      offset: {
        type: 'string',
        enum: ['d', 'o', 'x'],
        description: 'Print offset in decimal/octal/hex (-t).',
      },
    },
    timeoutMs: 60000,
    build: buildStrings,
  },
  {
    name: 'tshark',
    side: 'wsl',
    category: ['forensic', 'misc'],
    description: [
      'Run tshark on a packet capture (WSL, argv-only).',
      'Defaults: `-n -r <pcap>`. `displayFilter` -> `-Y`, `captureFilter` -> `-f`, `fields` -> `-T fields -e`, `limit` -> `-c`, `stats` -> `-q -z`.',
      '`argv` overrides the structured fields; `extraArgs` appends flags.',
    ].join('\n'),
    params: {
      pcap: { type: 'string', description: 'Capture file (Windows or POSIX path).' },
      displayFilter: { type: 'string', description: 'Display filter (-Y).' },
      captureFilter: { type: 'string', description: 'Capture filter (-f).' },
      fields: {
        type: 'array',
        items: { type: 'string' },
        description: 'Field names for -T fields -e (repeatable).',
      },
      limit: { type: 'integer', minimum: 1, description: 'Packet count limit (-c).' },
      stats: { type: 'string', description: 'Statistics name for -q -z (e.g. io,phs).' },
    },
    timeoutMs: 300000,
    build: buildTshark,
  },
]
