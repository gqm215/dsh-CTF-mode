/** Windows-native tool declarations (direct exec, no .cmd/.bat shell). */

const DEFAULTS = {
  idat: 'D:\\Major_CompuTech_Suite\\IDA Pro 9.3\\idat.exe',
  java: 'D:\\Major_CompuTech_Suite\\Android_Studio\\jbr\\bin\\java.exe',
  jadxJar: 'D:\\Tools\\jadx-1.5.5\\lib\\jadx-1.5.5-all.jar',
  adb: 'D:\\Tools\\platform-tools-latest-windows\\platform-tools\\adb.exe',
  vmrun: 'D:\\Major_CompuTech_Suite\\VMware\\VMware Workstation\\vmrun.exe',
  es: 'D:\\Tools\\Everything\\es.exe',
  pwsh: 'C:\\Users\\Geqim\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe',
  efind: 'D:\\CTF\\Toolchain\\scripts\\efind.ps1',
  cdb: 'C:\\Program Files (x86)\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe',
}

const str = (description) => ({ type: 'string', description })
const int = (description) => ({ type: 'integer', description })
const bool = (description) => ({ type: 'boolean', description })
const arr = (description) => ({ type: 'array', items: { type: 'string' }, description })

function required(args, key, tool) {
  const value = args[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${tool}: "${key}" is required unless argv is given`)
  }
  return value
}

function winPath(config, key, fallback) {
  return typeof config?.win?.[key] === 'string' && config.win[key].length > 0
    ? config.win[key]
    : fallback
}

const buildIdat = (args, { config }) => {
  const exe = winPath(config, 'idat', DEFAULTS.idat)
  if (Array.isArray(args.argv)) return { binary: exe, argv: args.argv }
  const binary = required(args, 'binary', 'idat')
  const argv = []
  if (args.batch !== false) argv.push('-A')
  if (typeof args.script === 'string' && args.script.length > 0) argv.push(`-S${args.script}`)
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  argv.push(binary)
  return { binary: exe, argv }
}

const buildJadx = (args, { config }) => {
  const java = winPath(config, 'java', DEFAULTS.java)
  const jar = winPath(config, 'jadxJar', DEFAULTS.jadxJar)
  const tail = Array.isArray(args.argv)
    ? args.argv
    : [
        ...(typeof args.apk === 'string' && args.apk.length > 0 ? [args.apk] : []),
        ...(typeof args.outputDir === 'string' && args.outputDir.length > 0 ? ['-d', args.outputDir] : []),
        ...(args.extraArgs ?? []),
      ]
  if (tail.length === 0) throw new Error('jadx: "apk" is required unless argv is given')
  return { binary: java, argv: ['-cp', jar, 'jadx.cli.JadxCLI', ...tail] }
}

const buildAdb = (args, { config }) => {
  const exe = winPath(config, 'adb', DEFAULTS.adb)
  if (Array.isArray(args.argv)) return { binary: exe, argv: args.argv }
  const command = required(args, 'command', 'adb')
  return { binary: exe, argv: [command, ...(args.args ?? [])] }
}

const buildVmrun = (args, { config }) => {
  const exe = winPath(config, 'vmrun', DEFAULTS.vmrun)
  if (Array.isArray(args.argv)) return { binary: exe, argv: args.argv }
  const command = required(args, 'command', 'vmrun')
  const argv = [command]
  if (typeof args.vmx === 'string' && args.vmx.length > 0) argv.push(args.vmx)
  for (const arg of args.args ?? []) argv.push(String(arg))
  return { binary: exe, argv }
}

const buildEs = (args, { config }) => {
  const exe = winPath(config, 'es', DEFAULTS.es)
  if (Array.isArray(args.argv)) return { binary: exe, argv: args.argv }
  const query = required(args, 'query', 'es')
  return { binary: exe, argv: [query] }
}

const buildEfind = (args, { config }) => {
  const pwsh = winPath(config, 'pwsh', DEFAULTS.pwsh)
  const script = winPath(config, 'efind', DEFAULTS.efind)
  if (Array.isArray(args.argv)) return { binary: pwsh, argv: args.argv }
  const query = required(args, 'query', 'efind')
  const argv = ['-NoProfile', '-File', script, query]
  if (typeof args.path === 'string' && args.path.length > 0) argv.push('-Path', args.path)
  if (args.max !== undefined) argv.push('-Max', String(args.max))
  if (args.json === true) argv.push('-Json')
  if (args.includeMissing === true) argv.push('-IncludeMissing')
  if (Array.isArray(args.extraArgs)) argv.push(...args.extraArgs)
  return { binary: pwsh, argv }
}

const buildCdb = (args, { config }) => {
  const exe = winPath(config, 'cdb', DEFAULTS.cdb)
  if (Array.isArray(args.argv)) return { binary: exe, argv: args.argv }
  const command = required(args, 'command', 'cdb')
  return { binary: exe, argv: [command, ...(args.args ?? [])] }
}

export const winSpecs = [
  {
    name: 'idat',
    side: 'win',
    category: ['reverse'],
    description: [
      'Run IDA text mode (idat.exe) directly — no cmd.exe (Windows).',
      'Defaults: `-A` batch, optional `-S<script>`, input binary last.',
      '`argv` overrides the structured fields.',
    ].join('\n'),
    params: {
      binary: str('Input binary (native Windows path).'),
      script: str('IDA script passed as -S<script>.'),
      batch: bool('Enable -A batch mode; default true.'),
    },
    timeoutMs: 300000,
    build: buildIdat,
  },
  {
    name: 'jadx',
    side: 'win',
    category: ['reverse', 'android'],
    description: [
      'Run jadx through its JBR Java + fat jar (Windows, no .bat).',
      'Structured: apk, outputDir (-d); `argv` replaces the JadxCLI arguments after the fixed java prefix.',
    ].join('\n'),
    params: {
      apk: str('APK/JAR input file.'),
      outputDir: str('Output directory (-d).'),
    },
    timeoutMs: 300000,
    build: buildJadx,
  },
  {
    name: 'adb',
    side: 'win',
    category: ['android'],
    description: 'Run adb (Windows, direct exec). command plus args are passed verbatim.',
    params: {
      command: str('adb subcommand (e.g. devices, shell, pull).'),
      args: arr('Arguments after the subcommand.'),
    },
    timeoutMs: 60000,
    build: buildAdb,
  },
  {
    name: 'vmrun',
    side: 'win',
    category: ['reverse', 'sandbox'],
    description: 'Run vmrun (Windows, direct exec). command, optional vmx, then args.',
    params: {
      command: str('vmrun subcommand (e.g. list, start, snapshot).'),
      vmx: str('VMX path when the subcommand needs one.'),
      args: arr('Remaining arguments.'),
    },
    timeoutMs: 120000,
    build: buildVmrun,
  },
  {
    name: 'es',
    side: 'win',
    category: ['misc'],
    description: 'Query the Everything index with es.exe (Windows, direct exec).',
    params: {
      query: str('Everything search query.'),
    },
    timeoutMs: 60000,
    build: buildEs,
  },
  {
    name: 'efind',
    side: 'win',
    category: ['misc'],
    description: [
      'Everything search with stale-path filtering (Windows, PowerShell script).',
      'Runs `pwsh -NoProfile -File efind.ps1 <query>`; the script is constant, model text is argv.',
    ].join('\n'),
    params: {
      query: str('Search query.'),
      path: str('Restrict to a path (-Path).'),
      max: int('Max results (-Max).'),
      json: bool('JSON output (-Json).'),
      includeMissing: bool('Keep stale entries (-IncludeMissing).'),
    },
    timeoutMs: 60000,
    build: buildEfind,
  },
  {
    name: 'cdb',
    side: 'win',
    category: ['reverse'],
    description: 'Run cdb (Windows, direct exec). Availability: not installed; the call reports a spawn failure.',
    params: {
      command: str('Debugger command or -c expression.'),
      args: arr('Remaining arguments.'),
    },
    timeoutMs: 120000,
    build: buildCdb,
  },
]
