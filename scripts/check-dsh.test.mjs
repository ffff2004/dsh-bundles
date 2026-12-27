import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './dsh-source-fixture.mjs'

test('checks annotated tags independently of HEAD and accumulates migration diagnostics', t => {
  const { run, write, old } = fixture(t)
  run(0)
  run(0, '--bundle', './example/')
  run(0, '--tag', old.tag, '--bundle', 'demo')
  write('example/reference.md', '`packages/tool/missing.ts`')
  const errors = run(1, '--target')
  for (const text of ['engines.dsh', 'devDependencies', 'patch.yml', 'packages/tool/missing.ts', 'dsh-llm#read unclassified']) assert.ok(errors.includes(text), errors)
  assert.match(run(1, '--tag', 'dsh-v3.0.0'), /Skipped 1 bundle/u)
  assert.match(run(1, '--bundle', 'unknown'), /unknown/u)
  assert.match(run(1, '--target', '--tag', old.tag), /--target/u)
})

test('rejects a tag pointing to a different commit', t => {
  const { run, write, old } = fixture(t)
  write('example/maintenance.yaml', { status: 'active', dsh: { reference: { ...old, commit: 'a'.repeat(40) }, verified: [] } })
  write('example/reference.md', '`packages/tool/missing.ts`')
  const errors = run(1)
  assert.doesNotMatch(errors, /policy differs/u)
  assert.doesNotMatch(errors, /Skipped/u)
  assert.match(errors, /packages\/tool\/missing\.ts/u)
  assert.match(errors, /conflicts with .*maintenance.yaml/u)
})

test('Cordis plugins must exist and satisfy their independent version ranges', t => {
  const { run, write, cwd } = fixture(t)
  const file = 'example/package.json'
  const pkg = JSON.parse(readFileSync(join(cwd, file)))
  pkg.devDependencies['@deepseek-ai/cordis-plugin-loader'] = '2.0.0'
  pkg.optionalDependencies = { '@deepseek-ai/cordis-plugin-missing': '*' }
  write(file, pkg)
  const errors = run(1)
  assert.match(errors, /cordis-plugin-loader: 3.0.0 outside 2.0.0/u)
  assert.match(errors, /missing @deepseek-ai\/cordis-plugin-missing/u)
})

test('missing or invalid engines are distinct from compatibility failures', t => {
  const { run, write, cwd } = fixture(t)
  const file = 'example/package.json'
  const pkg = JSON.parse(readFileSync(join(cwd, file)))
  for (const engines of [undefined, { dsh: 'bad' }]) {
    write(file, { ...pkg, engines })
    assert.match(run(1), /engines.dsh must be a non-empty valid SemVer range/u)
  }
})

test('reference.md paths normalize ./ prefixes and line suffixes', t => {
  const { run, write } = fixture(t)
  write('example/reference.md', '`./packages/tool/` and `packages/tool/package.json:12`')
  run(0)
  write('example/reference.md', '`./packages/tool/missing.ts:12`')
  assert.match(run(1), /missing \.\/packages\/tool\/missing\.ts:12/u)
})

test('deprecated bundles keep upstream checks without maintaining historical source links', t => {
  const { run, write, old } = fixture(t)
  write('example/maintenance.yaml', { status: 'deprecated', dsh: { reference: old, verified: [] }, deprecation: { replacement: null } })
  write('example/locale/zh.json', { meta: { title: '【已弃用】示例', description: '示例' } })
  write('example/locale/en.json', { meta: { title: '[Deprecated] Example', description: 'Example' } })
  write('example/README.md', '# Example\n\n> Deprecated: Maintenance has ended. Not verified on DSH. No replacement. Historical versions and tags are retained. [Policy](../docs/deprecated-bundles.md)')
  write('example/reference.md', '`packages/tool/missing.ts`')
  run(0, '--bundle', 'demo')
  for (const args of [['--target'], ['--tag', 'dsh-v2.0.0']]) {
    assert.match(run(0, ...args), /Skipped 1 deprecated bundle/u)
    assert.match(run(1, ...args, '--bundle', 'demo'), /engines\.dsh/u)
  }
  write('example/index.js', "import { write } from '@deepseek-ai/dsh-llm'")
  assert.match(run(1), /dsh-llm#write unclassified/u)
})
