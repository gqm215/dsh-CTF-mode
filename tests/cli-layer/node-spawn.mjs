/** Minimal ctx.subprocess.spawn-compatible adapter for real-process tests. */

import { spawn } from 'node:child_process'

export function nodeSpawn(spec) {
  const stdinMode = spec.stdio?.stdin ?? 'ignore'
  const stdinData = typeof stdinMode === 'object' && stdinMode !== null ? stdinMode.data : undefined
  const usePipe = stdinMode === 'pipe' || stdinData !== undefined
  const child = spawn(spec.argv[0], spec.argv.slice(1), {
    cwd: spec.cwd,
    stdio: [usePipe ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  if (usePipe && child.stdin) child.stdin.end(stdinData ?? '')
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  if (spec.signal) {
    const kill = () => { try { child.kill() } catch { /* already gone */ } }
    if (spec.signal.aborted) kill()
    else spec.signal.addEventListener('abort', kill, { once: true })
  }
  const done = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (exitCode) => resolve({ exitCode, signal: null }))
  })
  return {
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done,
    terminate: () => child.kill(),
  }
}
