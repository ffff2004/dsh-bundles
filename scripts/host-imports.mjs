import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Linter } from 'eslint'
import { importVisitors, isTestFile, packageName, sourceFiles } from './dependency-policy.mjs'

// External bundles use some exports the upstream consumers do not exercise.
// Only fill gaps, never override a decision in the selected revision.
const localPeers = {
  '@deepseek-ai/dsh-launch-environment': ['launchEnvironmentOf'],
  '@deepseek-ai/dsh-llm': ['LlmError', 'resolveImageAttachmentAccess'],
  '@deepseek-ai/dsh-llm-pi-ai': ['PiAiAdapter'],
}

function exportNames(node) {
  if (!node.specifiers) return ['*']
  if (!node.specifiers.length) return ['(side effect)']
  return node.specifiers.map(item => {
    if (item.type === 'ImportDefaultSpecifier') return 'default'
    if (item.type === 'ImportNamespaceSpecifier') return '*'
    const original = item.imported ?? item.local
    return original.name ?? original.value
  })
}

export function hostImports(bundle, policy, fail) {
  const runtimeImports = new Set()
  const shared = new Set(['@deepseek-ai/cordis'])
  const owned = new Set()
  const linter = new Linter()
  const files = sourceFiles(bundle.dir)
  for (const file of files) {
    if (isTestFile(file)) continue
    const collector = {
      meta: { schema: [] },
      create(context) {
        return importVisitors(context, (spec, node) => {
          const name = packageName(spec)
          if (!name || name === bundle.manifest.name) return
          runtimeImports.add(name)
          if (!policy || !name.startsWith('@deepseek-ai/') || name === '@deepseek-ai/cordis') return
          for (const symbol of exportNames(node)) {
            if (policy.duplicateSafePackages.includes(name) || policy.safeHostDependencyExports[spec]?.includes(symbol)) {
              owned.add(name)
            } else if (policy.peerRequiredHostExports[spec]?.includes(symbol) || localPeers[spec]?.includes(symbol)) {
              shared.add(name)
            } else {
              fail(`${file}:${node.loc.start.line}: ${spec}#${symbol} unclassified in ${policy.tag}`)
            }
          }
        })
      },
    }
    const messages = linter.verify(readFileSync(join(bundle.dir, file), 'utf8'), {
      plugins: { inventory: { rules: { imports: collector } } },
      rules: { 'inventory/imports': 'error' },
    }, { filename: file })
    for (const message of messages) fail(`${file}:${message.line}: ${message.message}`)
  }
  // A host-injected peer has no import to classify. Never override an
  // actual safe-only import or an upstream duplicate-safe decision.
  if (policy) {
    for (const [spec, symbols] of [...Object.entries(policy.peerRequiredHostExports), ...Object.entries(localPeers)]) {
      const name = packageName(spec)
      if (name in (bundle.manifest.peerDependencies ?? {}) && !runtimeImports.has(name)
        && !policy.duplicateSafePackages.includes(name)
        && symbols.some(symbol => !policy.safeHostDependencyExports[spec]?.includes(symbol))) shared.add(name)
    }
  }
  for (const name of shared) owned.delete(name)
  return { runtimeImports, shared, owned, files: files.length }
}

export function checkSections(pkg, { shared, owned, runtimeImports }, fail) {
  for (const name of owned) {
    if (!(name in (pkg.dependencies ?? {})) || name in (pkg.peerDependencies ?? {}) || name in (pkg.optionalDependencies ?? {})) {
      fail(`${name}: safe runtime exports belong in dependencies, not peerDependencies/optionalDependencies`)
    }
  }
  for (const name of shared) {
    if (name in (pkg.dependencies ?? {}) || name in (pkg.optionalDependencies ?? {})) {
      fail(`${name}: shared-instance packages belong in peerDependencies + devDependencies, never dependencies/optionalDependencies`)
    }
    if ((runtimeImports.has(name) || name in (pkg.peerDependencies ?? {}))
      && (!(name in (pkg.peerDependencies ?? {})) || !(name in (pkg.devDependencies ?? {})))) {
      fail(`${name}: runtime shared-instance use requires both peerDependencies + devDependencies`)
    }
  }
}
