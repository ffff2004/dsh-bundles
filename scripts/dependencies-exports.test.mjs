import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { base, fixture, json, passes, rejects, run } from './dependency-fixture.mjs'
import { writePolicy } from './baseline-fixture.mjs'

test('classification uses original export names, exact subpaths and peer precedence across files', t => {
  const pkg = base()
  const root = fixture(t, [pkg], ["export { Service as S } from '@deepseek-ai/dsh-llm'"])
  const file = join(root, 'bundle-0/more.js')
  writeFileSync(file, "import { render as renamed } from '@deepseek-ai/dsh-llm'")
  passes(root, 'policy')
  writeFileSync(file, "import { render } from '@deepseek-ai/dsh-llm/sub'")
  rejects(root, 'policy', /llm\/sub#render unclassified/u)
  writeFileSync(file, "export { missing } from '@deepseek-ai/dsh-llm'")
  rejects(root, 'policy', /llm#missing unclassified/u)
  writeFileSync(file, "import { render } from '@deepseek-ai/dsh-llm'")
  writeFileSync(join(root, 'bundle-0/index.js'), '')
  rejects(root, 'policy', /safe runtime exports belong in dependencies/u)
  delete pkg.peerDependencies
  pkg.dependencies['@deepseek-ai/dsh-llm'] = '*'
  pkg.dependencies['@deepseek-ai/dsh-util'] = '*'
  json(join(root, 'bundle-0/package.json'), pkg)
  writeFileSync(join(root, 'bundle-0/index.js'), "export * from '@deepseek-ai/dsh-util/helpers'")
  passes(root, 'policy')
})

test('bundle snapshot wins over root defaults and local fallback, and must match the recorded commit', t => {
  const pkg = base()
  const root = fixture(t, [pkg], ["import { LlmError } from '@deepseek-ai/dsh-llm'"])
  passes(root, 'policy')
  const reference = { tag: 'dsh-v2.0.0', commit: 'b'.repeat(40) }
  json(join(root, 'bundle-0/maintenance.yaml'), { status: 'active', dsh: { reference } })
  rejects(root, 'policy', /sync:dsh-policy/u)
  writePolicy(root, reference, { safeHostDependencyExports: { '@deepseek-ai/dsh-llm': ['LlmError'] } })
  rejects(root, 'policy', /safe runtime exports belong/u)
  writePolicy(root, { ...reference, commit: 'c'.repeat(40) })
  rejects(root, 'policy', /snapshot reference mismatch/u)
})

test('host injection excuses an unused peer only for a shared package', t => {
  const cwd = fixture(t, [base()], [''])
  const policy = new URL('./dependency-policy.mjs', import.meta.url)
  const setup = `import { unusedPeerContracts } from '${policy}'
    unusedPeerContracts['@ffff2004-dsh-packages/fixture'] = { '@deepseek-ai/dsh-llm': 'host injection' }`
  const run = () => spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(setup),
    join(import.meta.dirname, 'check-dependencies.mjs')], { cwd, encoding: 'utf8' })
  const accepted = run()
  assert.equal(accepted.status, 0, accepted.stderr)
  writePolicy(cwd, undefined, { peerRequiredHostExports: {}, duplicateSafePackages: ['@deepseek-ai/dsh-llm'], safeHostDependencyExports: {} })
  const denied = run()
  assert.equal(denied.status, 1)
  assert.match(denied.stderr, /peers must be explicitly classified/u)
})

test('source diagnostics identify the source file directly', t => {
  const root = fixture(t, [base()], ["import { missing } from '@deepseek-ai/dsh-llm'"])
  writeFileSync(join(root, 'bundle-0/broken.js'), 'const =')
  rejects(root, 'policy', /bundle-0\/index.js:1: .*#missing unclassified/u)
  rejects(root, 'policy', /bundle-0\/broken.js:1: Parsing error/u)
})

test('side effects and namespace imports cannot assume named export policy', t => {
  const root = fixture(t, [base()], ["import '@deepseek-ai/dsh-llm'\nimport * as llm from '@deepseek-ai/dsh-llm'"])
  rejects(root, 'policy', /llm#\(side effect\) unclassified[^]*llm#\* unclassified/u)
})

test('unclassified imports from a classified peer do not report missing peer classification', t => {
  const root = fixture(t, [base()], ["import { missing } from '@deepseek-ai/dsh-llm'"])
  const result = run(root, 'policy')
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, /llm#missing unclassified/u)
  assert.doesNotMatch(result.output, /peers must be explicitly classified/u)
})

test('owned exports cannot stay declared as peer or optional dependencies', t => {
  const pkg = base()
  pkg.dependencies['@deepseek-ai/dsh-llm'] = '*'
  const root = fixture(t, [pkg], ["import { render } from '@deepseek-ai/dsh-llm'\n"])
  rejects(root, 'policy', /safe runtime exports must not be in peerDependencies\/optionalDependencies/u)
})

test('injected shared peers still require exact dev dependencies', t => {
  const pkg = base()
  delete pkg.devDependencies['@deepseek-ai/dsh-llm']
  const cwd = fixture(t, [pkg], [''])
  const policy = new URL('./dependency-policy.mjs', import.meta.url)
  const setup = `import { unusedPeerContracts } from '${policy}'
    unusedPeerContracts['@ffff2004-dsh-packages/fixture'] = { '@deepseek-ai/dsh-llm': 'host injection' }`
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(setup),
    join(import.meta.dirname, 'check-dependencies.mjs')], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /shared-instance peer requires both peerDependencies \+ devDependencies/u)
})
