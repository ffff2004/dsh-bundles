import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureReference, writePolicy } from './baseline-fixture.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(repo, 'scripts/check-dependencies.mjs')
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2))
const base = () => ({
  name: '@ffff2004-dsh-packages/fixture', version: '1.0.0', type: 'module',
  dsh: { bundle: { patch: './cordis.patch.yml' } }, engines: { dsh: '>=1.2.0 <2.0.0' },
  dependencies: { '@deepseek-ai/schemastery': '3.18.5' },
  peerDependencies: { '@deepseek-ai/dsh-llm': '>=1.3.0-beta.2 <2.0.0-0' },
  devDependencies: { '@deepseek-ai/dsh-llm': '1.3.0-beta.4' },
})
const baseline = "import { Service } from '@deepseek-ai/dsh-llm'\nimport schema from '@deepseek-ai/schemastery'\n"
function fixture(t, manifests = [base()], sources = [baseline]) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dependency-'))
  t.after(() => {
    // Only the exact temporary tree created above may be removed.
    assert.equal(dirname(root), tmpdir())
    assert.ok(root.startsWith(join(tmpdir(), 'dsh-dependency-')))
    rmSync(root, { recursive: true, force: true })
  })
  json(join(root, 'package.json'), { name: 'dsh-bundles-tooling', private: true, type: 'module', devDependencies: { yaml: '2.9.1' } })
  writePolicy(root)
  writeFileSync(join(root, 'dsh.yaml'), JSON.stringify({ reference: fixtureReference }))
  writeFileSync(join(root, 'pnpm-workspace.yaml'), "packages: ['*']\n")
  // Make real root-only and installed imports resolvable by the upstream rule.
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
  manifests.forEach((manifest, i) => {
    mkdirSync(join(root, `bundle-${i}`))
    json(join(root, `bundle-${i}/maintenance.yaml`), { status: 'active', dsh: { reference: fixtureReference } })
    json(join(root, `bundle-${i}/package.json`), manifest)
    writeFileSync(join(root, `bundle-${i}/index.js`), sources[i] ?? baseline)
  })
  return root
}
function run(root, tool) {
  const [command, args] = tool === 'eslint'
    ? [join(repo, 'node_modules/.bin/eslint'), ['--config', join(repo, 'eslint.config.mjs'), '--format', 'json', '.']]
    : [process.execPath, [cli]]
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' })
  assert.ifError(result.error)
  return { status: result.status, stdout: result.stdout, output: result.stdout + result.stderr }
}
function passes(root, tool) {
  const result = run(root, tool)
  assert.equal(result.status, 0, result.output)
  return result.output
}
function rejects(root, tool, pattern) {
  const result = run(root, tool)
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, pattern)
  return result.output
}

function eslintErrors(root) {
  const result = run(root, 'eslint')
  assert.equal(result.status, 1, result.output)
  return new Map(JSON.parse(result.stdout).map(({ filePath, messages }) => [filePath, messages]))
}

function packages(cases) {
  return cases.map((_, i) => {
    const pkg = base()
    pkg.name += '-' + i
    return pkg
  })
}

function policyErrors(root) {
  const result = run(root, 'policy')
  assert.equal(result.status, 1, result.output)
  return i => result.output.split('\n').filter(line => line.startsWith(`bundle-${i}/`)).join('\n')
}

export { base, baseline, fixture, json, passes, rejects, eslintErrors, packages, policyErrors, run }
