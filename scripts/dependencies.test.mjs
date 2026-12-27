import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { base, baseline, fixture, json, passes, rejects } from './dependency-fixture.mjs'
import { discoverBundles } from './dependency-policy.mjs'

const repo = dirname(import.meta.dirname)

test('real CLIs accept ordinary owned deps, shared peer ranges and exact dev versions', t => {
  const root = fixture(t)
  for (const tool of ['eslint', 'policy']) passes(root, tool)
})

test('nested agent worktrees cannot contribute bundles or ESLint inputs', t => {
  const root = fixture(t)
  const other = join(root, '.agents/worktrees/other/bundle-0')
  mkdirSync(other, { recursive: true })
  json(join(other, 'package.json'), base())
  writeFileSync(join(other, 'index.js'), 'not valid JavaScript')
  for (const tool of ['eslint', 'policy']) passes(root, tool)
})

test('AST normalizes owned scoped subpaths and permits self-reference/Node builtins', t => {
  const pkg = base()
  pkg.dependencies['@earendil-works/pi-ai'] = '1.3.0'
  const root = fixture(t, [pkg], [baseline + "export * from '@earendil-works/pi-ai/providers/all'\nimport '@ffff2004-dsh-packages/fixture/subpath'\nimport 'node:fs'\nimport 'fs/promises'\n"])
  passes(root, 'eslint')
})

test('local factory require is not Node require; nonliteral loading stays outside analysis', t => {
  const root = fixture(t, [base()], [baseline + "function factory(require) { return require('yaml') }\nconst target = 'missing-package'; import(target); require(target)\n"])
  passes(root, 'eslint')
  passes(root, 'policy')
})

test('new workspace bundle is automatically checked; out-of-workspace bundle fails discovery', t => {
  const root = fixture(t)
  mkdirSync(join(root, 'new-bundle'))
  const pkg = base()
  pkg.name = '@ffff2004-dsh-packages/new-bundle'
  json(join(root, 'new-bundle/package.json'), pkg)
  writeFileSync(join(root, 'new-bundle/index.js'), "import 'missing-package'\n")
  rejects(root, 'eslint', /must be declared in this bundle/u)
  writeFileSync(join(root, 'pnpm-workspace.yaml'), "packages: ['bundle-*']\n")
  rejects(root, 'policy', /outside workspace globs/u)
})

test('root tooling cannot become a market bundle; repository discovery excludes tooling', t => {
  const bundles = discoverBundles(repo)
  assert.ok(bundles.every(bundle => bundle.dir !== repo))
  const tooling = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  assert.equal(tooling.private, true)
  assert.equal(tooling.dsh, undefined)
  const root = fixture(t)
  json(join(root, 'package.json'), { ...tooling, dsh: { bundle: {} } })
  rejects(root, 'policy', /market discovery would select only the root/u)
})

test('dependency checks identify malformed maintenance records and classify deprecated imports by export', t => {
  const root = fixture(t)
  const file = join(root, 'bundle-0/maintenance.yaml')
  const { dsh } = JSON.parse(readFileSync(file))
  json(file, { status: 'active' })
  rejects(root, 'policy', /maintenance.yaml: missing dsh.reference/u)
  const old = { status: 'deprecated', deprecation: { replacement: null } }
  json(file, old)
  rejects(root, 'policy', /maintenance.yaml: missing dsh.reference/u)
  json(file, { ...old, dsh })
  passes(root, 'policy')
  writeFileSync(join(root, 'bundle-0/index.js'), "import { unknown } from '@deepseek-ai/dsh-llm'")
  rejects(root, 'policy', /dsh-llm#unknown unclassified/u)
})

test('a malformed maintenance record does not hide later bundle errors', t => {
  const second = { ...base(), name: '@ffff2004-dsh-packages/other' }
  const root = fixture(t, [base(), second], ["import '@deepseek-ai/dsh-llm'", "import '@deepseek-ai/dsh-unknown'"])
  json(join(root, 'bundle-0/maintenance.yaml'), { status: 'active' })
  const output = rejects(root, 'policy', /maintenance.yaml: missing dsh.reference/u)
  assert.match(output, /bundle-1\/index\.js:1: @deepseek-ai\/dsh-unknown#\(side effect\) unclassified/u)
})
