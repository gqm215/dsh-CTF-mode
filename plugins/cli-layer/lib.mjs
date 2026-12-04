/** Path and argument helpers shared by the cli-layer plugin. */

/** True for a Windows drive path such as D:\x or D:/x. */
export function isWindowsPath(p) {
  return typeof p === 'string' && /^[a-zA-Z]:[\\/]/.test(p)
}

/** Translate D:\x -> /mnt/d/x; leave POSIX and relative paths untouched. */
export function toPosix(p) {
  if (!isWindowsPath(p)) return p
  const m = /^([a-zA-Z]):[\\/](.*)$/.exec(p)
  if (!m) return p
  return '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/')
}

/** Translate only values that are declared path fields. */
export function pathValue(p) {
  return typeof p === 'string' ? toPosix(p) : p
}

/** Validate and flatten an env object into NAME=VALUE argv elements. */
export function envPairs(env) {
  if (env === undefined || env === null) return []
  if (typeof env !== 'object' || Array.isArray(env)) {
    throw new Error('env must be an object of NAME: value')
  }
  const out = []
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`invalid environment variable name: ${key}`)
    }
    out.push(`${key}=${String(value)}`)
  }
  return out
}

/** Assert a string-array escape hatch. */
export function stringArray(value, name) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new Error(`${name} must be an array of strings`)
  }
  return value
}

/** Resolve a path field against a known home directory (~/... only). */
export function expandHome(p, home) {
  if (typeof p !== 'string' || typeof home !== 'string') return p
  if (p === '~') return home
  if (p.startsWith('~/')) return home + p.slice(1)
  return p
}

/** Common JSON-schema params every CLI tool accepts. */
export function commonParams({ extra = true, argv = true } = {}) {
  const properties = {
    workdir: {
      type: 'string',
      description: 'Optional working directory (Windows path or POSIX path); defaults to the session cwd.',
    },
    timeoutMs: {
      type: 'integer',
      description: 'Optional per-call timeout in milliseconds.',
    },
  }
  if (extra) {
    properties.extraArgs = {
      type: 'array',
      items: { type: 'string' },
      description: 'Extra argv elements appended after the structured flags.',
    }
  }
  if (argv) {
    properties.argv = {
      type: 'array',
      items: { type: 'string' },
      description: 'Full argv override after the binary; when set, structured fields are ignored.',
    }
  }
  return properties
}
