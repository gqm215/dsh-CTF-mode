/** Builders: pure `args -> {binary, argv}` functions, one per tool shape. */

import { pathValue } from './lib.mjs'

function required(args, key, tool) {
  const value = args[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${tool}: "${key}" is required unless argv is given`)
  }
  return value
}

function renderFlag(f, value) {
  const rendered = f.path ? pathValue(String(value)) : String(value)
  if (typeof f.template === 'string') return [f.template.replaceAll('{v}', rendered)]
  return [f.flag, rendered]
}

/** Declarative builder used by the simple tools. */
export function buildFrom(args, { binary, flags = [], positionals = [], defaults = [] }) {
  if (Array.isArray(args.argv)) return { binary, argv: args.argv }
  const argv = [...defaults]
  for (const f of flags) {
    const value = args[f.key]
    if (value === undefined || value === null || value === false) continue
    if (f.bool) {
      argv.push(...(f.args ?? [f.flag]))
      continue
    }
    if (f.repeat) {
      if (!Array.isArray(value)) throw new Error(`${f.key} must be an array`)
      for (const item of value) argv.push(...renderFlag(f, item))
      continue
    }
    argv.push(...renderFlag(f, value))
  }
  for (const p of positionals) {
    const value = args[p.key]
    if (value === undefined || value === null || value === '') {
      if (p.required !== false) throw new Error(`"${p.key}" is required unless argv is given`)
      continue
    }
    argv.push(p.raw ? String(value) : pathValue(String(value)))
  }
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary, argv }
}

export const simple = (opts) => (args) => buildFrom(args, opts)

export const gdb = (binary) => (args) => {
  if (Array.isArray(args.argv)) return { binary, argv: args.argv }
  const argv = ['-q', '-nx', '-batch']
  for (const command of args.commands ?? []) argv.push('-ex', String(command))
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  if (typeof args.program === 'string' && args.program.length > 0) {
    argv.push('--args', pathValue(args.program))
    for (const arg of args.programArgs ?? []) argv.push(pathValue(String(arg)))
  }
  return { binary, argv }
}

export const objdump = (args) => {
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
  argv.push(pathValue(file))
  return { binary: 'objdump', argv }
}

export const radare2 = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'radare2', argv: args.argv }
  const file = required(args, 'file', 'radare2')
  const argv = ['-q', '-2']
  if (args.analyze !== false) argv.push('-A')
  argv.push('-e', 'scr.color=0')
  for (const command of args.commands ?? []) argv.push('-c', String(command))
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(pathValue(file))
  return { binary: 'radare2', argv }
}

export const rabin2 = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'rabin2', argv: args.argv }
  const file = required(args, 'file', 'rabin2')
  const modes = { info: '-I', strings: '-z', sections: '-S', symbols: '-s', entries: '-e', headers: '-H' }
  const mode = typeof args.mode === 'string' ? args.mode : 'info'
  const flag = modes[mode]
  if (flag === undefined) throw new Error(`rabin2: unknown mode "${mode}"`)
  const argv = [flag]
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(pathValue(file))
  return { binary: 'rabin2', argv }
}

export const tshark = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'tshark', argv: args.argv }
  const pcap = required(args, 'pcap', 'tshark')
  const argv = ['-n', '-r', pathValue(pcap)]
  if (typeof args.captureFilter === 'string' && args.captureFilter.length > 0) argv.push('-f', args.captureFilter)
  if (typeof args.displayFilter === 'string' && args.displayFilter.length > 0) argv.push('-Y', args.displayFilter)
  if (args.limit !== undefined) argv.push('-c', String(args.limit))
  if (Array.isArray(args.fields) && args.fields.length > 0) {
    argv.push('-T', 'fields')
    for (const field of args.fields) argv.push('-e', String(field))
  }
  if (typeof args.stats === 'string' && args.stats.length > 0) argv.push('-q', '-z', args.stats)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'tshark', argv }
}

export const john = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'john', argv: args.argv }
  const hashFile = required(args, 'hashFile', 'john')
  const argv = []
  if (typeof args.format === 'string') argv.push(`--format=${args.format}`)
  if (typeof args.wordlist === 'string') argv.push(`--wordlist=${pathValue(args.wordlist)}`)
  if (args.rules === true) argv.push('--rules')
  if (args.show === true) argv.push('--show')
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(pathValue(hashFile))
  return { binary: 'john', argv }
}

export const hashcat = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'hashcat', argv: args.argv }
  const hashFile = required(args, 'hashFile', 'hashcat')
  const mode = args.hashMode === undefined ? '0' : String(args.hashMode)
  const argv = []
  if (args.show === true) {
    argv.push('--show', '-m', mode)
  } else {
    const wordlist = required(args, 'wordlist', 'hashcat')
    argv.push('-m', mode, '-a', String(args.attackMode ?? '0'))
    for (const rule of args.rules ?? []) argv.push('-r', pathValue(String(rule)))
    argv.push(pathValue(hashFile), pathValue(wordlist))
  }
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'hashcat', argv }
}

export const binwalk = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'binwalk', argv: args.argv }
  const file = required(args, 'file', 'binwalk')
  const argv = []
  if (args.extract === true) argv.push('-e')
  if (typeof args.grep === 'string' && args.grep.length > 0) argv.push('-y', args.grep)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(pathValue(file))
  return { binary: 'binwalk', argv }
}

export const exiftool = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'exiftool', argv: args.argv }
  const file = required(args, 'file', 'exiftool')
  const argv = []
  if (args.json === true) argv.push('-j')
  for (const tag of args.tags ?? []) argv.push(`-${tag}`)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(pathValue(file))
  return { binary: 'exiftool', argv }
}

export const foremost = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'foremost', argv: args.argv }
  const file = required(args, 'file', 'foremost')
  const argv = ['-i', pathValue(file)]
  if (typeof args.outputDir === 'string') argv.push('-o', pathValue(args.outputDir))
  if (typeof args.types === 'string') argv.push('-t', args.types)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'foremost', argv }
}

export const steghide = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'steghide', argv: args.argv }
  const file = required(args, 'file', 'steghide')
  const action = typeof args.action === 'string' ? args.action : 'info'
  if (action === 'info') {
    const argv = ['info', pathValue(file)]
    if (typeof args.passphrase === 'string') argv.push('-p', args.passphrase)
    if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
    return { binary: 'steghide', argv }
  }
  if (action === 'extract') {
    const argv = ['extract', '-sf', pathValue(file), '-p', typeof args.passphrase === 'string' ? args.passphrase : '']
    if (typeof args.output === 'string') argv.push('-xf', pathValue(args.output))
    if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
    return { binary: 'steghide', argv }
  }
  throw new Error(`steghide: unknown action "${action}"`)
}

export const stegseek = simple({
  binary: 'stegseek',
  flags: [{ key: 'output', flag: '-o', path: true }],
  positionals: [
    { key: 'file', path: true },
    { key: 'wordlist', path: true, required: false },
  ],
})

export const zsteg = simple({
  binary: 'zsteg',
  flags: [
    { key: 'all', flag: '-a', bool: true },
    { key: 'bits', flag: '-b' },
  ],
  positionals: [{ key: 'file', path: true }],
})

export const qemu = (args) => {
  const arch = typeof args.arch === 'string' ? args.arch : 'arm'
  const binary = `qemu-${arch}`
  if (Array.isArray(args.argv)) return { binary, argv: args.argv }
  const file = required(args, 'binary', 'qemu')
  return { binary, argv: [pathValue(file), ...(args.args ?? []).map(String)] }
}

export const sleuthkit = (args) => {
  const command = typeof args.command === 'string' ? args.command : 'fls'
  if (Array.isArray(args.argv)) return { binary: command, argv: args.argv }
  const image = required(args, 'image', 'sleuthkit')
  const argv = []
  if (args.offset !== undefined) argv.push('-o', String(args.offset))
  argv.push(pathValue(image))
  if (command === 'icat') argv.push(String(required(args, 'inode', 'sleuthkit')))
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: command, argv }
}

export const volatility = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'volatility3', argv: args.argv }
  const image = required(args, 'image', 'volatility3')
  const plugin = required(args, 'plugin', 'volatility3')
  const argv = ['-f', pathValue(image), plugin]
  for (const arg of args.args ?? []) argv.push(String(arg))
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'volatility3', argv }
}

export const pariGp = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'pari-gp', argv: args.argv }
  const script = required(args, 'script', 'pari-gp')
  const argv = ['-q', '-f', pathValue(script)]
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'pari-gp', argv }
}

export const ghidra = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'ghidra-headless', argv: args.argv }
  const projectDir = required(args, 'projectDir', 'ghidra-headless')
  const projectName = required(args, 'projectName', 'ghidra-headless')
  const file = required(args, 'importFile', 'ghidra-headless')
  const argv = [pathValue(projectDir), projectName, '-import', pathValue(file)]
  if (typeof args.postScript === 'string') argv.push('-postScript', args.postScript)
  if (typeof args.scriptPath === 'string') argv.push('-scriptPath', pathValue(args.scriptPath))
  if (args.deleteProject === true) argv.push('-deleteProject')
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'ghidra-headless', argv }
}

export const readelf = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'readelf', argv: args.argv }
  const file = required(args, 'file', 'readelf')
  const modes = { headers: '-h', sections: '-S', symbols: '-s', relocs: '-r', dynamic: '-d', program: '-l', all: '-a' }
  const mode = typeof args.mode === 'string' ? args.mode : 'headers'
  const flag = modes[mode]
  if (flag === undefined) throw new Error(`readelf: unknown mode "${mode}"`)
  const argv = [flag]
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(pathValue(file))
  return { binary: 'readelf', argv }
}

export const nm = simple({
  binary: 'nm',
  flags: [
    { key: 'dynamic', flag: '-D', bool: true },
    { key: 'definedOnly', flag: '--defined-only', bool: true },
  ],
  positionals: [{ key: 'file', path: true }],
})

export const openssl = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'openssl', argv: args.argv }
  const command = required(args, 'command', 'openssl')
  return { binary: 'openssl', argv: [command, ...(args.args ?? []).map(String)] }
}

export const sqlite = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'sqlite3', argv: args.argv }
  const database = required(args, 'database', 'sqlite3')
  const sql = required(args, 'sql', 'sqlite3')
  return { binary: 'sqlite3', argv: [pathValue(database), sql] }
}

export const sevenZip = (args) => {
  if (Array.isArray(args.argv)) return { binary: '7z', argv: args.argv }
  const archive = required(args, 'archive', '7z')
  const actions = { list: 'l', extract: 'x', extractFlat: 'e', add: 'a', test: 't' }
  const action = typeof args.action === 'string' ? args.action : 'list'
  const verb = actions[action]
  if (verb === undefined) throw new Error(`7z: unknown action "${action}"`)
  const argv = [verb, pathValue(archive)]
  for (const file of args.files ?? []) argv.push(pathValue(String(file)))
  if (typeof args.outputDir === 'string') argv.push(`-o${pathValue(args.outputDir)}`)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: '7z', argv }
}

export const gcc = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'gcc', argv: args.argv }
  const source = required(args, 'source', 'gcc')
  const argv = [pathValue(source)]
  if (typeof args.output === 'string') argv.push('-o', pathValue(args.output))
  for (const flag of args.flags ?? []) argv.push(String(flag))
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'gcc', argv }
}

export const ropgadget = simple({
  binary: 'ROPgadget',
  flags: [{ key: 'binary', flag: '--binary', path: true }],
  positionals: [],
})

export const checksec = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'checksec', argv: args.argv }
  const file = required(args, 'file', 'checksec')
  return { binary: 'checksec', argv: [`--file=${pathValue(file)}`] }
}

export const java = (args) => {
  if (Array.isArray(args.argv)) return { binary: 'java', argv: args.argv }
  const argv = []
  if (typeof args.classpath === 'string') argv.push('-cp', pathValue(args.classpath))
  if (typeof args.jar === 'string') argv.push('-jar', pathValue(args.jar))
  if (typeof args.mainClass === 'string') argv.push(args.mainClass)
  for (const arg of args.args ?? []) argv.push(String(arg))
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: 'java', argv }
}
