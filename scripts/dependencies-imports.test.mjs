import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { base, baseline, eslintErrors, fixture, packages, passes, policyErrors, rejects } from './dependency-fixture.mjs'

test('ESLint rejects missing declarations for every import form', t => {
  const root = fixture(t)
  const cases = [
    ['bare static import', "import 'missing-package'"],
    ['multiline import', "import {\n missing\n} from 'missing-package/subpath'"],
    ['named re-export', "export { missing } from 'missing-package'"],
    ['star re-export', "export * from 'missing-package'"],
    ['literal dynamic import', "await import('missing-package/subpath')"],
    ['unbound Node require', "require('missing-package')"],
    ['scoped third-party subpath', "import '@earendil-works/pi-ai/providers/all'"],
  ]
  for (const [title, source] of cases) {
    writeFileSync(join(root, 'bundle-0', title + '.js'), baseline + source)
  }
  const errors = eslintErrors(root)
  for (const [title] of cases) {
    const messages = errors.get(join(root, 'bundle-0', title + '.js'))
    assert.ok(messages?.some(m => m.message.includes('must be declared in this bundle')), title)
  }
})

test('installed root dependency cannot satisfy a bundle import (upstream rule and supplement)', t => {
  const root = fixture(t, [base()], [baseline + "import 'yaml'\n"])
  const messages = eslintErrors(root).get(join(root, 'bundle-0/index.js'))
  assert.ok(messages.some(m => m.ruleId === 'bundle/no-extraneous-dependencies'))
  assert.ok(messages.some(m => m.message.includes('no root/dev-only fallback')))
})

test('production dev-only import is rejected; a test import is allowed', t => {
  const pkg = base()
  pkg.devDependencies.yaml = '^2.8.1'
  const root = fixture(t, [pkg], [baseline + "import 'yaml'\n"])
  rejects(root, 'eslint', /not devDependencies/u)
  writeFileSync(join(root, 'bundle-0/index.js'), baseline)
  writeFileSync(join(root, 'bundle-0/index.test.js'), "import 'yaml'\n")
  passes(root, 'eslint')
})

const paths = [
  ['test/probe.js', true], ['test/nested/probe.mjs', true],
  ['tests/probe.mjs', true], ['tests/nested/probe.cjs', true],
  ['__tests__/probe.cjs', true], ['__tests__/nested/probe.js', true],
  ['probe.test.js', true], ['probe.test.mjs', true], ['probe.test.cjs', true],
  ['src/test/probe.js', false], ['src/tests/probe.js', false],
  ['src/__tests__/probe.mjs', false], ['src/probe.test.js', false],
  ['src/probe.test.mjs', false], ['src/probe.test.cjs', false],
  ['verify.mjs', true], ['src/verify.mjs', false], ['verify.js', false], ['verify.cjs', false],
  ['check.mjs', false],
]
for (const allowed of [true, false]) {
  test(`all declaration checks recognize ${allowed ? 'test' : 'production'} paths`, t => {
    const files = paths.filter(([, testOnly]) => testOnly === allowed).map(([file]) => file)
    const manifests = packages(files)
    for (const pkg of manifests) {
      delete pkg.peerDependencies
      pkg.devDependencies.yaml = '^2.8.1'
    }
    // One bundle per path so one production import cannot mask a missed one.
    const root = fixture(t, manifests, files.map(() => "import schema from '@deepseek-ai/schemastery'\n"))
    const probes = files.map((file, i) => {
      const path = join(root, 'bundle-' + i, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, file.endsWith('.cjs')
        ? "require('yaml'); require('@deepseek-ai/dsh-llm')\n"
        : "import 'yaml'; import { Service } from '@deepseek-ai/dsh-llm'\n")
      return path
    })
    if (allowed) {
      passes(root, 'eslint')
      passes(root, 'policy')
      return
    }
    const errors = eslintErrors(root)
    const diagnostics = policyErrors(root)
    probes.forEach((file, i) => {
      const rules = errors.get(file)?.map(m => m.ruleId)
      assert.ok(rules?.includes('bundle/no-extraneous-dependencies'), file)
      assert.ok(rules.includes('bundle/own-manifest'), file)
      assert.match(diagnostics(i), file.endsWith('.cjs') ? /llm#\* unclassified/u : /runtime shared-instance use requires both peerDependencies/u, file)
    })
  })
}

test('unused peer is not made used by test-only imports', t => {
  const root = fixture(t, [base()], ["import schema from '@deepseek-ai/schemastery'\n"])
  writeFileSync(join(root, 'bundle-0/index.test.js'), "import '@deepseek-ai/dsh-llm'\n")
  rejects(root, 'policy', /unused peer/u)
})

test('shared runtime modules used only by tests remain dev-only', t => {
  const pkg = base()
  delete pkg.peerDependencies
  const root = fixture(t, [pkg], ["import schema from '@deepseek-ai/schemastery'\n"])
  writeFileSync(join(root, 'bundle-0/index.test.js'), "import '@deepseek-ai/dsh-llm'\n")
  passes(root, 'eslint')
  passes(root, 'policy')
})
