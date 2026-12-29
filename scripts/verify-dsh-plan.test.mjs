import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { plan } from './verify/plan.mjs'

function fixture(t) {
  const cwd = process.cwd()
  const root = mkdtempDisposableSync(join(tmpdir(), 'verify-plan-'))
  t.after(() => {
    process.chdir(cwd)
    root.remove()
  })
  process.chdir(root.path)
  const write = (file, value) => writeFileSync(file, JSON.stringify(value))
  const reference = tag => ({ tag, commit: 'a'.repeat(40) })
  write('package.json', { name: 'root' })
  write('pnpm-workspace.yaml', { packages: ['*'] })
  write('dsh.yaml', { reference: reference('dsh-v2.0.0'), defaults: { engines: '^2.0.0' } })
  function bundle(dir, name, tag, deprecated = false) {
    mkdirSync(`${dir}/locale`, { recursive: true })
    write(`${dir}/package.json`, {
      name, description: 'Example', dsh: { bundle: {} }, engines: { dsh: '>=1.0.0-rc.1' },
      exports: { './locale/*.json': './locale/*.json' },
    })
    const dsh = { reference: reference(tag), verified: [] }
    write(`${dir}/maintenance.yaml`, deprecated
      ? { status: 'deprecated', dsh, deprecation: { replacement: null } }
      : { status: 'active', dsh })
    write(`${dir}/locale/en.json`, { meta: { title: deprecated ? '[Deprecated] Example' : 'Example' } })
    write(`${dir}/locale/zh.json`, { meta: { title: deprecated ? '【已弃用】示例' : '示例' } })
    writeFileSync(`${dir}/README.md`, deprecated
      ? '# Example\n\n> Deprecated: Maintenance has ended. Not verified on DSH. No replacement. Historical versions and tags are retained. [Policy](../docs/deprecated-bundles.md)'
      : '# Example')
  }
  bundle('a', '@scope/one', 'dsh-v1.1.0')
  bundle('b', '@scope/two', 'dsh-v1.0.0-rc.1')
  bundle('old', '@scope/retired', 'dsh-v1.0.0', true)
  return bundle
}

test('defaults to active bundles at their own references; --target uses the repository baseline', t => {
  fixture(t)
  const { jobs, ...defaults } = plan([])
  assert.ok(jobs >= 1 && jobs <= 5)
  assert.deepEqual(defaults, {
    rows: [
      { dir: resolve('a'), name: '@scope/one', version: '1.1.0' },
      { dir: resolve('b'), name: '@scope/two', version: '1.0.0-rc.1' },
    ],
    noBrowser: false, json: false, plan: false, help: false,
  })
  assert.deepEqual(plan(['--target']).rows.map(row => row.version), ['2.0.0', '2.0.0'])
})

test('jobs limits concurrency without changing the matrix or its order', t => {
  fixture(t)
  const args = ['--plan', '--include-min']
  const defaults = plan(args)
  for (const jobs of ['1', '8']) {
    const options = plan([...args, '--jobs', jobs])
    assert.equal(options.jobs, Number(jobs))
    assert.deepEqual(options.rows, defaults.rows)
  }
  for (const jobs of ['0', '1.5', 'NaN', '9007199254740992']) {
    assert.throws(() => plan(['--jobs', jobs]), /--jobs/u)
  }
})

test('expands repeated bundles and tags, deduplicating aliases and minimum versions', t => {
  fixture(t)
  const result = plan(['--bundle', './a/', '--bundle', '@scope/one', '--bundle', 'two',
    '--tag', 'dsh-v1.2.0', '--tag', 'dsh-v1.3.0', '--tag', 'dsh-v1.2.0', '--include-min', '--plan', '--json'])
  assert.equal(result.plan, true)
  assert.equal(result.json, true)
  assert.deepEqual(result.rows.map(({ name, version }) => [name, version]),
    ['@scope/one', '@scope/two'].flatMap(name => ['1.2.0', '1.3.0', '1.0.0-rc.1'].map(v => [name, v])))
  assert.deepEqual(plan(['--bundle', 'two', '--include-min']).rows.map(row => row.version), ['1.0.0-rc.1'])
})

test('rejects unknown, ambiguous and explicitly deprecated bundles', t => {
  const bundle = fixture(t)
  bundle('one', '@scope/three', 'dsh-v1.0.0')
  assert.throws(() => plan(['--bundle', 'missing']), /missing/u)
  assert.throws(() => plan(['--bundle', 'one']), /ambiguous/u)
  assert.throws(() => plan(['--bundle', 'two', '--bundle', 'old']), /deprecated.*retired/u)
})

test('help and argument errors do not require a workspace', t => {
  const cwd = process.cwd()
  t.after(() => process.chdir(cwd))
  process.chdir(import.meta.dirname)
  assert.deepEqual(plan(['--help']), { rows: [], help: true, json: false, plan: false })
  assert.throws(() => plan(['--target', '--tag', 'dsh-v1.0.0']), /--target.*--tag/u)
  for (const tag of ['1.2.3', 'dsh-vlatest', 'dsh-v1.2', 'dsh-v^1.2.3', 'dsh-vv1.2.3']) {
    assert.throws(() => plan(['--tag', 'dsh-v1.0.0', '--tag', tag]), /--tag/u)
  }
})
