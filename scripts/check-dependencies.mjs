import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import semver from 'semver'
import { parse } from 'yaml'
import { at, check } from './dsh-baseline.mjs'
import { readPolicy } from './dsh-policy.mjs'
import { checkSections, hostImports } from './host-imports.mjs'
import { checkClientManifest } from './client-policy.mjs'
import { discoverBundles, legacySharedPackages, unusedPeerContracts } from './dependency-policy.mjs'

const options = { includePrerelease: true }
const validRange = range => typeof range === 'string' && range.trim() !== ''
  && semver.validRange(range, options) !== null
const root = resolve(process.argv[2] ?? '.')
const errors = []
let files = 0

try {
  const bundles = discoverBundles(root)
  readPolicy(root, parse(readFileSync(join(root, 'dsh.yaml'), 'utf8')).reference)
  for (const bundle of bundles) {
    try {
      const { manifest: pkg } = bundle
      const fail = message => errors.push(`${bundle.path}/package.json: ${message}`)
      checkClientManifest(bundle, fail)
      const deps = pkg.dependencies ?? {}
      const peers = pkg.peerDependencies ?? {}
      const dev = pkg.devDependencies ?? {}
      const file = join(bundle.dir, 'maintenance.yaml')
      const policy = at(file, () => {
        const data = parse(readFileSync(file, 'utf8'))
        if (data?.status === 'deprecated') return null
        check(data?.status === 'active', 'status must be active or deprecated')
        check(data.dsh?.reference?.tag && data.dsh.reference.commit, 'missing dsh.reference tag or commit')
        return readPolicy(root, data.dsh.reference)
      })
      const uses = hostImports(bundle, policy, message => errors.push(`${bundle.path}/${message}`))
      files += uses.files
      if (!policy) {
        uses.shared = legacySharedPackages
        uses.knownShared = legacySharedPackages
      }
      const { runtimeImports, shared, owned } = uses
      checkSections(pkg, uses, fail)
      if (!validRange(pkg.engines?.dsh)) fail('engines.dsh must be a non-empty valid SemVer range')
      if ('@deepseek-ai/dsh' in peers) fail('Use engines.dsh, not a dsh peer')
      const declared = new Set([
        ...Object.keys(deps), ...Object.keys(peers), ...Object.keys(dev),
        ...Object.keys(pkg.optionalDependencies ?? {}), ...runtimeImports,
      ])
      for (const name of declared) {
        const dsh = name.startsWith('@deepseek-ai/dsh-')
        const devOnly = policy && dsh && name in dev && !(name in deps) && !(name in (pkg.optionalDependencies ?? {}))
        if (name.startsWith('@deepseek-ai/') && !shared.has(name) && !owned.has(name)
          && name !== '@deepseek-ai/schemastery' && !devOnly && !(policy && runtimeImports.has(name))) {
          fail(`${name}: classify explicitly as shared-instance or owned/stateless`)
        }
        if ((shared.has(name) || dsh) && name in dev && !semver.valid(dev[name])) {
          fail(`${name}: devDependency must be an exact SemVer`)
        }
      }
      for (const [name, range] of Object.entries(peers)) {
        if (!uses.knownShared.has(name)) fail(`${name}: peers must be explicitly classified shared-instance packages`)
        if (!validRange(range)) fail(`${name}: invalid peer range ${range}`)
        else if (!semver.valid(dev[name]) || !semver.satisfies(dev[name], range, options)) {
          fail(`${name}: exact dev ${dev[name]} does not satisfy peer ${range} (includePrerelease:true)`)
        }
        if (!runtimeImports.has(name) && !unusedPeerContracts[pkg.name]?.[name]) {
          fail(`${name}: unused peer (production import or explicit host contract required)`)
        }
      }
      for (const name of Object.keys(unusedPeerContracts[pkg.name] ?? {})) {
        if (!(name in peers) || runtimeImports.has(name)) fail(`${name}: stale unused-peer host contract; remove or update its exception`)
      }
    } catch (error) {
      errors.push(error.message)
    }
  }
  if (!errors.length) console.log(`Dependency policy passed: ${bundles.length} bundles, ${files} source files; root tooling excluded`)
} catch (error) {
  errors.push(error.message)
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
}
