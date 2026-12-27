import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { writeBaselineFixture } from './baseline-fixture.mjs'

const baseline = { reference: { tag: 'dsh-v1.2.3', commit: 'a'.repeat(40) }, defaults: { engines: '^1.0.0' } }

const block = id => `<!-- sync:${id} -->\n\n<!-- /sync:${id} -->`
const cli = join(import.meta.dirname, 'check-documentation.mjs')
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-doc-sync-'))
  t.after(() => {
    assert.equal(dirname(cwd), tmpdir())
    assert.ok(cwd.startsWith(join(tmpdir(), 'dsh-doc-sync-')))
    rmSync(cwd, { recursive: true, force: true })
  })
  const read = file => readFileSync(join(cwd, file), 'utf8')
  function write(file, content) {
    const path = join(cwd, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
  }
  write('package.json', { name: 'tools' })
  writeBaselineFixture(write, baseline)
  write('pnpm-workspace.yaml', "packages: ['*']")
  write('README.md', `## Bundle 列表\n\n${block('catalog')}\n\nOther links.\n`)
  write('docs/deprecated-bundles.md', `## 清单\n\n${block('deprecated')}\n`)
  for (const dir of ['source', 'old']) {
    write(`${dir}/package.json`, {
      name: dir === 'old' ? '@scope/old' : '@scope/package', dsh: { bundle: {} },
      engines: { dsh: '^1.0.0' }, exports: { './locale/*.json': './locale/*.json' },
    })
  }
  write('source/locale/zh.json', { meta: { title: '标题', description: '中文简介。' } })
  write('source/locale/en.json', { meta: { title: 'Title', description: 'Example' } })
  write('source/maintenance.yaml', { status: 'active', dsh: {
    reference: { tag: 'dsh-v1.2.3', commit: 'a'.repeat(40) }, verified: ['1.0.0', '1.2.3'],
  } })
  write('source/README.md', `# Package\n\n## 兼容性\n\n${block('compatibility')}\n\nRequires Git.\n`)
  write('source/reference.md', `# Reference\n\n${block('reference')}\n\n\`packages/a.ts\` → \`apply\`\n`)
  write('old/maintenance.yaml', { status: 'deprecated', dsh: { reference: baseline.reference, verified: ['1.0.0'] }, deprecation: { replacement: null } })
  write('old/locale/zh.json', { meta: { title: '【已弃用】旧包' } })
  write('old/locale/en.json', { meta: { title: '[Deprecated] Old', description: 'Old' } })
  write('old/README.md', '# 旧包\n\n> 已弃用：停止维护，最后验证 DSH `1.0.0`。无替代 bundle；历史版本与 tags 保留。[说明](../docs/deprecated-bundles.md)\n')
  function run(status, ...args) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.status, status, result.stderr)
    return result.stdout + result.stderr
  }
  return { read, write, run }
}

test('sync projects lifecycle, package identity, locale and DSH evidence, preserving prose', t => {
  const { read, write, run } = fixture(t)
  const before = read('README.md')
  assert.match(run(1), /pnpm sync:docs/u)
  assert.equal(read('README.md'), before)
  run(0, '--write')
  assert.ok(read('README.md').includes('[package](<source/README.md>) | 中文简介。'))
  assert.doesNotMatch(read('README.md'), /old/u)
  assert.ok(read('docs/deprecated-bundles.md').includes('[old](<../old/README.md>)'))
  assert.match(read('source/README.md'), /DSH `1\.2\.3`.*`1\.0\.0`、`1\.2\.3`[\s\S]*Requires Git\./u)
  assert.ok(read('source/reference.md').includes('dsh-v1.2.3'))
  assert.ok(read('source/reference.md').includes('a'.repeat(40)))
  run(0)
  assert.equal(run(0, '--write'), '')
  write('source/locale/zh.json', { meta: { title: '标题', description: '新说明' } })
  write('source/reference.md', read('source/reference.md').replace('dsh-v1.2.3', 'dsh-v1.2.4'))
  const output = run(1)
  assert.match(output, /README.md/u)
  assert.match(output, /source\/reference.md/u)
})

test('rejects unsafe table input and ambiguous blocks before writing any files', t => {
  const { read, write, run } = fixture(t)
  const before = read('source/README.md')
  write('README.md', read('README.md') + block('catalog'))
  assert.match(run(1, '--write'), /sync:catalog/u)
  assert.equal(read('source/README.md'), before)
  for (const description of ['a | b', '`code`', '']) {
    write('source/locale/zh.json', { meta: { title: '标题', description } })
    assert.match(run(1), /meta.description/u)
  }
})

test('baseline changes require fresh manual reviews, preserving independent bundle records', t => {
  const { read, write, run } = fixture(t)
  run(0, '--write')
  const bundle = read('source/reference.md')
  const file = 'docs/client-bundle-constraints.md'
  const review = read(file)
  const next = { reference: { tag: 'dsh-v2.0.0-alpha.1', commit: 'c'.repeat(40) }, defaults: { engines: '>=2.0.0-alpha.1 <3.0.0-0' } }
  write('dsh.yaml', next)
  assert.match(run(1), /client-bundle-constraints/u)
  assert.match(run(1, '--write'), /核对记录/u)
  assert.equal(read(file), review)
  const updated = review.replace('dsh-v1.2.3', next.reference.tag).replace('a'.repeat(40), next.reference.commit)
  write(file, review + updated)
  assert.match(run(1), /client-bundle-constraints/u)
  write(file, updated)
  assert.match(run(1), /dependency-policy/u)
  write('docs/dependency-policy.md', updated)
  assert.match(run(1), /bundle-maintenance/u)
  run(0, '--write')
  assert.ok(read('docs/bundle-maintenance.md').includes(next.defaults.engines))
  assert.equal(read('source/reference.md'), bundle)
  run(0)
})

test('rejects malformed defaults, out-of-range baselines and conflicting bundle commits', t => {
  const { write, run } = fixture(t)
  for (const engines of ['', 'bad', '^2.0.0', '>=1.0.0\n<2.0.0', 123]) {
    write('dsh.yaml', { ...baseline, defaults: { engines } })
    assert.match(run(1), /dsh.yaml/u)
  }
  write('dsh.yaml', { ...baseline, reference: { ...baseline.reference, commit: 'b'.repeat(40) } })
  assert.match(run(1), /commit conflicts with dsh.yaml/u)
})

test('review notes accept formatted text and soft wraps but reject punctuation alone', t => {
  const { read, write, run } = fixture(t)
  const file = 'docs/client-bundle-constraints.md'
  const review = read(file)
  write(file, review.replace(' @ ', ' @\n  ').replace('已核对。', '**[已核对](./dependency-policy.md)**'))
  run(0, '--write')
  write(file, review.replace('已核对。', '…？？'))
  assert.match(run(1), /describe the review/u)
})

test('review notes may continue in later blocks and preserve history below the newest entry', t => {
  const { read, write, run } = fixture(t)
  run(0, '--write')
  const file = 'docs/client-bundle-constraints.md'
  const review = read(file)
  const old = '- `dsh-v0.1.0` @ `' + 'b'.repeat(40) + '`：旧记录。\n'
  write(file, review.replace('：已核对。', '：\n\n  补充说明在第二段。') + old)
  run(0)
  write(file, review.replace('已核对。', '') + old)
  assert.match(run(1), /describe the review/u)
  write(file, review.replace('\n- `', '\n' + old + '- `'))
  assert.match(run(1), /client-bundle-constraints/u)
})
