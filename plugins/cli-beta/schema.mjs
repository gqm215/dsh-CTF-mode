/** Flat disclosure, asymmetric depth.
 *
 * Every installed CLI is registered as its own host tool: one flat list, no
 * tiers, no dispatcher, no "pockets". What differs is the semantic layer each
 * tool carries:
 *
 *   rich      core tools: structured parameters, facts, full description
 *   standard  hot tools:  argv + timeoutMs, short category line
 *   lean      the rest:   argv only, one line, no facts
 *
 * Depth is per-tool data. It never gates whether a tool is disclosed: all of
 * them are in the same list, equally callable.
 */

export const ARGV_PARAM = {
  type: 'array',
  items: { type: 'string' },
  description: 'argv (no shell).',
}

export const TIMEOUT_PARAM = {
  type: 'integer',
  description: 'Per-call timeout in milliseconds.',
}

export function runtimeLabel(spec) {
  if (spec.side === 'win') return 'Windows'
  return spec.distro ? `WSL/${spec.distro}` : 'WSL'
}

export function leanDescription(spec) {
  return `${spec.name} (${runtimeLabel(spec)}). argv verbatim, no shell.`
}

export function standardDescription(spec) {
  const category = typeof spec.category === 'string' && spec.category.length > 0 ? spec.category : 'CLI'
  return `${spec.name} — ${category} (${runtimeLabel(spec)}). argv verbatim, no shell; timeoutMs optional.`
}

/**
 * Project a spec to the tool surface the model sees.
 * `parameters` here excludes the rich-only common fields; definition.mjs merges
 * those back only for `rich`.
 */
export function surface(spec) {
  const shape = spec.shape ?? ((spec.params && Object.keys(spec.params).length > 0) ? 'rich' : 'lean')
  if (shape === 'rich') {
    return {
      shape,
      description: spec.description,
      parameters: { ...(spec.params ?? {}) },
      facts: true,
      artifactWhenShort: true,
    }
  }
  if (shape === 'standard') {
    return {
      shape,
      description: standardDescription(spec),
      parameters: { argv: ARGV_PARAM, timeoutMs: TIMEOUT_PARAM },
      facts: false,
      artifactWhenShort: false,
    }
  }
  return {
    shape,
    description: leanDescription(spec),
    parameters: { argv: ARGV_PARAM },
    facts: false,
    artifactWhenShort: false,
  }
}

export function surfaceChars(spec) {
  const s = surface(spec)
  return JSON.stringify({ name: spec.name, description: s.description, parameters: s.parameters }).length
}
