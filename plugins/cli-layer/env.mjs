/** Resolve the WSL toolchain PATH once, without hardcoding the home directory. */

export function createEnvResolver({ runner, config }) {
  let cached
  return async function envFor(spec) {
    if (spec.side !== 'wsl') return spec.env
    if (config?.injectPath === false) return spec.env
    if (!cached) {
      cached = (async () => {
        try {
          const result = await runner.run({
            side: 'wsl',
            binary: '/usr/bin/printenv',
            argv: ['HOME'],
            cwd: process.cwd(),
            timeoutMs: 15000,
          })
          const home = result.text.trim()
          if (!home.startsWith('/')) return undefined
          return {
            PATH: `${home}/CTF_Lab/Toolchain/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
          }
        } catch {
          return undefined
        }
      })()
    }
    const base = await cached
    return { ...(base ?? {}), ...(spec.env ?? {}) }
  }
}
