/**
 * cli-layer — host-plane wrappers for the CTF toolchain's CLI tools.
 *
 * One plugin row + one manifest. Every tool turns structured arguments into
 * argv, never into a shell string: WSL tools run as
 * `wsl.exe --cd <posix> -e /usr/bin/env <binary> <argv...>`, Windows tools run
 * as `[exec, ...argv]`. The only escape hatch is `argv`, which replaces the
 * structured arguments after the binary.
 */

import { wslSpecs } from './manifest.mjs'
import { winSpecs } from './manifest-win.mjs'
import { createRunner } from './exec.mjs'
import { createEnvResolver } from './env.mjs'
import { createBrokerPool } from './broker/pool.mjs'
import { makeDefinition } from './definition.mjs'

export const name = 'cli-layer'

export const inject = ['subprocess', 'tools']

export function apply(ctx, config) {
  // The baseline is a Windows-host bridge: WSL/Windows CLI tools. Linux hosts
  // already have these binaries on PATH via the built-in bash tool.
  if (process.platform !== 'win32') return

  const runner = createRunner({
    spawn: (spec) => ctx.subprocess.spawn(spec),
    config,
  })
  const envFor = createEnvResolver({ runner, config })
  const broker = createBrokerPool({ config })
  const disabled = new Set(Array.isArray(config?.disable) ? config.disable : [])
  const enabled = Array.isArray(config?.enable) ? new Set(config.enable) : undefined
  const when = config?.scope === 'ctf'
    ? (activation) => activation?.agent?.session?.header?.agentPreset === 'ctf'
    : undefined

  const registerAll = () => {
    const disposers = []
    for (const spec of [...wslSpecs, ...winSpecs]) {
      if (enabled !== undefined && !enabled.has(spec.name)) continue
      if (disabled.has(spec.name)) continue
      if (typeof ctx.tools.get === 'function' && ctx.tools.get(spec.name) !== undefined) continue
      disposers.push(ctx.tools.register(
        makeDefinition(spec, runner, config, envFor, broker),
        when ? { when } : {},
      ))
    }
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // disposable already released
        }
      }
    }
  }

  const setup = () => {
    const unregister = registerAll()
    return () => {
      unregister()
      broker.dispose()
    }
  }

  return typeof ctx.effect === 'function' ? ctx.effect(setup) : setup()
}
