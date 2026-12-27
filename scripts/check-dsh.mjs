import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, matchesGlob, relative } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import remarkParse from 'remark-parse'
import semver from 'semver'
import { unified } from 'unified'
import { parse } from 'yaml'
import { discoverBundles, packageName } from './dependency-policy.mjs'
import { readBaseline, version } from './dsh-baseline.mjs'
import { readMaintenance } from './maintenance.mjs'
import { readPolicy, upstreamPolicy } from './dsh-policy.mjs'
import { checkSections, hostImports } from './host-imports.mjs'
import { plugins } from './patch-plugins.mjs'

const usage = 'pnpm check:dsh [--target | --tag dsh-v<version>] [--bundle <name>] [--dsh-repo <path>]'
const markdown = unified().use(remarkParse)
const upstream = name => /^@deepseek-ai\/(?:dsh|cordis)(?:-|$)/u.test(name)
const errors = new Set()

// Read only committed workspace manifests, in one batch per revision.
function snapshot(repo, tag) {
  const git = (args, input) => execFileSync('git', ['--no-lazy-fetch', '-C', repo, ...args],
    { input, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 })
  const commit = git(['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}']).toString().trim()
  const paths = new Set(git(['ls-tree', '-rzt', '--name-only', commit]).toString().split('\0'))
  const { packages } = parse(git(['show', commit + ':pnpm-workspace.yaml']).toString())
  const manifests = [...paths].filter(path => path.endsWith('/package.json')
    && packages.some(pattern => matchesGlob(dirname(path), pattern)))
  const bytes = git(['cat-file', '--batch'], manifests.map(path => commit + ':' + path + '\n').join(''))
  const versions = new Map()
  let offset = 0
  for (const path of manifests) {
    const end = bytes.indexOf(10, offset)
    const size = Number(bytes.toString('utf8', offset, end).split(' ')[2])
    if (!Number.isInteger(size)) throw new Error('cannot read ' + path)
    const { name, version } = JSON.parse(bytes.toString('utf8', end + 1, end + 1 + size))
    versions.set(name, version)
    offset = end + size + 2
  }
  return { commit, paths, versions }
}

function inspect({ dir, manifest }, tag, { paths, versions }, fail, checkDocs) {
  const checkRange = (label, value, range) => {
    if (!semver.satisfies(value, range, { includePrerelease: true })) fail(label + ': ' + value + ' outside ' + range)
  }
  checkRange('engines.dsh', tag.slice(5), manifest.engines.dsh)
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (!upstream(name)) continue
      if (!versions.has(name)) fail(field + ': missing ' + name)
      else checkRange(field + '.' + name, versions.get(name), range)
    }
  }
  for (const file of [manifest.dsh.bundle.patch].flat()) {
    const rows = parse(readFileSync(join(dir, file), 'utf8'), { logLevel: 'error' })
    for (const spec of plugins(rows)) {
      const name = packageName(spec)
      if (name && upstream(name) && !versions.has(name)) fail(file + ': missing ' + name)
    }
  }
  function visit(node) {
    if (node.type === 'inlineCode') {
      const value = node.value.replace(/^\.\//u, '').replace(/:\d+(?::\d+)?$/u, '').replace(/\/+$/u, '')
      if (/^(packages|apps|scripts|vendor)\//u.test(value) && !paths.has(value)) {
        fail('reference.md: missing ' + node.value)
      }
    }
    node.children?.forEach(visit)
  }
  if (checkDocs) visit(markdown.parse(readFileSync(join(dir, 'reference.md'), 'utf8')))
}

function main() {
  const { values } = parseArgs({ options: {
    target: { type: 'boolean' }, tag: { type: 'string' }, bundle: { type: 'string' },
    'dsh-repo': { type: 'string', default: join(homedir(), 'repos/deepseek-harness') },
    help: { type: 'boolean' },
  } })
  if (values.help) return console.log(usage)
  if (values.tag !== undefined) {
    if (values.target || !values.tag.startsWith('dsh-v')) throw new Error(usage)
    version(values.tag.slice(5), '--tag')
  }
  const tags = new Map()
  const { reference } = readBaseline(tags)
  const bundles = discoverBundles('.').filter(({ manifest, path }) => values.bundle === undefined
    || [manifest.name, manifest.name.split('/').at(-1), path].includes(relative('.', values.bundle)))
  if (values.bundle !== undefined && bundles.length !== 1) throw new Error('Unknown or ambiguous bundle: ' + values.bundle)
  const records = readMaintenance(bundles, tags)
  const snapshots = new Map()
  function load(tag) {
    if (snapshots.has(tag)) return snapshots.get(tag)
    try {
      const source = snapshot(values['dsh-repo'], tag)
      const known = tags.get(tag)
      const conflict = known && known.commit !== source.commit
      if (conflict) errors.add(`${tag}: ${source.commit} conflicts with ${known.file} (${known.commit})`)
      source.policy = upstreamPolicy(values['dsh-repo'], tag, source.commit)
      snapshots.set(tag, source)
      if (known && !conflict && !isDeepStrictEqual(readPolicy('.', { tag, commit: known.commit }), source.policy)) {
        errors.add(tag + ': policy differs from upstream. Run pnpm sync:dsh-policy')
      }
    } catch (error) {
      errors.add(`${tag}: ${error.message}`)
      if (!snapshots.has(tag)) snapshots.set(tag, null)
    }
    return snapshots.get(tag)
  }
  // The development baseline can be newer than every bundle.
  const target = values.tag ?? (values.target ? reference.tag : undefined)
  if (values.bundle === undefined) load(target ?? reference.tag)
  let deprecated = 0
  let count = 0
  let skipped = 0
  for (const bundle of bundles) {
    const data = records.get(bundle.manifest.name)
    if (target && values.bundle === undefined && data.status === 'deprecated') {
      deprecated++
      continue
    }
    const tag = target ?? data.dsh.reference.tag
    const source = load(tag)
    if (!source) {
      skipped++
      continue
    }
    count++
    const fail = message => errors.add(`${bundle.path} [${tag}]: ${message}`)
    try {
      inspect(bundle, tag, source, fail, data.status === 'active')
      const imports = hostImports(bundle, source.policy, fail)
      checkSections(bundle.manifest, imports, fail)
    } catch (error) {
      fail(error.message)
    }
  }
  for (const message of errors) console.error(message)
  if (deprecated) console.error(`Skipped ${deprecated} deprecated bundle${deprecated === 1 ? '' : 's'} during migration assessment`)
  if (skipped) console.error(`Skipped ${skipped} bundle${skipped === 1 ? '' : 's'} because the tag could not be loaded`)
  console.log(`Checked ${count} bundles, ${errors.size} errors`)
  if (errors.size) process.exitCode = 1
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
