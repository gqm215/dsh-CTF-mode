/** Full-coverage host row: every installed CLI in the 2026-12-05 inventory. */

import { fullSpecs } from './full.mjs'
import { createExecutor } from './exec.mjs'
import { makeDefinition } from './definition.mjs'

export const name = 'cli-beta-full'

export const inject = ['subprocess', 'tools']

function optional(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : undefined
  } catch {
    return undefined
  }
}

export function apply(ctx, config = {}) {
  if (process.platform !== 'win32') return
  // The 2026-12-05 inventory is kali-first; Ubuntu only serves the host.
  const effective = { distro: 'kali-linux', ...config }

  const executor = createExecutor({
    spawn: (spec) => ctx.subprocess.spawn(spec),
    sandbox: optional(ctx, 'sandbox'),
    sandboxPolicy: optional(ctx, 'sandboxPolicy'),
    config: effective,
  })
  const disabled = new Set(Array.isArray(config.disable) ? config.disable : [])
  const enabled = Array.isArray(config.enable) ? new Set(config.enable) : undefined

  const register = () => {
    const disposers = []
    for (const spec of fullSpecs) {
      if (enabled !== undefined && !enabled.has(spec.name)) continue
      if (disabled.has(spec.name)) continue
      if (typeof ctx.tools.get === 'function' && ctx.tools.get(spec.name) !== undefined) continue
      disposers.push(ctx.tools.register(makeDefinition(spec, executor, effective)))
    }
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // already released
        }
      }
    }
  }

  return ctx.effect(() => register())
}
