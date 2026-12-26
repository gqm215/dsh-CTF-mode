import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectBash, inspectPwsh, inspectToolCall, lexShell } from '../../plugins/routing-policy.mjs'
import { apply as applyGuardPlugin } from '../../plugins/ctf-shell-routing.mjs'

const denyCode = (r) => (r.action === 'deny' ? r.code : `expected deny, got ${JSON.stringify(r)}`)
const ctx = { workdir: 'E:\\CTF' }

test('bash denies direct Windows executables at command position', () => {
  for (const cmd of [
    'powershell.exe -NoProfile -Command "Get-Process"',
    'cmd.exe /c ver | tail -2',
    'timeout 100 powershell.exe -NoProfile -Command "$PSVersionTable"',
    'cd /mnt/e/CTF && ./omp.exe config get disassembler.backend',
    '/mnt/e/Python/python.exe -V',
    '"/mnt/c/Program Files/WindowsApps/Microsoft.PowerShell_7.7.0.0_x64__8wekyb3d8bbwe/pwsh.exe" -NoProfile -C "Get-Date"',
    'echo ok; pwsh -NoProfile -File E:\\x.ps1',
    'echo x | r.cmd /c dir',
  ]) assert.equal(denyCode(inspectBash(cmd, ctx)), 'WINDOWS_EXE_IN_BASH', cmd)
})

test('bash denies simple assignment-variable indirection to a Windows executable', () => {
  const cmd = 'PY="/mnt/c/Users/Geqim/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe"; "$PY" \'E:\\CTF\\build.py\' out.docx'
  assert.equal(denyCode(inspectBash(cmd, ctx)), 'WINDOWS_EXE_IN_BASH')
  assert.equal(denyCode(inspectBash("P='C:\\Windows\\System32\\cmd.exe' && \"$P\" /c ver", ctx)), 'WINDOWS_EXE_IN_BASH')
})

test('bash denies wsl.exe launched from inside WSL bash', () => {
  assert.equal(denyCode(inspectBash("wsl.exe -d kali-linux -- bash -lc 'echo hi'", ctx)), 'WSL_LAUNCHER_IN_BASH')
  assert.equal(denyCode(inspectBash("echo x; /mnt/c/Windows/System32/wsl.exe --exec ls", ctx)), 'WSL_LAUNCHER_IN_BASH')
})

test('bash denies generic file/text commands on Windows paths or Windows cwd', () => {
  for (const cmd of [
    'ls -la /mnt/c/Users/Geqim',
    'cat /mnt/c/Users/Geqim/.codex/config.toml',
    'sed -n "1,20p" /mnt/e/CTF/README.md',
    'cd "/mnt/e/CTF/dir with space" && grep -n flag notes.md | head -5; echo done',
    'cat /mnt/e/x.txt; wc -l /mnt/e/x.txt',
    'cat E:/CTF/no_such',
    'cat /mnt/e/x.txt < /dev/null',
  ]) assert.equal(denyCode(inspectBash(cmd, ctx)), 'GENERIC_WINDOWS_FS_IN_BASH', cmd)
  assert.equal(denyCode(inspectBash('pwd; ls', { workdir: 'E:\\CTF' })), 'GENERIC_WINDOWS_FS_IN_BASH')
  assert.equal(denyCode(inspectBash('echo hi', { sessionCwd: 'E:\\CTF' })), 'GENERIC_WINDOWS_FS_IN_BASH')
})

test('bash keeps real Linux-specific work available even on Windows-resident files', () => {
  for (const [cmd, opts] of [
    ['gcc -O2 /mnt/e/CTF/a.c -o /mnt/e/CTF/a', ctx],
    ['objdump -d /mnt/e/CTF/chal.elf | head -40', ctx],
    ['python3 - <<\'PY\'\nprint("powershell.exe is only text here")\nPY', ctx],
    ['grep -n ELF /proc/version', ctx],
    ['cat /etc/os-release', ctx],
    ['cat /tmp/note.txt', ctx],
    ['chmod +x /mnt/e/CTF/run.sh', ctx],
    ['curl -s http://127.0.0.1:8080/', ctx],
    ['python3 /mnt/c/Users/Geqim/.codex/script.py', ctx],
    ['sed -n "1,10p" /mnt/e/CTF/log.txt; gcc --version', ctx],
  ]) assert.equal(inspectBash(cmd, opts).action, 'allow', cmd)
})

test('bash allows genuine WSL-side work and non-Windows work', () => {
  for (const [cmd, opts] of [
    ['pwd; uname -a', { workdir: '/root' }],
    ['ls -la', { workdir: '/home/godfather' }],
    ['cat file.txt; grep x file.txt', { workdir: '~' }],
    ['git status', { sessionCwd: '\\\\wsl.localhost\\Ubuntu-24.04\\home\\godfather\\proj' }],
    ['echo ok', { workdir: '/tmp' }],
  ]) assert.equal(inspectBash(cmd, opts).action, 'allow', cmd)
})

test('heredoc data and quoted text cannot cause a false Windows-executable denial', () => {
  assert.equal(inspectBash('python3 - <<\'PY\'\nimport os\nprint("powershell.exe -Command x")\nPY', ctx).action, 'allow')
  assert.equal(inspectBash('python3 -c \'print("cmd.exe /c dir")\'', ctx).action, 'allow')
  assert.equal(inspectBash('git commit -m "document powershell.exe misuse"', ctx).action, 'allow')
  assert.equal(inspectBash('command -v pwsh || echo no-pwsh-in-wsl', { workdir: '/root' }).action, 'allow')
})

test('lexer keeps quoted executable paths and variable references as single words', () => {
  assert.deepEqual(lexShell('PY="/mnt/c/X/python.exe"; "$PY" arg').filter(t => t.type === 'word').map(t => t.value), ['PY=/mnt/c/X/python.exe', '$PY', 'arg'])
  assert.deepEqual(lexShell('"C:\\Program Files\\x\\tool.exe" -v').filter(t => t.type === 'word').map(t => t.value), ['C:\\Program Files\\x\\tool.exe', '-v'])
})

test('pwsh guard blocks wrapping ordinary Linux work with wsl.exe', () => {
  for (const cmd of [
    'wsl.exe -d kali-linux -e bash -c "uname -a"',
    'wsl -d kali-linux -- python3 /mnt/e/CTF/solve.py',
    'Write-Output start; & "C:\\Windows\\System32\\wsl.exe" -d kali-linux -e id',
    'Start-Process wsl.exe -ArgumentList \'-d\',\'kali\',\'-e\',\'bash\'',
    'wsl.exe -d kali-linux echo hi',
  ]) assert.equal(denyCode(inspectPwsh(cmd)), 'WSL_BRIDGE_IN_PWSH', cmd)
})

test('pwsh keeps native Windows work and WSL management commands', () => {
  for (const cmd of [
    'Get-ChildItem E:\\CTF | Select-Object -First 5',
    'wsl.exe --list --verbose',
    'wsl -l -q',
    'wsl --status',
    'wsl --shutdown',
    'wsl --terminate Ubuntu-24.04',
    'wsl --manage Ubuntu-24.04 --set-sparse true',
    'wsl.exe --version; Get-Date',
    "$doc = 'Do not run wsl.exe -d kali-linux -e bash from pwsh'",
    'Write-Output "wsl.exe -d kali -e id"',
    'if ($true) { wsl.exe --status }',
  ]) assert.equal(inspectPwsh(cmd).action, 'allow', cmd)
})

test('tool guard dispatch only touches shell tools with string command', () => {
  assert.equal(inspectToolCall({ name: 'read', arguments: { file_path: 'powershell.exe' } }), undefined)
  assert.equal(inspectToolCall({ name: 'bash', arguments: { command: 'python3 -V' } }), undefined)
  assert.equal(inspectToolCall({ name: 'pwsh', arguments: { command: 'Get-Date' } }), undefined)
  const d = inspectToolCall({ name: 'bash', arguments: { command: 'powershell.exe -Command Get-Date', workdir: 'E:\\CTF' } })
  assert.equal(d.info.code, 'WINDOWS_EXE_IN_BASH')
  assert.match(d.reason, /routing denied/)
  assert.equal(inspectToolCall({ name: 'pwsh', arguments: { command: 'wsl.exe -d kali -e id' } }).info.code, 'WSL_BRIDGE_IN_PWSH')
})

test('CTF guard plugin registers one tools.guard callback and returns a disposer', () => {
  let registered = null
  let disposed = false
  const fakeCtx = {
    tools: {
      guard(fn) {
        registered = fn
        return () => { disposed = true }
      },
    },
  }
  const dispose = applyGuardPlugin(fakeCtx)
  assert.equal(typeof registered, 'function')
  assert.equal(typeof dispose, 'function')
  assert.match(registered({ name: 'bash', arguments: { command: 'cmd.exe /c ver' } }).reason, /WINDOWS_EXE_IN_BASH/)
  assert.equal(registered({ name: 'read', arguments: { file_path: 'E:\\CTF\\x' } }), undefined)
  dispose()
  assert.equal(disposed, true)
})
