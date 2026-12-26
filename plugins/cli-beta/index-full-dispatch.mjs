/** One stable CLI entry for the CTF preset.
 *
 * All 353 CLI specs are available from the first model step through the single
 * `ctf_cli` tool: `tool` selects which CLI to run and `args` carries its
 * structured parameters. There is no per-Agent activation set, no lazy gate and
 * no count limit: every vendored CLI remains callable at any time. The model
 * asks for a tool's parameter schema with `action: "schema"` when it needs it.
 *
 * Why one entry: DeepSeek Messages is stateless; DSH sends the current immediate
 * tool declarations on every model step. Registering 353 separate definitions
 * makes that table ~115k characters. This facade keeps the CLI layer to one
 * small schema while still dispatching to the real makeDefinition/executor for
 * each tool (same specs, distro pinning, facts/artifact output).
 */

import { fullSpecs, shapeSpecs } from './full.mjs'
import { createExecutor } from './exec.mjs'
import { makeDefinition } from './definition.mjs'

export const name = 'cli-beta-dispatch'
export const inject = ['subprocess', 'tools']

function optional(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : undefined
  } catch {
    return undefined
  }
}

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

function firstLine(text, max = 220) {
  const s = String(text ?? '').split('\n')[0].trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

function declaredTimeout(spec) {
  const base = Number.isSafeInteger(spec.timeoutMs) && spec.timeoutMs > 0 ? spec.timeoutMs : 120000
  return spec.interactive ? Math.min(base, 10000) : base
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
      definition = makeDefinition(spec, executor, effective)
      definitions.set(spec.name, definition)
    }
    return definition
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

  const namesWithDescriptions = (names) => names.map((name) => `- ${name} — ${firstLine(byName.get(name).description)}`)

  const search = (query, category) => {
    const q = query.trim().toLowerCase()
    const cat = category.trim().toLowerCase()
    const scored = []
    for (const spec of byName.values()) {
      const name = spec.name.toLowerCase()
      const cats = categoriesOf(spec)
      if (cat.length > 0 && !cats.some((c) => c === cat || c.includes(cat) || cat.includes(c))) continue
      let score = 0
      if (q.length > 0) {
        if (name === q || ALIASES[q] === spec.name) score = 100
        else if (name.startsWith(q)) score = 80
        else if (name.includes(q)) score = 65
        if (score === 0) {
          if (cats.some((c) => c === q)) score = 55
          else if (cats.some((c) => c.includes(q) || q.includes(c))) score = 40
          else if (String(spec.description ?? '').toLowerCase().includes(q)) score = 30
        }
        if (score === 0) continue
      } else score = 10
      scored.push([score, spec.name])
    }
    scored.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]))
    return scored.map(([, name]) => name)
  }

  const categoryIndex = () => {
    const stats = new Map()
    for (const spec of byName.values()) {
      for (const cat of categoriesOf(spec)) {
        let item = stats.get(cat)
        if (item === undefined) { item = { count: 0, examples: [] }; stats.set(cat, item) }
        item.count++
        if (item.examples.length < 8) item.examples.push(spec.name)
      }
    }
    return [...stats.entries()].sort((a, b) => b[1].count - a[1].count)
  }

  const tool = {
    name: 'ctf_cli',
    description: [
      'Stable entry for every CTF CLI tool (353 specs). All tools are available from the first step; there is no activation step and no cap on which/how many tools you may call.',
      'Use action:"run" with {"tool":"<name>","args":{...}} to run one. If unsure of a tool\'s fields, first call action:"schema" with {"tool":"<name>"}; it returns the exact parameters JSON Schema.',
      'Use action:"search" with {"query":"..."} (or {"category":"reverse"}) to find names; no arguments lists categories. For lean/standard tools args is {"argv":[...]} with an optional timeoutMs where supported.',
      'Prefer this entry over bash for any tool it covers; structured args are passed as argv without shell parsing, the configured distro is pinned, and results include summary/facts/artifact when available. bash remains for glue/composition.',
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['run', 'schema', 'search'],
          description: 'run a CLI tool (default when tool is present), get a tool\'s parameter schema, or search the inventory.',
        },
        tool: {
          type: 'string',
          description: 'Exact CLI tool name for action "run" or "schema" (e.g. "objdump", "nmap", "ffuf"). r2 is accepted as an alias for radare2.',
        },
        args: {
          type: 'object',
          additionalProperties: true,
          description: 'Structured parameters for action "run" (from action "schema"; e.g. {"file":"/bin/true","mode":"headers"}). For argv-only tools use {"argv":[...]}.',
        },
        query: {
          type: 'string',
          description: 'Search text for action "search" (name, category or description).',
        },
        category: {
          type: 'string',
          description: 'Optional category filter for action "search" (reverse, pwn, web, crypto, forensic, misc, android, stego, binary, sandbox).',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    timeoutMs: 1800000,
    async execute(input, exec) {
      const a = input && typeof input === 'object' ? input : {}
      const action = a.action ?? (typeof a.tool === 'string' && a.tool.trim().length > 0 ? 'run' : 'search')

      if (action === 'search') {
        const query = typeof a.query === 'string' ? a.query : ''
        const category = typeof a.category === 'string' ? a.category : ''
        if (query.trim().length === 0 && category.trim().length === 0) {
          const lines = [`CTF CLI inventory: ${byName.size} tools; every one is callable through this tool with action "run". Call action "search" with query/category, or action "schema" with a name. Categories:`]
          for (const [cat, item] of categoryIndex().slice(0, 24)) lines.push(`- ${cat} (${item.count}): ${item.examples.join(', ')}`)
          return { text: lines.join('\n') }
        }
        const matches = search(query, category)
        if (matches.length === 0) return { text: `No CLI tools matched query "${query}"${category ? ` category "${category}"` : ''}. Call with no arguments for the category index.` }
        // No truncation: search is inventory navigation, not an availability gate.
        return { text: `Matches (${matches.length}):\n${namesWithDescriptions(matches).join('\n')}\nUse action "schema" for parameters, then action "run".` }
      }

      const name = resolveExact(a.tool)
      if (name === undefined) {
        return { text: `Unknown CLI tool ${JSON.stringify(a.tool ?? null)}. Call with action "search" and a query, or action "schema" with an exact name.` }
      }
      const spec = byName.get(name)
      const definition = definitionFor(spec)

      if (action === 'schema') {
        const lines = [
          `${name} — ${spec.description}`,
          'Parameters JSON Schema:',
          JSON.stringify(definition.parameters, null, 2),
          `Run: ctf_cli {"action":"run","tool":${JSON.stringify(name)},"args":{...}}`,
        ]
        return { text: lines.join('\n') }
      }

      if (action !== 'run') return { text: `Unknown action ${JSON.stringify(action)}. Use "run", "schema", or "search".` }

      const toolArgs = a.args && typeof a.args === 'object' && !Array.isArray(a.args) ? a.args : {}
      const timeoutMs = declaredTimeout(spec)
      const controller = new AbortController()
      let timedOut = false
      const onAbort = () => controller.abort(exec?.signal?.reason)
      if (exec?.signal) {
        if (exec.signal.aborted) onAbort()
        else exec.signal.addEventListener('abort', onAbort, { once: true })
      }
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(new Error('timeout'))
      }, timeoutMs)
      timer.unref?.()
      try {
        const innerExec = { ...(exec ?? {}), signal: controller.signal }
        const value = await definition.execute(toolArgs, innerExec)
        const blocks = typeof definition.output?.render === 'function'
          ? definition.output.render(toolArgs, value)
          : [{ type: 'text', text: JSON.stringify(value) }]
        const body = blocks.map((b) => (typeof b?.text === 'string' ? b.text : '')).filter((x) => x.length > 0).join('\n')
        return { text: timedOut ? `${name}: timed out after ${timeoutMs}ms\n${body}` : body }
      } catch (error) {
        const reason = timedOut ? `timed out after ${timeoutMs}ms` : String(error?.message ?? error)
        return { text: `${name} failed before completion: ${reason}\nCall action "schema" with tool ${JSON.stringify(name)} to check the arguments.` }
      } finally {
        clearTimeout(timer)
        if (exec?.signal) exec.signal.removeEventListener?.('abort', onAbort)
      }
    },
  }

  const register = () => ctx.tools.register(tool)
  return typeof ctx.effect === 'function' ? ctx.effect(register) : register()
}
