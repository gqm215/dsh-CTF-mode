#!/usr/bin/env node
/**
 * Build the native DSH plugin index for dsh-ctf-mode from version tags.
 *
 * DSH's Discover tab reads format-1 indexes. Its native updater can replace a
 * Git-commit install only when the index lists a newer version whose `source`
 * pins a commit in the same repository. Run this after pushing a release tag,
 * then commit the refreshed index.json to main.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = 'https://github.com/gqm215/dsh-CTF-mode'
const packageName = 'dsh-ctf-mode'
const minimumVersion = [1, 3, 0]
const output = process.argv[2] ? resolve(process.cwd(), process.argv[2]) : join(root, 'index.json')

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function versionOf(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)
  return match ? match.slice(1).map(Number) : null
}

function atLeastMinimum(tag) {
  const parts = versionOf(tag)
  if (!parts) return false
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] !== minimumVersion[i]) return parts[i] > minimumVersion[i]
  }
  return true
}

const versions = []
for (const tag of git('tag', '--list', 'v*').split(/\r?\n/).filter(Boolean)) {
  if (!atLeastMinimum(tag)) continue
  const version = tag.slice(1)
  const commit = git('rev-parse', `${tag}^{commit}`)
  let manifest
  try {
    manifest = JSON.parse(git('show', `${commit}:package.json`))
  } catch {
    throw new Error(`${tag} (${commit}) has no readable package.json`)
  }
  if (manifest.name !== packageName || manifest.version !== version) {
    throw new Error(`${tag} points to ${manifest.name}@${manifest.version}; expected ${packageName}@${version}`)
  }
  const engines = typeof manifest.engines?.dsh === 'string' ? { dsh: manifest.engines.dsh } : undefined
  versions.push({
    version,
    publishTimestamp: Number(git('log', '-1', '--format=%ct', commit)),
    source: { type: 'git', url: repository, commit },
    ...(engines === undefined ? {} : { engines }),
  })
}
if (versions.length === 0) throw new Error('no release tags found')
versions.sort((a, b) => {
  const pa = versionOf(`v${a.version}`)
  const pb = versionOf(`v${b.version}`)
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pb[i] - pa[i]
  return 0
})

const index = {
  format: 1,
  title: { en: 'gqm215 DSH plugins', zh: 'gqm215 DSH 插件' },
  description: {
    en: 'Native DSH plugin releases published from gqm215 repositories.',
    zh: '由 gqm215 仓库发布的 DSH 原生插件版本索引。',
  },
  plugins: [
    {
      name: packageName,
      title: { en: 'CTF Mode', zh: 'CTF 模式' },
      description: {
        en: 'A CTF solving preset with resident skills, scoped WSL bash, structured tool results, and a collaboration control plane.',
        zh: '面向 CTF 解题的 DSH 预设：常驻技能、作用域 WSL bash、结构化工具结果与协作控制面。',
      },
      icon: 'https://raw.githubusercontent.com/gqm215/dsh-CTF-mode/main/icon.svg',
      author: 'gqm215',
      homepage: `${repository}#readme`,
      repository: { url: repository },
      versions,
    },
  ],
}
writeFileSync(output, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
console.log(`wrote ${output}: ${versions.map(item => item.version).join(', ')}`)
