/** Full-coverage CTF tool row: every installed CLI in the 2026-12-05 inventory.
 *
 * One flat registration list. `config.hot` may replace the standard-shape set
 * (the tools that get an optional timeoutMs), but it never removes a tool from
 * disclosure: use `config.disable` for that.
 *
 * DSH 0.3: the row is a plugin entry of the `ctf` agent preset
 * (preset-ctf.config.plugins), not a bundle-level row. Registration happens in
 * the preset's scope, so only agents on that preset see the tools. The old
 * `ctx.tools.register(def, { when })` option was removed in 0.3.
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

/**
 * Resolve the specs for one row configuration. The row's `distro` is the
 * runtime that executes its WSL tools; a curated spec's build-host default
 * (Ubuntu-26.04) applies only when the config names none. A host without that
 * build distro can point the whole row at its installed runtime (this
 * deployment: kali-linux) without editing every curated spec.
 */
export function specsForConfig(config = {}) {
  const distro = typeof config.distro === 'string' && config.distro.length > 0 ? config.distro : 'kali-linux'
  const base = Array.isArray(config.hot) ? shapeSpecs(config.hot) : fullSpecs
  return base.map((spec) => (spec.side === 'wsl' ? { ...spec, distro } : spec))
}

export function apply(ctx, config = {}) {
  if (process.platform !== 'win32') return
  // The 2026-12-05 inventory is kali-first; Ubuntu only serves the host.
  const effective = { distro: 'kali-linux', ...config }
  const specs = specsForConfig(effective)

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
      disposers.push(ctx.tools.register(makeDefinition(spec, executor, effective)))
    }
    if (config.batch === true) {
      disposers.push(ctx.tools.register(
        makeBatchDefinition({ resolve: (name) => specs.find((spec) => spec.name === name), executor, config: effective }),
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
