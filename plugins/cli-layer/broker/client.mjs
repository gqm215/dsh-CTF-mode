/** Host-side client for the persistent WSL arg-exec broker. */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const MAX_FRAME = 64 * 1024 * 1024

export class BrokerClient {
  constructor({
    wslExe = 'C:\\Windows\\System32\\wsl.exe',
    python = 'python3',
    scriptPath,
    cwd = process.cwd(),
    startTimeoutMs = 15000,
    maxOutputBytes = 65536,
  }) {
    if (!scriptPath) throw new Error('BrokerClient: scriptPath is required')
    this.wslExe = wslExe
    this.python = python
    this.scriptPath = scriptPath
    this.cwd = cwd
    this.startTimeoutMs = startTimeoutMs
    this.maxOutputBytes = maxOutputBytes
    this.child = undefined
    this.buffer = Buffer.alloc(0)
    this.pending = new Map()
    this.stderrTail = ''
    this.stopping = false
    this.startPromise = undefined
  }

  start() {
    if (this.startPromise) return this.startPromise
    this.startPromise = new Promise((resolve, reject) => {
      const child = spawn(
        this.wslExe,
        ['-e', '/usr/bin/env', this.python, this.scriptPath],
        { cwd: this.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      )
      this.child = child
      const timer = setTimeout(() => {
        this.stop()
        reject(new Error('broker start timed out'))
      }, this.startTimeoutMs)
      timer.unref?.()

      const settleReady = () => {
        clearTimeout(timer)
        this.ready = true
        resolve()
      }
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.stdout.on('data', (chunk) => this.#onData(chunk, settleReady))
      child.stderr.on('data', (chunk) => {
        this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4096)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (!this.ready) reject(new Error(`broker exited before ready (${code}) ${this.stderrTail}`))
        else if (!this.stopping) this.#failAll(new Error(`broker exited (${code}) ${this.stderrTail}`))
      })
    })
    return this.startPromise
  }

  #onData(chunk, settleReady) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32BE(0)
      if (size > MAX_FRAME) {
        this.#failAll(new Error('broker frame too large'))
        this.stop()
        return
      }
      if (this.buffer.length < 4 + size) return
      const body = this.buffer.subarray(4, 4 + size)
      this.buffer = this.buffer.subarray(4 + size)
      let message
      try {
        message = JSON.parse(body.toString('utf8'))
      } catch (error) {
        this.#failAll(new Error(`broker sent invalid JSON: ${error.message}`))
        return
      }
      if (message.op === 'ready') {
        settleReady()
        continue
      }
      this.#onFrame(message)
    }
  }

  #onFrame(message) {
    const state = this.pending.get(message.id)
    if (!state) return
    if (message.op === 'stdout' || message.op === 'stderr') {
      const data = message.data ? Buffer.from(message.data, 'base64') : Buffer.alloc(0)
      if (state.bytes < this.maxOutputBytes) {
        const room = this.maxOutputBytes - state.bytes
        const kept = data.subarray(0, room)
        state.chunks.push(kept)
        state.bytes += kept.length
        if (kept.length < data.length) state.truncated = true
      } else {
        state.truncated = true
      }
      return
    }
    if (message.op === 'error') {
      this.pending.delete(message.id)
      state.cleanup?.()
      state.resolve({ text: `broker error: ${message.message ?? 'unknown'}`, exitCode: null })
      return
    }
    if (message.op === 'exit') {
      this.pending.delete(message.id)
      state.cleanup?.()
      state.resolve(finishText(state, message))
    }
  }

  async request({ binary, argv, cwd, env, timeoutMs, signal }) {
    await this.start()
    if (this.stopping) throw new Error('broker is stopped')
    const id = randomUUID()
    const frame = {
      v: 1,
      id,
      op: 'exec',
      binary,
      argv,
      cwd,
      env,
      timeoutMs,
    }
    return new Promise((resolve, reject) => {
      const state = {
        chunks: [],
        bytes: 0,
        truncated: false,
        resolve,
        reject,
        cleanup: undefined,
      }
      const effectiveTimeout = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 120000
      const timer = setTimeout(() => {
        this.#send({ id, op: 'cancel' })
        setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          state.cleanup?.()
          reject(new Error(`broker request ${id} timed out`))
        }, 2000).unref?.()
      }, effectiveTimeout + 10000)
      timer.unref?.()
      let onAbort
      if (signal) {
        onAbort = () => this.#send({ id, op: 'cancel' })
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      state.cleanup = () => {
        clearTimeout(timer)
        if (onAbort) signal.removeEventListener('abort', onAbort)
      }
      this.pending.set(id, state)
      this.#send(frame)
    })
  }

  #send(payload) {
    const child = this.child
    if (!child || !child.stdin || child.stdin.destroyed) return
    const data = Buffer.from(JSON.stringify(payload), 'utf8')
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length, 0)
    try {
      child.stdin.write(Buffer.concat([head, data]))
    } catch {
      // the exit handler rejects pending requests
    }
  }

  #failAll(error) {
    for (const [id, state] of this.pending) {
      this.pending.delete(id)
      state.cleanup?.()
      state.reject?.(error)
    }
    this.ready = false
  }

  stop() {
    this.stopping = true
    const child = this.child
    this.child = undefined
    this.ready = false
    this.#failAll(new Error('broker stopped'))
    if (child) {
      try {
        child.kill()
      } catch {
        // already gone
      }
    }
  }
}

function finishText(state, message) {
  let text = Buffer.concat(state.chunks).toString('utf8')
  if (state.truncated) text += '\n[truncated]'
  if (message.timeout) {
    return { text: `${text}${text ? '\n' : ''}[timed out]`, exitCode: null }
  }
  if (message.cancelled) {
    return { text: `${text}${text ? '\n' : ''}[cancelled]`, exitCode: null }
  }
  const code = message.code
  const suffix = typeof code === 'number' && code !== 0 ? `[exit code: ${code}]` : ''
  return {
    text: [text, suffix].filter((x) => x.length > 0).join('\n') || `[exit code: ${code ?? 0}]`,
    exitCode: typeof code === 'number' ? code : null,
  }
}
