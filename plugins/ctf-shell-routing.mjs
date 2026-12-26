/**
 * CTF preset shell-routing guard.
 *
 * Mount only inside preset-ctf. `ctx.tools.guard` is scoped to this preset's
 * agents, so standard/other presets never receive these denials or the extra
 * prompt text below.
 */
import { inspectToolCall } from './routing-policy.mjs'

export const name = 'ctf-shell-routing'
export const inject = ['tools']

export function apply(ctx) {
  // Register first: keep the guard even if an older host lacks prompt.section.
  const disposeGuard = ctx.tools.guard((exec) => inspectToolCall(exec))
  return () => disposeGuard?.()
}
