import { statSync } from 'node:fs'
import { join } from 'node:path'
import { readBundlePolicy } from './dsh-policy.mjs'

// Deprecated bundles have no implementation reference; freeze their previous policy.
const legacyPlatformModules = ['react', '@deepseek-ai/dsh-client-ui-primitives']

export function checkClientManifest({ dir, manifest }, fail) {
  const client = manifest.dsh.client
  const target = manifest.exports?.['./client']
  const file = statSync(join(dir, 'client.js'), { throwIfNoEntry: false })
  if (client === undefined && target === undefined && !file) return
  if (client?.platform !== 'web') fail('dsh.client.platform must be "web"')
  if (target !== './client.js') fail('exports["./client"] must be "./client.js"')
  if (!file?.isFile()) fail('browser half requires a client.js file at the bundle root')
}

const syncFunction = node => (node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression')
  && !node.async && !node.generator
const identifier = (node, name) => node?.type === 'Identifier' && node.name === name
const member = (node, name) => node.type === 'MemberExpression' && !node.computed && identifier(node.property, name)

// A registration must be a statement at the shared top level or directly
// inside the one wrapper, not hidden in a helper, branch or deferred callback.
function registrationSite(program, call) {
  const statements = program.body.filter(node => node.type !== 'EmptyStatement')
  if (statements.length !== 1 || statements[0].type !== 'ExpressionStatement') return false
  const expression = statements[0].expression
  if (expression === call) return true
  if (expression.type !== 'CallExpression' || !syncFunction(expression.callee)
    || expression.arguments.length || expression.callee.params.length) return false
  const body = expression.callee.body
  return body === call || (body.type === 'BlockStatement'
    && body.body.some(node => node.type === 'ExpressionStatement' && node.expression === call))
}

function checkRegistration(context, call, name, platformModules) {
  const report = (node, message) => context.report({ node, message })
  const [record] = call.arguments
  if (call.arguments.length !== 1 || record.type !== 'ObjectExpression'
    || record.properties.some(p => p.type !== 'Property' || p.computed || p.kind !== 'init')) {
    return report(call, 'load expects one object literal without spreads, accessors or computed keys')
  }
  const fields = key => record.properties.filter(p => (p.key.name ?? p.key.value) === key)
  const ids = fields('id')
  if (ids.length !== 1 || ids[0].value.type !== 'Literal' || ids[0].value.value !== name) {
    report(record, `load requires one literal id matching package name ${name}`)
  }
  const factories = fields('factory')
  const factory = factories[0]?.value
  if (factories.length !== 1 || !syncFunction(factory) || factory.params.length > 1
    || (factory.params.length && !identifier(factory.params[0], 'require'))) {
    return report(record, 'load requires one inline synchronous factory() or factory(require)')
  }
  if (!factory.params.length) return
  // Follow this binding through closures, not unrelated shadowed identifiers.
  const loader = context.sourceCode.getScope(factory).set.get('require')
  for (const { identifier: ref } of loader.references) {
    const use = ref.parent
    if (use.type !== 'CallExpression' || use.callee !== ref || use.optional
      || use.arguments.length !== 1 || use.arguments[0].type !== 'Literal'
      || !platformModules.includes(use.arguments[0].value)) {
      report(ref, `Call the factory loader directly with one allowed platform module literal: ${platformModules.join(', ')}`)
    }
  }
}

export function clientRule(bundle) {
  return {
    meta: { schema: [] },
    create(context) {
      const policy = readBundlePolicy(context.cwd, bundle)
      const loaders = []
      return {
        'ImportDeclaration, ExportNamedDeclaration, ExportDefaultDeclaration, ExportAllDeclaration, ImportExpression, MetaProperty[meta.name="import"]'(node) {
          context.report({ node, message: 'No import/export syntax in client.js' })
        },
        MemberExpression(node) {
          if (member(node, '__ModuleLoader__') || node.property.value === '__ModuleLoader__') loaders.push(node)
        },
        'Program:exit'(program) {
          const globals = context.sourceCode.getScope(program).through
          for (const { identifier: node } of globals) {
            if (['require', 'module', 'exports'].includes(node.name)) {
              context.report({ node, message: 'No CommonJS globals in client.js; use factory(require)' })
            }
          }
          const [loader] = loaders
          const call = loader?.parent.parent
          if (loaders.length !== 1 || !member(loader, '__ModuleLoader__')
            || !identifier(loader.object, 'window') || !globals.some(ref => ref.identifier === loader.object)
            || !member(loader.parent, 'load') || call.type !== 'CallExpression' || call.callee !== loader.parent
            || !registrationSite(program, call)) {
            context.report({ node: program, message: 'Only one top-level window.__ModuleLoader__.load registration is allowed, directly or in a synchronous IIFE' })
            return
          }
          checkRegistration(context, call, bundle.manifest.name, policy ? policy.platformModules : legacyPlatformModules)
        },
      }
    },
  }
}
