/**
 * CTF-only shell routing policy.
 *
 * Pure decision logic (no host services, no side effects) shared by the CTF
 * preset guard, its unit tests and the historical replay. The guard is a
 * UX/safety rail, not a security boundary: conservative parsing avoids
 * rejecting legitimate Linux-only work on Windows-resident challenge files.
 */

const RE_WIN_PATH = /\/mnt\/[a-zA-Z](?=[\/\s"'`;)|&]|$)|(?<![A-Za-z0-9_])[A-Za-z]:[\\/]/
const RE_LINUX_STRONG_PATH = /(?:^|[\s"'`=])\/(?:proc|sys|dev|etc|usr|opt|root|home|boot|srv|run|tmp|var)\//

const STRONG_TOOLS = new Set((
  'sudo apt apt-get aptitude dpkg rpm yum dnf pacman systemctl service journalctl chown chgrp chmod setfacl getfacl ' +
  'umount mount losetup ewfmount ewfexport mmls fls icat istat fsstat gdb objdump readelf gcc g++ clang cmake make ' +
  'strace ltrace r2 radare2 rabin2 ROPgadget checksec binwalk foremost steghide zsteg outguess volatility volatility3 ' +
  'tshark tcpdump nmap masscan sqlmap ffuf gobuster dirsearch nuclei whatweb wpscan msfconsole searchsploit proxychains ' +
  'docker podman qemu-system-x86_64 qemu-x86_64 qemu-aarch64 qemu-user ld ldd rustc cargo go'
).split(/\s+/))
const TOOLING_TOOLS = new Set((
  'python python3 pip pip3 node npm yarn pnpm bun deno perl ruby php git curl wget jq tar gzip gunzip bzip2 xz unzip zip ' +
  'base64 xxd hexdump od sha256sum md5sum sha1sum strings file find grep rg sed awk xargs cut sort uniq head tail wc tr ' +
  'diff nm readlink realpath du df ps kill pkill pgrep top free uname stat ln source export openssl ssh scp sftp rsync ' +
  'nc ncat socat ip ifconfig ss netstat ping dig nslookup host whoami id env date sleep bash sh'
).split(/\s+/))
const GENERIC_TOOLS = new Set((
  'cat ls echo printf pwd cd mkdir rmdir rm cp mv touch stat readlink realpath basename dirname head tail wc cut tr sort ' +
  'uniq sed grep find diff tee xargs which type command test true false exit set unset export read shift sleep date ' +
  'sha256sum md5sum sha1sum base64 xxd hexdump od awk nl rev fold paste join comm cmp seq yes printenv env jq ' +
  'hash umask ulimit [ [['
).split(/\s+/))
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'timeout', 'nice', 'ionice', 'exec', 'command', 'stdbuf', 'taskset', 'setsid', 'time'])
const WRAPPER_VALUE_FLAGS = {
  sudo: new Set(['-u', '-g', '-C', '-p', '-h', '-r', '-t', '-U', '-R']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set(['-c', '-n', '-p', '-P', '-u']),
  taskset: new Set(['-c', '-p']),
  stdbuf: new Set(['-i', '-o', '-e']),
  time: new Set(['-f', '-o', '--format', '--output']),
  env: new Set(['-u', '--unset', '-C', '--chdir']),
}
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
const REDIR_OPS = new Set(['<', '>', '>>', '<<', '<<-', '<<<', '>&', '<&', '&>', '&>>', '>|', '<>'])
const SEP_OPS = new Set(['|', '|&', '&&', '||', ';', ';;', '&', '\n', '(', ')', '{', '}'])
const WSL_MANAGEMENT = /^(?:-l|--list|--status|--version|--help|-h|--shutdown|--terminate|--mount|--unmount|--manage|--set-default|--set-default-version|--set-version|--export|--import|--update|--install)(?:\s|$)/i
const WSL_EXEC_ARG = /(?:^|[\s'",])(?:-e|--exec|--)(?=\s|['",]|$)/i

function stripHeredocBodies(command) {
  if (!command.includes('<<')) return command
  const lines = command.replaceAll('\r\n', '\n').split('\n')
  const out = []
  let delim = null
  let tabs = false
  for (const line of lines) {
    if (delim !== null) {
      if ((tabs ? line.replace(/^\t+/, '') : line).trim() === delim) delim = null
      continue
    }
    out.push(line)
    const m = /(?:^|[^<])<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][A-Za-z0-9_-]*))/.exec(line)
    if (m) { tabs = m[1] === '-'; delim = m[2] ?? m[3] ?? m[4] }
  }
  return out.join('\n')
}

/** Quote-aware shell lexer; enough structure to find command positions, not a full bash parser. */
export function lexShell(command) {
  const tokens = []
  let word = ''
  let inWord = false
  let quote = null
  const push = () => { if (inWord) { tokens.push({ type: 'word', value: word }); word = ''; inWord = false } }
  const pushOp = (op) => { push(); tokens.push({ type: 'op', value: op }) }
  const n = command.length
  for (let i = 0; i < n;) {
    const c = command[i]
    if (quote === "'") {
      if (c === "'") quote = null
      else word += c
      inWord = true
      i++
      continue
    }
    if (quote === '"') {
      if (c === '\\' && i + 1 < n && '"\\$`\n'.includes(command[i + 1])) { word += command[i + 1]; i += 2; continue }
      if (c === '"') { quote = null; i++; continue }
      word += c
      inWord = true
      i++
      continue
    }
    if (c === '\\') { if (i + 1 < n) word += command[i + 1]; inWord = true; i += 2; continue }
    if (c === "'" || c === '"') { quote = c; inWord = true; i++; continue }
    if (c === '#' && !inWord) { while (i < n && command[i] !== '\n') i++; continue }
    if (c === ' ' || c === '\t' || c === '\r') { push(); i++; continue }
    // Numeric FD prefix for redirection (2>, 2>&1).
    if (!inWord && c >= '0' && c <= '9') {
      let j = i
      while (j < n && command[j] >= '0' && command[j] <= '9') j++
      if (j < n && (command[j] === '<' || command[j] === '>')) { i = j; continue }
    }
    if ('<>|&;()\n!'.includes(c)) {
      const three = command.slice(i, i + 3), two = command.slice(i, i + 2)
      let op
      if (three === '<<<' || three === '<<-' || three === '&>>') op = three
      else if (['&&', '||', '|&', ';;', '>>', '<<', '>&', '<&', '&>', '>|', '<>'].includes(two)) op = two
      else op = c
      pushOp(op)
      i += op.length
      continue
    }
    word += c
    inWord = true
    i++
  }
  push()
  return tokens
}

function splitSegments(tokens) {
  const segments = []
  let cur = []
  let skipNextWord = false
  const close = () => { if (cur.length) segments.push(cur); cur = []; skipNextWord = false }
  for (const t of tokens) {
    if (t.type === 'op') {
      if (REDIR_OPS.has(t.value)) { skipNextWord = true; continue }
      if (SEP_OPS.has(t.value)) close()
      continue
    }
    if (skipNextWord) { skipNextWord = false; continue }
    cur.push(t.value)
  }
  close()
  return segments
}

function baseName(w) {
  const s = String(w)
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return (cut >= 0 ? s.slice(cut + 1) : s).toLowerCase()
}

function resolveProgram(words) {
  let i = 0
  while (i < words.length) {
    const w = words[i]
    if (ASSIGN_RE.test(w)) { i++; continue }
    const base = baseName(w)
    if (!base) { i++; continue }
    if (!WRAPPERS.has(base)) return { program: base, word: w }
    if (base === 'command' && (words[i + 1] === '-v' || words[i + 1] === '-V')) return { program: null, word: w, query: true }
    if (base === 'env') {
      i++
      while (i < words.length) {
        const a = words[i]
        if (a === '--') { i++; break }
        if (a.startsWith('-')) { i += WRAPPER_VALUE_FLAGS.env.has(a) ? 2 : 1; continue }
        if (ASSIGN_RE.test(a)) { i++; continue }
        break
      }
      continue
    }
    i++
    const takes = WRAPPER_VALUE_FLAGS[base]
    while (i < words.length && words[i].startsWith('-')) {
      const a = words[i]
      if (a === '--') { i++; break }
      i += takes && takes.has(a) ? 2 : 1
    }
    if (base === 'timeout' && i < words.length) i++
  }
  return { program: null, word: null }
}

function normalizeVar(word) {
  const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(String(word))
  return m ? m[1] : null
}

function looksWindowsExecutable(value) {
  const v = String(value).trim()
  return /\.(?:exe|cmd|bat)$/i.test(v) || /(?:^|[\s"'/\\])powershell$/i.test(v)
}

function isWinWorkdir(w) {
  if (!w) return false
  if (/^[A-Za-z]:[\\/]/.test(w) || /^\/mnt\/[a-zA-Z](?:\/|$)/.test(w)) return true
  if (/^\\\\wsl(?:\$|\.localhost)\\/i.test(w)) return false
  if (w.startsWith('/') || w === '~' || w.startsWith('~/')) return false
  return true
}

const deny = (code, message, category) => ({ action: 'deny', code, message, category })

/**
 * Decide one bash invocation. A denial means the command must not run at all.
 * Rules are intentionally narrow and conservative; unrecognised/complex commands stay allowed.
 */
export function inspectBash(command, options = {}) {
  const raw = typeof command === 'string' ? command : ''
  if (raw.trim().length === 0) return { action: 'allow', category: 'empty' }

  const active = stripHeredocBodies(raw)
  const segments = splitSegments(lexShell(active))
  const exeVars = new Set()
  const programs = []
  let bridge = []

  for (const words of segments) {
    // Remember variables assigned a Windows executable in this command; bash state is fresh per call.
    for (const w of words) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w)
      if (m && looksWindowsExecutable(m[2]) && /^(?:["']?)(?:\/mnt\/|[A-Za-z]:[\\/]|\.{0,2}[\\/]|~[\\/])/i.test(m[2].replace(/^["']/, ''))) exeVars.add(m[1])
    }
    const r = resolveProgram(words)
    if (!r.program) continue
    programs.push(r.program)
    const v = normalizeVar(r.word)
    const exe = r.program === 'wsl.exe' || r.program === 'wsl'
    const windowsExe = exe || r.program.endsWith('.exe') || r.program.endsWith('.cmd') || r.program.endsWith('.bat') ||
      ['powershell', 'pwsh'].includes(r.program) || (v !== null && exeVars.has(v))
    if (windowsExe) bridge.push(v !== null ? `$${v}` : baseName(r.word || r.program))
  }

  if (bridge.some(x => x === 'wsl.exe' || x === 'wsl')) {
    return deny('WSL_LAUNCHER_IN_BASH',
      '[routing denied: WSL_LAUNCHER_IN_BASH] This bash tool already runs inside WSL; launching wsl.exe from bash adds a redundant host round-trip. Use the bash tool\'s `distro` field for another distribution, or use pwsh for WSL management. The command was not run.',
      'W_wsl_in_bash')
  }
  if (bridge.length) {
    return deny('WINDOWS_EXE_IN_BASH',
      `[routing denied: WINDOWS_EXE_IN_BASH] bash must not launch Windows executables (seen: ${[...new Set(bridge)].join(', ')}). Use the Windows-native pwsh tool for Windows programs/configuration. The command was not run.`,
      'A_windows_bridge')
  }

  const winPath = RE_WIN_PATH.test(raw)
  // /dev/null and the standard-stream aliases do not mean the operation needs Linux tools.
  const strongText = raw.replace(/\/dev\/(?:null|zero|stdin|stdout|stderr|fd\/\d+)\b/g, '')
  const strong = programs.some(p => STRONG_TOOLS.has(p)) || RE_LINUX_STRONG_PATH.test(strongText)
  const tooling = programs.some(p => TOOLING_TOOLS.has(p) && !GENERIC_TOOLS.has(p))
  const genericOnly = programs.length > 0 && programs.every(p => GENERIC_TOOLS.has(p))
  const workdirRaw = options.workdir ?? options.sessionCwd ?? ''
  const winWorkdir = isWinWorkdir(String(workdirRaw))

  if (genericOnly && !strong && (winPath || winWorkdir)) {
    const targets = winPath ? 'a Windows filesystem path' : 'the Windows-side working directory'
    return deny('GENERIC_WINDOWS_FS_IN_BASH',
      `[routing denied: GENERIC_WINDOWS_FS_IN_BASH] This bash call only performs generic file/text work (${[...new Set(programs)].join(', ')}) on ${targets}. Use the native read/grep/edit/write tools, or pwsh, for Windows files; keep bash for commands that actually need Linux-only tools, libraries, or filesystem semantics. The command was not run.`,
      'generic_windows_fs')
  }

  let category = 'linux_work'
  if (strong) category = 'linux_specific'
  else if (tooling) category = 'general_tooling_windows_fs'
  else if (!winWorkdir && !winPath) category = 'wsl_workdir'
  return { action: 'allow', category, programs: [...new Set(programs)], evidence: { winPath, winWorkdir, strong, tooling, genericOnly } }
}

/**
 * Guard pwsh only against using WSL as an execution wrapper for Linux work.
 * WSL lifecycle/query commands remain available in pwsh.
 */
export function inspectPwsh(command) {
  const raw = typeof command === 'string' ? command : ''
  if (!/\bwsl(?:\.exe)?\b/i.test(raw)) return { action: 'allow' }
  const re = /(?:^|[;\n|&({])\s*(?:&\s*)?(?:Start-Process\s+(?:-FilePath\s+)?)?['"]?(?:[A-Za-z]:[\\/][^'"\r\n;|&(){}]*[\\/])?wsl(?:\.exe)?['"]?((?:[^\r\n;|&)}]|\n)*)/gim
  for (const m of raw.matchAll(re)) {
    const args = (m[1] || '').trim()
    if (WSL_EXEC_ARG.test(args) || !WSL_MANAGEMENT.test(args)) {
      return deny('WSL_BRIDGE_IN_PWSH',
        '[routing denied: WSL_BRIDGE_IN_PWSH] Do not wrap Linux work with `wsl.exe` from pwsh in CTF mode. The CTF preset has a native, distro-aware bash tool; call it directly with `distro` when needed. WSL management commands such as `wsl --list`, `--status`, or `--shutdown` remain allowed in pwsh. The command was not run.',
        'pwsh_to_wsl')
    }
  }
  return { action: 'allow' }
}

/** Dispatch one ToolGuard execution. Non-shell tools and malformed arguments pass through. */
export function inspectToolCall(exec) {
  const name = exec?.name
  const args = exec?.arguments
  if (!args || typeof args !== 'object') return undefined
  const command = typeof args.command === 'string' ? args.command : ''
  if (name === 'bash') {
    const workdir = typeof args.workdir === 'string' && args.workdir.length > 0 ? args.workdir : undefined
    const sessionCwd = exec?.agent?.session?.header?.cwd
    const r = inspectBash(command, { workdir, sessionCwd })
    return r.action === 'deny' ? { reason: r.message, info: { name: 'ctf-shell-routing', code: r.code } } : undefined
  }
  if (name === 'pwsh') {
    const r = inspectPwsh(command)
    return r.action === 'deny' ? { reason: r.message, info: { name: 'ctf-shell-routing', code: r.code } } : undefined
  }
  return undefined
}
