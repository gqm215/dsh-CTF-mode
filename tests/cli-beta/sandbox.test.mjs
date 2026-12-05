import assert from 'node:assert/strict'
import test from 'node:test'
import { createExecutor } from '../../plugins/cli-beta/exec.mjs'

function fakeSpawn(state) {
  return (spec) => {
    state.argv = spec.argv
    return {
      collected: {
        stdout: { readFrom: () => ({ text: 'ok', nextOffset: 2, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
      done: Promise.resolve({ exitCode: 0, signal: null }),
      terminate() {},
    }
  }
}

test('sandboxPolicy.resolve + sandbox.confine wrap the argv before spawn', async () => {
  const state = {}
  let resolvedWith
  const executor = createExecutor({
    spawn: fakeSpawn(state),
    sandbox: {
      confine: async (argv, policy) => ({ argv: ['confined', ...argv], enforcement: 'full' }),
    },
    sandboxPolicy: {
      resolve: (request) => {
        resolvedWith = request
        return { mode: 'workspace-write' }
      },
    },
    config: {},
  })
  const result = await executor.run({
    spec: { side: 'wsl', launcher: 'direct', binary: 'true', argv: [] },
    cwd: process.cwd(),
    agent: { id: 'agent-1' },
  })
  assert.equal(resolvedWith.agent.id, 'agent-1')
  assert.equal(state.argv[0], 'confined')
  assert.equal(result.sandbox, 'full')
  assert.equal(result.sandboxMode, 'workspace-write')
  assert.equal(result.sandboxError, null)
})

test('missing sandbox is reported as enforcement=none', async () => {
  const state = {}
  const executor = createExecutor({ spawn: fakeSpawn(state), config: {} })
  const result = await executor.run({
    spec: { side: 'wsl', launcher: 'direct', binary: 'true', argv: [] },
    cwd: process.cwd(),
  })
  assert.equal(result.sandbox, 'none')
  assert.equal(state.argv[0], 'C:\\Windows\\System32\\wsl.exe')
})

test('confine failure is surfaced, not silently ignored', async () => {
  const state = {}
  const executor = createExecutor({
    spawn: fakeSpawn(state),
    sandbox: { confine: async () => { throw new Error('no runner for wsl') } },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    config: {},
  })
  const result = await executor.run({
    spec: { side: 'wsl', launcher: 'direct', binary: 'true', argv: [] },
    cwd: process.cwd(),
  })
  assert.match(result.sandboxError, /no runner for wsl/)
  assert.equal(result.sandbox, 'none')
})

test('danger-full-access skips confine entirely', async () => {
  const state = {}
  let confined = false
  const executor = createExecutor({
    spawn: fakeSpawn(state),
    sandbox: { confine: async () => { confined = true; return { argv: ['confined'], enforcement: 'full' } } },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    config: {},
  })
  const result = await executor.run({
    spec: { side: 'wsl', launcher: 'direct', binary: 'true', argv: [] },
    cwd: process.cwd(),
  })
  assert.equal(confined, false)
  assert.equal(result.sandbox, 'none')
  assert.equal(result.sandboxMode, 'danger-full-access')
  assert.equal(state.argv[0], 'C:\\Windows\\System32\\wsl.exe')
})

test('config.sandbox=off skips resolve and confine', async () => {
  const state = {}
  let resolved = false
  const executor = createExecutor({
    spawn: fakeSpawn(state),
    sandbox: { confine: async () => { throw new Error('must not confine') } },
    sandboxPolicy: { resolve: () => { resolved = true; return { mode: 'workspace-write' } } },
    config: { sandbox: 'off' },
  })
  const result = await executor.run({
    spec: { side: 'wsl', launcher: 'direct', binary: 'true', argv: [] },
    cwd: process.cwd(),
  })
  assert.equal(resolved, false)
  assert.equal(result.sandbox, 'none')
  assert.equal(result.sandboxMode, null)
})
