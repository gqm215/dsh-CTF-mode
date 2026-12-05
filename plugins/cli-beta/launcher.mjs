/** Launcher builders: model args -> host argv. The launcher is an implementation
 * choice; the invariant is that model text only ever becomes argv elements. */

import { envPairs, isWindowsPath, toPosix } from '../cli-layer/lib.mjs'

export const DEFAULT_WSL = 'C:\\Windows\\System32\\wsl.exe'
export const DEFAULT_PWSH = 'C:\\Users\\Geqim\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe'

/**
 * @param {{side:string, launcher:string, binary?:string, script?:string, argv:string[]}} spec
 * @param {{cwd?:string, env?:object, config?:object}} options
 */
export function buildLaunch(spec, { cwd, env, config = {} } = {}) {
  const wslExe = typeof config.wslExe === 'string' && config.wslExe.length > 0 ? config.wslExe : DEFAULT_WSL
  const pwsh = typeof config.pwshExe === 'string' && config.pwshExe.length > 0 ? config.pwshExe : DEFAULT_PWSH
  const distro = spec.distro ?? config.distro
  const workdir = typeof cwd === 'string' && cwd.length > 0 ? cwd : process.cwd()
  const launcher = spec.launcher ?? 'direct'
  const argv = spec.argv ?? []

  if (launcher === 'fixed-pwsh') {
    if (typeof spec.script !== 'string') throw new Error('fixed-pwsh requires script')
    return { argv: [pwsh, '-NoProfile', '-File', spec.script, ...argv], cwd: workdir }
  }

  if (launcher === 'fixed-sh' || launcher === 'python') {
    if (typeof spec.script !== 'string') throw new Error(`${launcher} requires script`)
    const prefix = launcher === 'python' ? ['/usr/bin/env', 'python3', spec.script] : ['/bin/sh', spec.script]
    return {
      argv: [
        wslExe,
        ...(distro ? ['-d', distro] : []),
        '--cd', toPosix(workdir),
        '-e', ...prefix, ...argv,
      ],
      cwd: isWindowsPath(workdir) ? workdir : process.cwd(),
    }
  }

  if (launcher !== 'direct') throw new Error(`unknown launcher: ${launcher}`)

  if (spec.side === 'wsl') {
    return {
      argv: [
        wslExe,
        ...(distro ? ['-d', distro] : []),
        '--cd', toPosix(workdir),
        '-e', '/usr/bin/env',
        ...envPairs(env),
        spec.binary,
        ...argv,
      ],
      cwd: isWindowsPath(workdir) ? workdir : process.cwd(),
    }
  }

  return { argv: [spec.binary, ...argv], cwd: workdir }
}
