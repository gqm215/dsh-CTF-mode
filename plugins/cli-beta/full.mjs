/** Full inventory: curated Tier A + generated Tier B, deduped by name. */

import { betaSpecs } from './spec.mjs'
import { wslSpecs } from '../cli-layer/manifest.mjs'
import { winSpecs } from '../cli-layer/manifest-win.mjs'
import { tierB as generatedTierB } from './manifest-full.mjs'

const genericBuild = (spec) => (args) => ({
  binary: spec.binary,
  argv: Array.isArray(args.argv) ? args.argv : [],
})

const tierBSpecs = generatedTierB.map((spec) => ({
  ...spec,
  distro: 'kali-linux',
  params: {},
  timeoutMs: 60000,
  build: genericBuild(spec),
}))

const tierA = [
  ...betaSpecs.map((spec) => ({ ...spec, distro: 'Ubuntu-26.04' })),
  ...wslSpecs.map((spec) => ({ ...spec, launcher: spec.launcher ?? 'direct', distro: 'Ubuntu-26.04' })),
  ...winSpecs.map((spec) => ({ ...spec, launcher: spec.launcher ?? 'direct' })),
].filter((spec) => !['cuobjdump', 'nvdisasm', 'ptxas'].includes(spec.name))

const byName = new Map()
for (const spec of [...tierA, ...tierBSpecs]) {
  if (!byName.has(spec.name)) byName.set(spec.name, spec)
}

export const fullSpecs = [...byName.values()]
export const fullStats = {
  tierA: tierA.length,
  tierB: tierBSpecs.length,
  merged: fullSpecs.length,
  bySide: fullSpecs.reduce((acc, spec) => {
    acc[spec.side] = (acc[spec.side] ?? 0) + 1
    return acc
  }, {}),
  byLauncher: fullSpecs.reduce((acc, spec) => {
    const key = spec.launcher ?? 'direct'
    acc[key] = (acc[key] ?? 0) + 1
    return acc
  }, {}),
}
