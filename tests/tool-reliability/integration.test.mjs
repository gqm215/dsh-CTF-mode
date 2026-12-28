import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apply, createRunScriptDefinition, runScriptParameters, runScriptOutputSchema, RUN_SCRIPT_TOOL_NAME } from '../../plugins/tool-reliability/index.mjs'

function fakeCtx(existing) {
  const entries = []
  return {
    entries,
    subprocess: { spawn: () => { throw new Error('not called at registration') } },
    tools: {
      get: (name) => (name === RUN_SCRIPT_TOOL_NAME ? existing : undefined),
      register(definition) {
        entries.push(definition)
        return () => {}
      },
    },
    effect(fn) {
      return fn()
    },
  }
}

test('package exports the tool-reliability preset entry', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.exports['./tool-reliability'], './plugins/tool-reliability/index.mjs')
  assert.match(pkg.version, /^1\.(?:3|4)\.\d+$/)
})

test('the reliability row is inside the ctf preset, after preset-ctf', () => {
  const yml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  const preset = yml.indexOf('id: preset-ctf')
  const row = yml.indexOf('name: dsh-ctf-mode/tool-reliability')
  assert.ok(preset >= 0 && row > preset, 'reliability row must be a ctf preset plugin')
  assert.match(yml, /id: ctf-tool-reliability/)
  assert.match(yml, /distro: 'kali-linux'/)
})

test('apply registers exactly one run_script definition with strict parameters/output', () => {
  const ctx = fakeCtx()
  apply(ctx, { distro: 'kali-linux', timeoutMs: 120000, maxOutputBytes: 65536 })
  assert.equal(ctx.entries.length, 1)
  const def = ctx.entries[0]
  assert.equal(def.name, 'run_script')
  assert.deepEqual(def.parameters.required, ['language', 'code'])
  assert.equal(def.parameters.additionalProperties, false)
  assert.deepEqual(def.parameters.properties.language.enum, ['bash', 'python', 'powershell'])
  assert.equal(def.parameters.properties.args.items.type, 'string')
  assert.equal(def.output.schema.additionalProperties, false)
  assert.deepEqual(def.output.schema.required, [
    'ok', 'status', 'error_class', 'transport_ok', 'exit_code', 'signal', 'timed_out', 'cancelled', 'duration_ms',
    'execution_domain', 'diagnostics', 'stdout', 'stderr', 'output_chars', 'output_truncated', 'spill_ref', 'text',
  ])
  assert.equal(typeof def.execute, 'function')
  assert.equal(typeof def.output.render, 'function')
})

test('apply is idempotent when run_script is already registered', () => {
  const ctx = fakeCtx({ name: RUN_SCRIPT_TOOL_NAME })
  apply(ctx, {})
  assert.equal(ctx.entries.length, 0)
})

test('a direct definition maps a missing interpreter to a structured config_error', async () => {
  const def = createRunScriptDefinition({
    config: { bashPath: '/definitely/not/a/real/bash', timeoutMs: 2000 },
    spawn: () => { throw Object.assign(new Error('ENOENT: missing launcher'), { code: 'ENOENT' }) },
  })
  const result = await def.execute({ language: 'bash', code: 'echo should-not-run' }, {})
  assert.equal(result.status, 'config_error')
  assert.equal(result.ok, false)
  assert.equal(result.exit_code, null)
  assert.equal(result.transport_ok, false)
  assert.match(result.text, /^\[config error\]/)
  assert.doesNotMatch(result.text, /\[exit code:/)
  assert.equal(def.name, 'run_script')
  assert.equal(runScriptParameters.required.includes('code'), true)
  assert.equal(runScriptOutputSchema.properties.status.enum.includes('config_error'), true)
})
