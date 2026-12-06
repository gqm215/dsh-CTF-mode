/** ToolDefinition wrapper for the beta contract. */

import { common } from './spec.mjs'
import { surface } from './schema.mjs'

const DEFAULT_WSL_PATH = '/home/godfather/CTF_Lab/Toolchain/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
import { makeResult, writeArtifact } from './result.mjs'
import { recordTelemetry } from './telemetry.mjs'

const DEFAULT_MAX_RAW = 8192
const INTERACTIVE_TIMEOUT_MS = 10000

function declaredTimeout(spec) {
  const base = Number.isSafeInteger(spec.timeoutMs) && spec.timeoutMs > 0 ? spec.timeoutMs : 120000
  return spec.interactive ? Math.min(base, INTERACTIVE_TIMEOUT_MS) : base
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    raw: { type: 'string' },
    facts: { type: 'object', additionalProperties: true },
    artifact: { type: 'string' },
    sandbox: { type: 'string' },
    sandboxMode: { type: 'string' },
    sandboxError: { type: 'string' },
    exitCode: { type: 'integer' },
  },
  required: ['summary', 'raw'],
}

function renderResult(value) {
  const lines = [value.summary]
  if (value.facts) lines.push('FACTS ' + JSON.stringify(value.facts))
  if (value.sandbox && value.sandbox !== 'none') lines.push('SANDBOX ' + value.sandbox + (value.sandboxMode ? ` (${value.sandboxMode})` : ''))
  else if (value.sandboxMode) lines.push('SANDBOX none (' + value.sandboxMode + ')')
  if (value.sandboxError) lines.push('SANDBOX-ERROR ' + value.sandboxError)
  if (value.artifact) lines.push('ARTIFACT ' + value.artifact)
  if (value.raw) {
    lines.push('')
    lines.push(value.raw)
  }
  return lines.join('\n')
}

export function makeDefinition(spec, executor, config = {}) {
  const view = surface(spec)
  const parameters = view.shape === 'rich'
    ? { ...common, ...view.parameters }
    : { ...view.parameters }

  return {
    name: spec.name,
    description: view.description,
    parameters: {
      type: 'object',
      properties: parameters,
      additionalProperties: false,
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderResult(value) }],
    },
    timeoutMs: declaredTimeout(spec),
    async execute(args, exec) {
      const startedAt = Date.now()
      const input = args && typeof args === 'object' ? args : {}
      const built = spec.build(input, { config })
      const cwd = typeof input.workdir === 'string' && input.workdir.length > 0
        ? input.workdir
        : exec?.agent?.session?.header?.cwd
      const timeoutMs = Number.isSafeInteger(input.timeoutMs) && input.timeoutMs > 0
        ? Math.min(input.timeoutMs, declaredTimeout(spec))
        : declaredTimeout(spec)
      const env = spec.env ?? (spec.side === 'wsl'
        ? { PATH: config.wslPath ?? DEFAULT_WSL_PATH }
        : undefined)
      const outcome = await executor.run({
        spec: {
          side: spec.side,
          launcher: spec.launcher,
          binary: built.binary ?? spec.binary,
          script: spec.script,
          distro: spec.distro,
        },
        argv: built.argv,
        cwd,
        env,
        timeoutMs,
        signal: exec?.signal,
        agent: exec?.agent,
        stdin: typeof input.stdin === 'string' ? input.stdin : undefined,
      })
      const facts = view.facts && typeof spec.facts === 'function' ? spec.facts(outcome.stdout, input) : null
      let summaryText = typeof spec.summary === 'function' ? spec.summary(facts, input, outcome) : null
      // Turn the raw env failure into something the model can act on.
      const envMissing = outcome.exitCode === 127 ? /env: '([^']+)': No such file/.exec(outcome.stderr) : null
      if (!summaryText && envMissing) {
        summaryText = `${spec.name}: binary not found in ${spec.distro ?? config.distro ?? 'the WSL distro'} (env cannot exec '${envMissing[1]}'); check the toolchain path or the spec distro`
      }
      if (!summaryText && outcome.timedOut && spec.interactive) {
        summaryText = `${spec.name}: interactive tool did not exit within ${timeoutMs}ms`
      }
      if (!summaryText && outcome.exitCode === null && outcome.timedOut) {
        summaryText = `${spec.name}: timed out after ${timeoutMs}ms`
      }
      if (!summaryText && /^spawn failed/.test(outcome.stderr)) {
        summaryText = `${spec.name}: could not start (${outcome.stderr.split('\n')[0].slice(0, 160)})`
      }
      const body = [outcome.stdout, outcome.stderr].filter((part) => part.length > 0).join('\n')
      const maxRaw = Number.isSafeInteger(spec.maxRaw) && spec.maxRaw > 0
        ? spec.maxRaw
        : Number.isSafeInteger(config.maxRaw) && config.maxRaw > 0 ? config.maxRaw : DEFAULT_MAX_RAW
      // Lean tools do not pay a disk write unless the raw view is truncated.
      const artifact = body.length > 0 && (view.artifactWhenShort || body.length > maxRaw)
        ? writeArtifact(body)
        : null
      recordTelemetry({
        tool: spec.name,
        argv: built.argv ?? [],
        distro: spec.distro,
        ms: Date.now() - startedAt,
        outcome,
        config,
      })
      return makeResult({
        summaryText,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut,
        sandbox: outcome.sandbox,
        sandboxMode: outcome.sandboxMode,
        sandboxError: outcome.sandboxError,
        facts,
        artifact,
        maxRaw,
      })
    },
  }
}
