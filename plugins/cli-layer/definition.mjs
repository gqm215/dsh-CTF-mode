/** Turn a manifest spec into a DSH ToolDefinition. */

import { commonParams, stringArray } from './lib.mjs'

export function makeDefinition(spec, runner, config, envFor, broker) {
  const properties = { ...commonParams(), ...spec.params }
  return {
    name: spec.name,
    description: spec.description,
    parameters: {
      type: 'object',
      properties,
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    timeoutMs: Number.isSafeInteger(spec.timeoutMs) && spec.timeoutMs > 0 ? spec.timeoutMs : 120000,
    presentCall(args) {
      return {
        card: 'terminal',
        title: spec.name,
        description: describeCall(spec, args),
        cwd: typeof args?.workdir === 'string' ? args.workdir : undefined,
      }
    },
    async execute(args, exec) {
      const input = args && typeof args === 'object' ? args : {}
      const effective = {
        ...input,
        argv: stringArray(input.argv, 'argv'),
        extraArgs: stringArray(input.extraArgs, 'extraArgs'),
      }
      const built = spec.build(effective, { config })
      if (!built || typeof built.binary !== 'string' || !Array.isArray(built.argv)) {
        throw new Error(`${spec.name}: builder returned an invalid {binary, argv}`)
      }
      const cwd = typeof input.workdir === 'string' && input.workdir.length > 0
        ? input.workdir
        : exec?.agent?.session?.header?.cwd
      const timeoutMs = Number.isSafeInteger(input.timeoutMs) && input.timeoutMs > 0
        ? Math.min(input.timeoutMs, spec.timeoutMs ?? 900000)
        : spec.timeoutMs
      const baseEnv = typeof envFor === 'function' ? await envFor(spec) : spec.env
      const env = { ...(baseEnv ?? {}), ...(input.env ?? {}) }
      const result = await runner.run({
        side: spec.side,
        binary: built.binary,
        argv: built.argv,
        cwd,
        env,
        timeoutMs,
        maxOutputBytes: config?.maxOutputBytes,
        signal: exec?.signal,
        broker,
        exec,
      })
      return { text: result.text }
    },
  }
}

function describeCall(spec, args) {
  if (!args || typeof args !== 'object') return spec.name
  for (const key of spec.pathFields ?? []) {
    if (typeof args[key] === 'string') return `${spec.name} ${args[key]}`
  }
  return spec.name
}
