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

export const STDIN_PARAM = {
  type: 'string',
  description: 'stdin text, written once before the process exits; omit for none.',
}

export const TIMEOUT_PARAM = {
  type: 'integer',
  description: 'Per-call timeout in milliseconds.',
}

export function runtimeLabel(spec) {
  if (spec.side === 'win') return 'Windows'
  return spec.distro ? `WSL/${spec.distro}` : 'WSL'
}

function categoryLabel(spec) {
  const category = spec.category
  if (Array.isArray(category) && category.length > 0) return category[0]
  if (typeof category === 'string' && category.length > 0) return category
  return 'CLI'
}

/** Disambiguation for names whose sanitized form hides what the binary is. */
const NOTE = {
  r2: ' alias of radare2.',
  rizin: ' radare2 fork.',
  vol: ' alias of volatility3.',
  python3_13: ' CPython 3.13.',
  lua5_4: ' Lua 5.4.',
  rip_pl: ' original name rip.pl.',
  testssl_sh: ' original name testssl.sh.',
  fls: ' sleuthkit entry point.',
  pwn: ' pwntools CLI entry point.',
  plaso: ' runs plaso-log2timeline.',
}

export function leanDescription(spec) {
  return `${spec.name} — ${categoryLabel(spec)} (${runtimeLabel(spec)}). argv verbatim, no shell.${NOTE[spec.name] ?? ''}`
}

export function standardDescription(spec) {
  return `${spec.name} — ${categoryLabel(spec)} (${runtimeLabel(spec)}). argv verbatim, no shell; timeoutMs optional.`
}

/**
 * Project a spec to the tool surface the model sees.
 * `parameters` here excludes the rich-only common fields; definition.mjs merges
 * those back only for `rich`.
 */
export function surface(spec) {
  const shape = spec.shape ?? ((spec.params && Object.keys(spec.params).length > 0) ? 'rich' : 'lean')
  const stdin = spec.stdin ? { stdin: STDIN_PARAM } : {}
  if (shape === 'rich') {
    return {
      shape,
      description: spec.description,
      parameters: { ...(spec.params ?? {}), ...stdin },
      facts: typeof spec.facts === 'function',
      artifactWhenShort: true,
    }
  }
  if (shape === 'standard') {
    return {
      shape,
      description: standardDescription(spec),
      parameters: { argv: ARGV_PARAM, timeoutMs: TIMEOUT_PARAM, ...stdin },
      facts: typeof spec.facts === 'function',
      artifactWhenShort: false,
    }
  }
  return {
    shape,
    description: leanDescription(spec),
    parameters: { argv: ARGV_PARAM, ...stdin },
    facts: typeof spec.facts === 'function',
    artifactWhenShort: false,
  }
}

export function surfaceChars(spec) {
  const s = surface(spec)
  return JSON.stringify({ name: spec.name, description: s.description, parameters: s.parameters }).length
}
