/** Full-coverage host row: every installed CLI in the 2026-12-05 inventory.
 *
 * One flat registration list. `config.hot` may replace the standard-shape set
 * (the tools that get an optional timeoutMs), but it never removes a tool from
 * disclosure: use `config.disable` for that.
 *
 * `config.scope: 'ctf'` keeps the row bundle-level: every tool is registered
 * once, but the host only discloses the list while the active agent preset is
 * `ctf`. A normal profile session therefore carries no schema for these tools.
 */

import { fullSpecs, shapeSpecs } from './full.mjs'
import { createExecutor } from './exec.mjs'
import { makeDefinition } from './definition.mjs'
import { makeBatchDefinition } from './batch.mjs'

export const name = 'cli-beta-full'

export const inject = ['subprocess', 'tools']

function optional(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : undefined
  } catch {
    return undefined
  }
}

/** `scope: 'ctf'` -> a disclosure predicate keyed on the active agent preset. */
export function scopeWhen(config) {
  return config?.scope === 'ctf'
    ? (activation) => activation?.agent?.session?.header?.agentPreset === 'ctf'
    : undefined
}

export function apply(ctx, config = {}) {
  if (process.platform !== 'win32') return
  // The 2026-12-05 inventory is kali-first; Ubuntu only serves the host.
  const effective = { distro: 'kali-linux', ...config }
  const specs = Array.isArray(config.hot) ? shapeSpecs(config.hot) : fullSpecs
  // Same contract as plugins/cli-layer: scope gates disclosure, not registration.
  const when = scopeWhen(config)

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
    for (const spec of specs) {
      if (enabled !== undefined && !enabled.has(spec.name)) continue
      if (disabled.has(spec.name)) continue
      if (typeof ctx.tools.get === 'function' && ctx.tools.get(spec.name) !== undefined) continue
      disposers.push(ctx.tools.register(
        makeDefinition(spec, executor, effective),
        when ? { when } : {},
      ))
    }
    if (config.batch === true) {
      disposers.push(ctx.tools.register(
        makeBatchDefinition({ resolve: (name) => specs.find((spec) => spec.name === name), executor, config: effective }),
        when ? { when } : {},
      ))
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

  return typeof ctx.effect === 'function' ? ctx.effect(() => register()) : register()
}
