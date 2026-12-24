import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { base, fixture, json, passes, rejects } from './dependency-fixture.mjs'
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
