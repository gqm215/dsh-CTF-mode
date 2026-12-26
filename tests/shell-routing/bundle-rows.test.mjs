import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('../../', import.meta.url)
const cordis = readFileSync(new URL('cordis.patch.yml', root), 'utf8')
const lines = cordis.split(/\r?\n/)
function rowFor(id) {
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`)
  assert.ok(start >= 0, `row ${id} must exist`)
  const body = []
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim().startsWith('- ')) break
    body.push(lines[i])
  }
  return body.join('\n')
}

test('disabled host shell row still has a resolvable name and complete config', () => {
  const row = rowFor('ctf-wsl-bash')
  assert.match(row, /^\s+name: (?:\.\/plugins\/wsl-bash\.mjs|dsh-ctf-mode\/wsl-bash)\s*$/m)
  assert.match(row, /^\s+disabled: true\s*$/m)
  assert.match(row, /^\s+config:\s*$/m)
})

test('CLI wrapper row stays disabled and carries its plugin name', () => {
  const row = rowFor('ctf-cli-full')
  assert.match(row, /^\s+name: dsh-ctf-mode\/cli-beta\s*$/m)
  assert.match(row, /^\s+disabled: true\s*$/m)
})

test('persona does not advertise disabled CLI discovery tools', () => {
  assert.ok(!cordis.includes('ctf_cli'))
  assert.ok(!cordis.includes('cli_tools'))
})

test('CTF persona applies workspace hygiene to every session and sub-session', () => {
  assert.ok(cordis.includes('Directory hygiene (every session and sub-session)'))
  assert.ok(cordis.includes('<work-root>/<category>/<challenge>/'))
  assert.ok(cordis.includes('Never mix categories'))
})
