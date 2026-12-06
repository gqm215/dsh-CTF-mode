/** `batch`: several argv-only tool calls inside one WSL invocation.
 *
 * The win is process startup: 20 separate calls cost ~4.5s, 20 commands inside
 * one `wsl.exe` cost ~0.24s (measured). Commands are sent as JSON on stdin and
 * executed by a constant Python helper, so model text never reaches a shell.
 *
 * Registered only when the row sets `batch: true`; the inventory stays 353.
 */

export const BATCH_NAME = 'batch'

const RUNNER = [
  'import json,sys,subprocess',
  'data=json.load(sys.stdin)',
  'out=[]',
  'for c in data:',
  '    try:',
  '        r=subprocess.run(c["argv"],capture_output=True,text=True,timeout=int(c.get("timeout",120)))',
  '        out.append({"i":c["i"],"exit":r.returncode,"stdout":r.stdout[-6000:],"stderr":r.stderr[-2000:]})',
  '    except Exception as e:',
  '        out.append({"i":c["i"],"exit":None,"stdout":"","stderr":str(e)[:500]})',
  'print(json.dumps({"results":out}))',
].join('\n')

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    raw: { type: 'string' },
    facts: { type: 'object', additionalProperties: true },
    artifact: { type: 'string' },
    exitCode: { type: 'integer' },
  },
  required: ['summary', 'raw'],
}

function binaryOf(spec, config) {
  try {
    return spec.build({ argv: [] }, { config })?.binary ?? spec.binary ?? null
  } catch {
    return spec.binary ?? null
  }
}

export function makeBatchDefinition({ resolve, executor, config = {} }) {
  return {
    name: BATCH_NAME,
    description: [
      'Run up to 20 argv-only tool calls inside one WSL invocation (no shell).',
      'Each command: {"tool": "<registered name>", "argv": ["..."]}. Results come back in input order.',
      'Use it for recon pipelines where 20 separate calls would pay 20 process startups.',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        commands: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              tool: { type: 'string', description: 'Registered tool name (e.g. ffuf, strings).' },
              argv: { type: 'array', items: { type: 'string' }, description: 'argv after the binary.' },
            },
            required: ['tool', 'argv'],
          },
          description: 'Commands in order; grouped by distro internally.',
        },
        timeoutMs: { type: 'integer', description: 'Overall timeout for the batch.' },
      },
      required: ['commands'],
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: [value.summary, '', value.raw].join('\n') }],
    },
    timeoutMs: 600000,
    async execute(args, exec) {
      const commands = Array.isArray(args?.commands) ? args.commands : []
      if (commands.length === 0) throw new Error('batch: "commands" must not be empty')
      const groups = new Map()
      const results = new Array(commands.length)
      for (const [index, command] of commands.entries()) {
        const spec = resolve(command.tool)
        if (!spec) {
          results[index] = { tool: command.tool, exit: null, stdout: '', stderr: `batch: unknown tool "${command.tool}"` }
          continue
        }
        const distro = spec.distro ?? config.distro ?? 'kali-linux'
        const binary = binaryOf(spec, config)
        if (!binary) {
          results[index] = { tool: command.tool, exit: null, stdout: '', stderr: 'batch: no binary resolved' }
          continue
        }
        if (!groups.has(distro)) groups.set(distro, [])
        groups.get(distro).push({ index, tool: command.tool, argv: [binary, ...(Array.isArray(command.argv) ? command.argv : [])] })
      }

      const startedAt = Date.now()
      for (const [distro, items] of groups) {
        const payload = JSON.stringify(items.map((item, order) => ({ i: order, argv: item.argv })))
        const outcome = await executor.run({
          spec: { side: 'wsl', launcher: 'direct', binary: '/usr/bin/python3', distro },
          argv: ['-c', RUNNER],
          cwd: exec?.agent?.session?.header?.cwd,
          stdin: payload,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 600000,
          signal: exec?.signal,
          agent: exec?.agent,
        })
        let parsed = null
        try {
          parsed = JSON.parse(outcome.stdout)
        } catch {
          parsed = null
        }
        if (!parsed || !Array.isArray(parsed.results)) {
          const message = outcome.stderr || outcome.stdout || 'batch runner returned no JSON'
          for (const item of items) results[item.index] = { tool: item.tool, exit: null, stdout: '', stderr: message.slice(0, 500) }
          continue
        }
        for (const row of parsed.results) {
          const item = items[row.i]
          if (!item) continue
          results[item.index] = { tool: item.tool, exit: row.exit, stdout: row.stdout, stderr: row.stderr }
        }
      }

      const ok = results.filter((row) => row.exit === 0).length
      const failed = results.length - ok
      const body = results.map((row) => `== ${row.tool} exit=${row.exit} ==\n${row.stdout}${row.stderr ? `\n[stderr] ${row.stderr}` : ''}`).join('\n')
      return {
        summary: `batch: ${ok}/${results.length} ok in ${Date.now() - startedAt}ms`,
        raw: body.slice(0, 16384),
        facts: { ok, failed, results: results.map((row) => ({ tool: row.tool, exit: row.exit, bytes: row.stdout.length })) },
      }
    },
  }
}
