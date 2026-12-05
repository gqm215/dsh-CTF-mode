import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createExecutor } from '../../plugins/cli-beta/exec.mjs'
import { DEFAULT_PWSH } from '../../plugins/cli-beta/launcher.mjs'
import { nodeSpawn } from '../cli-layer/node-spawn.mjs'

const executor = createExecutor({ spawn: nodeSpawn, config: {} })
const ps1 = fileURLToPath(new URL('../../plugins/cli-beta/probe/argv_echo.ps1', import.meta.url))

async function timed(fn) {
  const start = performance.now()
  await fn()
  return performance.now() - start
}

async function medianPair(oldFn, newFn, samples = 10) {
  const oldTimes = []
  const newTimes = []
  for (let i = 0; i < samples; i += 1) {
    oldTimes.push(await timed(oldFn))
    newTimes.push(await timed(newFn))
  }
  oldTimes.shift()
  newTimes.shift()
  oldTimes.sort((a, b) => a - b)
  newTimes.sort((a, b) => a - b)
  return {
    oldMedian: oldTimes[Math.floor(oldTimes.length / 2)],
    newMedian: newTimes[Math.floor(newTimes.length / 2)],
    oldMin: oldTimes[0],
    newMin: newTimes[0],
  }
}

function runOldPwsh(argv) {
  return async () => {
    const handle = nodeSpawn({
      argv,
      cwd: process.cwd(),
      stdio: { stdin: 'ignore', stdout: { maxBytes: 65536 }, stderr: { maxBytes: 65536 } },
      graceMs: 3000,
    })
    await handle.done
  }
}

test('new direct WSL path is not slower than the old pwsh -> wsl -> bash path', async () => {
  const oldFn = runOldPwsh([DEFAULT_PWSH, '-Command', 'wsl -e bash -lc true'])
  const newFn = () => executor.run({
    spec: { side: 'wsl', launcher: 'direct', binary: '/bin/true', argv: [] },
    cwd: process.cwd(),
    timeoutMs: 30000,
  })
  const numbers = await medianPair(oldFn, newFn)
  console.log(`[timing] old pwsh->wsl->bash median=${numbers.oldMedian.toFixed(0)}ms min=${numbers.oldMin.toFixed(0)}ms`)
  console.log(`[timing] new direct wsl        median=${numbers.newMedian.toFixed(0)}ms min=${numbers.newMin.toFixed(0)}ms`)
  assert.ok(
    numbers.newMedian <= numbers.oldMedian * 1.05,
    `regression: new=${numbers.newMedian.toFixed(0)}ms old=${numbers.oldMedian.toFixed(0)}ms`,
  )
})

test('fixed-pwsh launcher is not slower than the old pwsh -Command wrapper', async () => {
  const oldFn = runOldPwsh([DEFAULT_PWSH, '-Command', `& '${ps1}' x`])
  const newFn = () => executor.run({
    spec: { side: 'win', launcher: 'fixed-pwsh', script: ps1, argv: ['x'] },
    cwd: process.cwd(),
    timeoutMs: 30000,
  })
  const numbers = await medianPair(oldFn, newFn)
  console.log(`[timing] old pwsh -Command     median=${numbers.oldMedian.toFixed(0)}ms`)
  console.log(`[timing] new fixed-pwsh -File  median=${numbers.newMedian.toFixed(0)}ms`)
  assert.ok(
    numbers.newMedian <= numbers.oldMedian * 1.10,
    `regression: new=${numbers.newMedian.toFixed(0)}ms old=${numbers.oldMedian.toFixed(0)}ms`,
  )
})
