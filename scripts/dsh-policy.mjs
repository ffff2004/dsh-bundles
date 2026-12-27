import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { Linter } from 'eslint'
import { parse } from 'yaml'
import { at, check, fields, version } from './dsh-baseline.mjs'
import { packageName } from './dependency-policy.mjs'

const keys = ['duplicateSafePackages', 'safeHostDependencyExports', 'peerRequiredHostExports']

export function policyPath(root, tag) {
  check(typeof tag === 'string' && tag.startsWith('dsh-v'), 'invalid DSH policy tag')
  version(tag.slice(5), 'policy tag')
  return join(root, 'scripts/dsh-policies', tag + '.json')
}

function validate(data, { tag, commit }) {
  fields(data, 'policy', ['tag', 'commit', 'platformModules', ...keys])
  check(data.tag === tag && data.commit === commit, 'snapshot reference mismatch')
  function strings(values) {
    check(Array.isArray(values) && values.every(v => typeof v === 'string' && v === v.trim() && v.length)
      && new Set(values).size === values.length, 'expected unique policy strings')
  }
  strings(data.platformModules)
  strings(data.duplicateSafePackages)
  for (const key of keys.slice(1)) {
    const table = data[key]
    check(table && typeof table === 'object' && !Array.isArray(table), 'invalid ' + key)
    for (const [spec, names] of Object.entries(table)) {
      check(spec.startsWith('@deepseek-ai/') && spec === spec.trim(), 'invalid policy specifier: ' + JSON.stringify(spec))
      strings(names)
      check(!data.duplicateSafePackages.includes(packageName(spec)), 'redundant classification: ' + spec)
      if (key === 'peerRequiredHostExports') {
        for (const name of names) check(!data.safeHostDependencyExports[spec]?.includes(name), 'conflicting classification: ' + spec + '#' + name)
      }
    }
  }
  return data
}

export function readPolicy(root, reference) {
  const file = policyPath(root, reference.tag)
  try {
    return validate(JSON.parse(readFileSync(file, 'utf8')), reference)
  } catch (error) {
    throw new Error(`${file}: ${error.message}. Run pnpm sync:dsh-policy`, { cause: error })
  }
}

export function readBundlePolicy(root, bundle) {
  const file = join(bundle.dir, 'maintenance.yaml')
  return at(file, () => {
    const data = parse(readFileSync(file, 'utf8'))
    if (data?.status === 'deprecated') return null
    check(data?.status === 'active', 'status must be active or deprecated')
    check(data.dsh?.reference?.tag && data.dsh.reference.commit, 'missing dsh.reference tag or commit')
    return readPolicy(root, data.dsh.reference)
  })
}

// Follow only top-level const bindings referenced by the exported policy.
// Reject spreads, computed keys and executable expressions instead of evaluating TS.
function extract(source, exportName) {
  const bindings = new Map()
  let exported
  const rule = {
    meta: { schema: [] },
    create: () => ({
      Program(node) {
        for (const row of node.body) {
          const declaration = row.type === 'ExportNamedDeclaration' ? row.declaration : row
          if (declaration?.kind !== 'const') continue
          for (const item of declaration.declarations) {
            if (item.id.type !== 'Identifier') continue
            bindings.set(item.id.name, item.init)
            if (row.type === 'ExportNamedDeclaration' && item.id.name === exportName) exported = item.init
          }
        }
      },
    }),
  }
  const errors = new Linter().verify(stripTypeScriptTypes(source), {
    plugins: { policy: { rules: { collect: rule } } }, rules: { 'policy/collect': 'error' },
  })
  if (errors.length) throw new Error(errors[0].message)
  function entries(node) {
    check(node?.type === 'ObjectExpression', 'expected policy object literal')
    const map = new Map()
    for (const prop of node.properties) {
      check(prop.type === 'Property' && prop.kind === 'init' && !prop.computed, 'unsupported policy property')
      const key = prop.key.name ?? prop.key.value
      check(typeof key === 'string' && !map.has(key), 'invalid or duplicate policy key')
      map.set(key, prop.value)
    }
    return map
  }
  function list(node) {
    check(node?.type === 'ArrayExpression', 'expected policy array literal')
    return node.elements.map(item => {
      check(item?.type === 'Literal' && typeof item.value === 'string', 'expected policy string literal')
      return item.value
    })
  }
  if (exportName === 'PLATFORM_MODULES') return list(exported)
  const policy = entries(exported)
  return Object.fromEntries(keys.map(key => {
    const value = policy.get(key)
    const node = value?.type === 'Identifier' ? bindings.get(value.name) : value
    return [key, key === 'duplicateSafePackages' ? list(node)
      : Object.fromEntries([...entries(node)].map(([spec, names]) => [spec, list(names)]))]
  }))
}

export function upstreamPolicy(repo, tag, commit) {
  function read(path, name) {
    const source = execFileSync('git', ['--no-lazy-fetch', '-C', repo, 'show', commit + ':' + path],
      { encoding: 'utf8', stdio: 'pipe' })
    return at(`${tag}:${path}`, () => extract(source, name))
  }
  return validate({
    tag, commit,
    ...read('scripts/package-dependency-policy.ts', 'PACKAGE_DEPENDENCY_POLICY'),
    platformModules: read('packages/client/web/src/platform.ts', 'PLATFORM_MODULES'),
  }, { tag, commit })
}
