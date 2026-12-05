/**
 * cli-beta — a test branch implementation of the four-layer tool contract:
 * launcher (direct/fixed-pwsh/fixed-sh/python/wsl), sandbox confine,
 * result contract (summary/facts/raw/artifact), and three representative tools.
 */

import { betaSpecs } from './spec.mjs'
import { createExecutor } from './exec.mjs'
import { makeDefinition } from './definition.mjs'

export const name = 'cli-beta'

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

  const executor = createExecutor({
    spawn: (spec) => ctx.subprocess.spawn(spec),
    sandbox: optional(ctx, 'sandbox'),
    sandboxPolicy: optional(ctx, 'sandboxPolicy'),
    config,
  })

  const register = () => betaSpecs.map((spec) => ctx.tools.register(makeDefinition(spec, executor, config)))

  return ctx.effect(() => {
    const disposers = register()
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // already released
        }
      }
    }
  })
}
