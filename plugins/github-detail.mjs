/**
 * Bridge missing from DSH 0.4.0-rc.1: its native installed detail page renders
 * update actions only for registry packages, while pluginMarket marks newer
 * Git-index versions as `update: true` for the Discover tab only. This Host
 * part exposes that already-native decision to the package's own Client half;
 * the apply path is still pluginManager.updateBundle with all native checks.
 */
export const name = 'ctf-mode-github-detail'
export const inject = ['webServer', 'pluginManager']

const TARGET = 'dsh-ctf-mode'
const STATUS = '/__ctf-mode-github-update/status'
const APPLY = '/__ctf-mode-github-update/apply'
const DEFAULT_INDEX = 'https://raw.githubusercontent.com/gqm215/dsh-CTF-mode/main/index.json'

function send(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

async function jsonBody(req) {
  const parts = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw new Error('request body too large')
    parts.push(chunk)
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')
}

function text(error) {
  return String(error?.message ?? error).slice(0, 1200)
}

export function apply(ctx, config = {}) {
  const indexUrl = config.indexUrl ?? DEFAULT_INDEX
  let busy = false

  async function status() {
    const bundle = (await ctx.pluginManager.listBundles({ names: [TARGET] })).find(item => item.name === TARGET)
    if (!bundle) return { applicable: false, reason: 'not-installed' }
    // Registry installs already get DSH's own update button in this place.
    if (bundle.update !== 'git') return { applicable: false, installedVersion: bundle.version ?? null, mode: bundle.update ?? null }
    const market = ctx.get('pluginMarket')
    if (!market) return { applicable: true, available: false, installedVersion: bundle.version ?? null, reason: 'plugin-market-unavailable' }
    let entry
    try { entry = await market.entry(indexUrl, TARGET) } catch (error) { return { applicable: true, available: false, installedVersion: bundle.version ?? null, error: text(error) } }
    if (!entry) return { applicable: true, available: false, installedVersion: bundle.version ?? null, reason: 'not-in-index' }
    // Compatibility is decided by the native market annotator. `update` means
    // the entry pins a newer commit in the same repository/directory.
    const target = entry.versions.find(version => version.update === true && (version.compatibility?.compatible === true || version.compatibility?.exempted === true))
    return {
      applicable: true,
      available: target !== undefined,
      installedVersion: entry.installation?.installedVersion ?? bundle.version ?? null,
      ...(target === undefined ? {} : { version: target.version, spec: target.install.spec }),
    }
  }

  async function update(request) {
    if (busy) throw new Error('已有 CTF Mode 更新正在进行')
    busy = true
    try {
      const current = await status()
      if (!current.applicable || !current.available) throw new Error('当前没有可用的原生 Git 更新')
      if (request.version !== current.version || request.spec !== current.spec) throw new Error('更新目标已变化，请重试')
      const result = await ctx.pluginManager.updateBundle(TARGET, current.version, { spec: current.spec })
      const changed = result.step === 'install' && result.result?.error === undefined
        && ['applied', 'restart-required'].includes(result.result?.application)
      return {
        ok: changed, from: current.installedVersion, to: current.version,
        application: result.result?.application ?? null,
        ...(changed ? {} : { error: text(result.result?.error?.diagnostic ?? result.result?.error ?? result.step) }),
      }
    } finally {
      busy = false
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: STATUS, auth: 'required',
    handler: async (_req, res) => {
      try { send(res, 200, await status()) } catch (error) { send(res, 500, { applicable: false, error: text(error) }) }
    },
  }), 'ctf-mode-github-detail: status')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: APPLY, auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' })
      try { send(res, 200, await update(await jsonBody(req))) } catch (error) { send(res, 409, { ok: false, error: text(error) }) }
    },
  }), 'ctf-mode-github-detail: apply')
}
