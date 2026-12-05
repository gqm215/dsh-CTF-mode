import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { betaSpecs } from '../../plugins/cli-beta/spec.mjs'
import { makeDefinition } from '../../plugins/cli-beta/definition.mjs'
import { createExecutor } from '../../plugins/cli-beta/exec.mjs'
import { nodeSpawn } from '../cli-layer/node-spawn.mjs'

const executor = createExecutor({ spawn: nodeSpawn, config: {} })
const agent = { session: { header: { cwd: process.cwd() } } }
const signal = new AbortController().signal
const definition = (name) => makeDefinition(betaSpecs.find((spec) => spec.name === name), executor, {})

test('objdump returns facts, bounded raw and a full artifact', async () => {
  const result = await definition('objdump').execute({ file: '/bin/true', mode: 'headers' }, { agent, signal })
  assert.match(result.facts.format, /elf/i)
  assert.ok(result.facts.sections.length > 0)
  assert.ok(result.raw.length > 0)
  assert.ok(result.artifact && existsSync(result.artifact))
  assert.equal(result.sandbox, 'none')
})

test('tshark returns a summary and raw output', async () => {
  const result = await definition('tshark').execute({ argv: ['-v'] }, { agent, signal })
  assert.match(result.raw, /TShark/i)
  assert.match(result.summary, /TShark/i)
})

test('efind runs through a fixed PowerShell launcher and parses JSON facts', async () => {
  const result = await definition('efind').execute({ query: 'ida.exe', json: true, max: 1 }, { agent, signal })
  assert.ok(result.facts !== undefined, result.raw)
  assert.equal(result.facts.count, 1)
  assert.ok(result.facts.ghosts >= 0)
  assert.equal(result.facts.items.length, 1)
  assert.match(result.summary, /live results/)
  assert.ok(result.raw.length > 0)
})
