/** Per-root-tree broker pool: lazy start, one client per session tree. */

import { fileURLToPath } from 'node:url'
import { BrokerClient } from './client.mjs'
import { toPosix } from '../lib.mjs'

export function createBrokerPool({ config }) {
  const scriptPath = toPosix(fileURLToPath(new URL('./broker.py', import.meta.url)))
  const wslExe = typeof config?.wslExe === 'string' && config.wslExe.length > 0
    ? config.wslExe
    : 'C:\\Windows\\System32\\wsl.exe'
  const python = typeof config?.python === 'string' && config.python.length > 0 ? config.python : 'python3'
  const maxOutputBytes = Number.isSafeInteger(config?.maxOutputBytes) && config.maxOutputBytes > 0
    ? config.maxOutputBytes
    : 65536
  const disabled = config?.broker === 'off'
  const clients = new Map()

  function treeKey(exec) {
    const header = exec?.agent?.session?.header
    return header?.parentSession ?? header?.id ?? 'host'
  }

  async function run({ exec, binary, argv, cwd, env, timeoutMs, signal }) {
    if (disabled) return undefined
    const key = treeKey(exec)
    let client = clients.get(key)
    if (!client) {
      client = new BrokerClient({ wslExe, python, scriptPath, maxOutputBytes })
      clients.set(key, client)
    }
    try {
      return await client.request({ binary, argv, cwd: toPosix(cwd), env, timeoutMs, signal })
    } catch {
      clients.delete(key)
      client.stop()
      return undefined
    }
  }

  function dispose() {
    for (const client of clients.values()) client.stop()
    clients.clear()
  }

  return { run, dispose }
}
