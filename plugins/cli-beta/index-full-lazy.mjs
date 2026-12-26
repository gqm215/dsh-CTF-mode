/** Lazy, per-Agent CLI tool disclosure for the CTF preset.
 *
 * The inventory stays complete (353 specs) but no CLI ToolDefinition is put in
 * every model request. Definitions live in a small per-Agent registry; the
 * model activates only the tools it asks for through `cli_tools`, and those
 * become direct tools from the next model step on. This keeps the stable prompt
 * prefix small instead of paying for 115k+ schema characters on every step.
 *
 * The registry only implements the `get`/`getAll` surface consumed by
 * `ctx.tools.include()`, following the AgentToolRegistry contract from
 * `@deepseek-ai/dsh-tools`: no scope lists the catalog, an Agent scope lists
 * only the names activated for that exact Agent.
 */

import { fullSpecs, shapeSpecs } from './full.mjs'
import { createExecutor } from './exec.mjs'
import { makeDefinition } from './definition.mjs'

export const name = 'cli-beta-lazy'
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

function categoriesOf(spec) {
  const c = spec.category
  if (Array.isArray(c)) return c.map((x) => String(x).toLowerCase()).filter(Boolean)
  if (typeof c === 'string' && c.trim().length > 0) return [c.trim().toLowerCase()]
  return []
}

function firstLine(text, max = 180) {
  const s = String(text ?? '').split('\n')[0].trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const ALIASES = { r2: 'radare2' }

export function apply(ctx, config = {}) {
  if (process.platform !== 'win32') return
  const effective = { distro: 'kali-linux', ...config }
  const specs = specsForConfig(effective)
  const disabled = new Set(Array.isArray(config.disable) ? config.disable : [])
  const enabled = Array.isArray(config.enable) ? new Set(config.enable) : undefined

  const byName = new Map()
  const byLowerName = new Map()
  for (const spec of specs) {
    if (enabled !== undefined && !enabled.has(spec.name)) continue
    if (disabled.has(spec.name)) continue
    byName.set(spec.name, spec)
    byLowerName.set(spec.name.toLowerCase(), spec.name)
  }

  const executor = createExecutor({
    spawn: (spec) => ctx.subprocess.spawn(spec),
    sandbox: optional(ctx, 'sandbox'),
    sandboxPolicy: optional(ctx, 'sandboxPolicy'),
    config: effective,
  })

  const definitions = new Map()
  const definitionFor = (spec) => {
    let definition = definitions.get(spec.name)
    if (definition === undefined) {
      // Keep activated CLI tools deferred. DSH's addition-only route then
      // activates them through a developer `tool-addition` block in history,
      // instead of treating their full schema as an immediate tool on every
      // request. `cli_tools` stays the only immediate CLI-layer definition.
      definition = { ...makeDefinition(spec, executor, effective), deferLoading: true }
      definitions.set(spec.name, definition)
    }
    return definition
  }

  // Agent -> Set<toolName>. Weak: an Agent's activation set dies with it.
  const activated = new WeakMap()

  const registry = {
    get(name, scope) {
      const spec = byName.get(name)
      if (spec === undefined) return undefined
      if (scope === undefined) return definitionFor(spec)
      return activated.get(scope)?.has(name) === true ? definitionFor(spec) : undefined
    },
    getAll(scope) {
      if (scope === undefined) return [...byName.values()].map(definitionFor)
      const names = activated.get(scope)
      if (names === undefined) return []
      const list = []
      for (const name of names) {
        const spec = byName.get(name)
        if (spec !== undefined) list.push(definitionFor(spec))
      }
      return list
    },
  }

  const resolveExact = (input) => {
    if (typeof input !== 'string') return undefined
    const raw = input.trim()
    if (raw.length === 0) return undefined
    const lower = raw.toLowerCase()
    if (byLowerName.has(lower)) return byLowerName.get(lower)
    const alias = ALIASES[lower]
    return alias !== undefined && byName.has(alias) ? alias : undefined
  }

  const describe = (name) => {
    const spec = byName.get(name)
    const definition = definitionFor(spec)
    const props = Object.keys(definition.parameters?.properties ?? {})
    const hint = props.length > 0 ? ` [params: ${props.join(', ')}]` : ''
    return `- ${name}${hint} — ${firstLine(spec.description)}`
  }

  const activate = (agent, names) => {
    if (agent === undefined || agent === null) return
    let set = activated.get(agent)
    if (set === undefined) {
      set = new Set()
      activated.set(agent, set)
    }
    for (const name of names) if (byName.has(name)) set.add(name)
  }

  const categoryIndex = () => {
    const stats = new Map()
    for (const spec of byName.values()) {
      for (const cat of categoriesOf(spec)) {
        let item = stats.get(cat)
        if (item === undefined) { item = { count: 0, examples: [] }; stats.set(cat, item) }
        item.count++
        if (item.examples.length < 6) item.examples.push(spec.name)
      }
    }
    return [...stats.entries()].sort((a, b) => b[1].count - a[1].count)
  }

  const discovery = {
    name: 'cli_tools',
    description: [
      'Find and activate CTF CLI tools for this agent. CLI tools are lazy-loaded: they are not callable until you activate them here; once activated they become direct tools on your next model step and stay loaded for this agent.',
      'Use names for exact tools you already know (e.g. {"names":["objdump","strings"]}), or query/category for discovery (e.g. {"query":"elf headers"} or {"category":"reverse"}).',
      'Call with no arguments for the category index. Start a CTF CLI task by loading the tool here first; do not fall back to bash for a tool that is available in the inventory.',
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Exact CLI tool names to activate for this agent (e.g. ["objdump","strings"]).',
        },
        query: {
          type: 'string',
          description: 'Search the CLI inventory by name, category or description (e.g. "elf headers", "web scan", "xor").',
        },
        category: {
          type: 'string',
          description: 'Optional category filter (e.g. reverse, pwn, web, crypto, forensic, misc, android, stego, binary, sandbox).',
        },
        limit: {
          type: 'integer',
          description: 'Maximum matches to activate for a query (1-20, default 8). Ignored when names is given.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const agent = exec?.agent
      if (agent === undefined || agent === null) return { text: 'cli_tools needs an agent context to activate tools.' }
      const input = args && typeof args === 'object' ? args : {}
      const existing = activated.get(agent)
      const loaded = (names) => names.filter((n) => existing?.has(n) !== true)

      if (Array.isArray(input.names) && input.names.length > 0) {
        const resolved = []
        const unknown = []
        for (const raw of input.names) {
          const name = resolveExact(raw)
          if (name === undefined) unknown.push(String(raw))
          else if (!resolved.includes(name)) resolved.push(name)
        }
        activate(agent, resolved)
        const fresh = loaded(resolved)
        const lines = []
        if (fresh.length > 0) {
          lines.push(`Activated ${fresh.length} CLI tool${fresh.length === 1 ? '' : 's'} for this agent (direct calls become available on your next model step):`)
          for (const name of fresh) lines.push(describe(name))
        }
        const already = resolved.filter((n) => !fresh.includes(n))
        if (already.length > 0) lines.push(`Already loaded: ${already.join(', ')}.`)
        if (unknown.length > 0) {
          lines.push(`Unknown CLI tool name${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}. Call cli_tools with a query or no arguments to search the inventory.`)
        }
        return { text: lines.join('\n') || 'No tool names supplied.' }
      }

      const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : ''
      const category = typeof input.category === 'string' ? input.category.trim().toLowerCase() : ''
      if (query.length === 0 && category.length === 0) {
        const index = categoryIndex()
        const lines = [
          'CLI tools are lazy-loaded. Activate the ones you need with cli_tools {"names":[...]} or discover with {"query":"..."} / {"category":"..."}.',
          `Inventory: ${byName.size} tools. Category index (count; examples):`,
        ]
        for (const [cat, item] of index.slice(0, 20)) lines.push(`- ${cat} (${item.count}): ${item.examples.join(', ')}`)
        return { text: lines.join('\n') }
      }

      const limitRaw = Number.isSafeInteger(input.limit) ? input.limit : 8
      const limit = Math.min(20, Math.max(1, limitRaw))
      const scored = []
      for (const spec of byName.values()) {
        const name = spec.name.toLowerCase()
        const cats = categoriesOf(spec)
        if (category.length > 0 && !cats.some((c) => c === category || c.includes(category) || category.includes(c))) continue
        let score = 0
        if (query.length > 0) {
          if (name === query || ALIASES[query] === spec.name) score = 100
          else if (name.startsWith(query)) score = 80
          else if (name.includes(query)) score = 65
          if (score === 0) {
            if (cats.some((c) => c === query)) score = 55
            else if (cats.some((c) => c.includes(query) || query.includes(c))) score = 40
            else if (String(spec.description ?? '').toLowerCase().includes(query)) score = 30
          }
          if (score === 0) continue
        } else score = 10
        scored.push([score, spec])
      }
      scored.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name))
      const picked = scored.slice(0, limit).map(([, spec]) => spec.name)
      if (picked.length === 0) {
        return { text: `No CLI tools matched${query ? ` query "${input.query}"` : ''}${category ? ` category "${input.category}"` : ''}. Call cli_tools with no arguments for the category index.` }
      }
      activate(agent, picked)
      const fresh = loaded(picked)
      const lines = [`Activated ${fresh.length} CLI tool${fresh.length === 1 ? '' : 's'} for this agent (direct calls become available on your next model step):`]
      for (const name of fresh) lines.push(describe(name))
      const already = picked.filter((n) => !fresh.includes(n))
      if (already.length > 0) lines.push(`Already loaded: ${already.join(', ')}.`)
      if (scored.length > picked.length) lines.push(`(${scored.length - picked.length} more match; refine the query or raise limit.)`)
      return { text: lines.join('\n') }
    },
  }

  const register = () => {
    const disposers = [
      ctx.tools.include(registry),
      ctx.tools.register(discovery),
    ]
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
