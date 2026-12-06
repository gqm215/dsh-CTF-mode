import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'
import { fullSpecs } from '../../plugins/cli-beta/full.mjs'

const base = { stdout: 'x'.repeat(40), stderr: '', exitCode: 0, timedOut: false, sandbox: 'none', sandboxMode: null, sandboxError: null }

test('each call appends one argv-hashed telemetry line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-telemetry-'))
  const path = join(dir, 'telemetry.jsonl')
  const spec = fullSpecs.find((item) => item.name === '7z')
  const executor = { run: async () => base }
  await makeDefinition(spec, executor, { telemetryPath: path }).execute({ argv: ['i', 'secret-token'] })
  const lines = readFileSync(path, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const record = JSON.parse(lines[0])
  assert.equal(record.tool, '7z')
  assert.equal(record.exitCode, 0)
  assert.equal(record.argvCount, 2)
  assert.match(record.argvSha, /^[0-9a-f]{16}$/)
  assert.ok(!lines[0].includes('secret-token'), 'raw argv leaked into telemetry')
})

test('telemetry can be switched off', async () => {
  const spec = fullSpecs.find((item) => item.name === '7z')
  const executor = { run: async () => base }
  const result = await makeDefinition(spec, executor, { telemetry: 'off' }).execute({ argv: [] })
  assert.ok(result.summary)
})
