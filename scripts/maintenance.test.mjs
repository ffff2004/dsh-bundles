import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { stringify } from 'yaml'
import { readMaintenance } from './maintenance.mjs'

const baseline = '1.2.3-rc.1'
const reference = { tag: `dsh-v${baseline}`, commit: 'a'.repeat(40) }
const active = { status: 'active', dsh: { reference, verified: [] } }
const deprecated = { status: 'deprecated', dsh: { reference, verified: [baseline] }, deprecation: { replacement: null } }
const replacement = { name: 'Better', url: 'https://example.org/better' }
const notice = `# Sample

> **已弃用**：停止维护，最后验证 DSH \`${baseline}\`。无替代 bundle。历史版本与 tags 保留。详见[弃用说明](<../docs/deprecated-bundles.md>)。`
const english = `# Sample

> **Deprecated**: Maintenance has ended. Last verified on DSH \`${baseline}\`. Use [Better](https://example.org/better) instead. Historical versions and tags are retained. See [policy](../docs/deprecated-bundles.md).`

function fixture(t, data = active, name = '@example/sample') {
  const dir = mkdtempSync(join(tmpdir(), 'maintenance-'))
  t.after(() => {
    assert.equal(dirname(dir), tmpdir())
    assert.ok(dir.startsWith(join(tmpdir(), 'maintenance-')))
    rmSync(dir, { recursive: true, force: true })
  })
  const manifest = { name, description: 'Example', exports: { './locale/*.json': './locale/*.json' }, engines: { dsh: '>=1.1.0 <2.0.0' } }
  const bundle = { dir, manifest }
  function write(file, value) {
    const path = join(dir, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, value)
  }
  function title(file, value) {
    write(`locale/${file}.json`, JSON.stringify({ meta: { title: value } }))
  }
  const old = data.status === 'deprecated'
  title('en', old ? '[Deprecated] Sample' : 'Sample')
  title('zh', old ? '【已弃用】示例' : '示例')
  write('README.md', old ? notice : '# Sample')
  write('maintenance.yaml', stringify(data))
  const read = () => readMaintenance([bundle])
  return { bundle, manifest, write, title, read }
}

test('returns parsed maintenance by manifest name, accepts prerelease baseline and empty verified, writes nothing', t => {
  const { bundle, manifest, read } = fixture(t)
  const snapshot = () => readdirSync(bundle.dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => [entry.name, readFileSync(join(entry.parentPath, entry.name), 'utf8')])
  const before = snapshot()
  assert.deepEqual(read(), new Map([[manifest.name, active]]))
  assert.deepEqual(snapshot(), before)
})

test('rejects malformed YAML, mixed schemas, noncanonical versions, invalid reference and duplicate history with path', t => {
  const { write, read } = fixture(t)
  const invalid = [
    null, { status: 'other' }, { ...active, deprecation: deprecated.deprecation },
    { status: 'active', dsh: { reference } },
    ...['v1.2.3', 'dsh-v1.2.3', '1.2', '^1.2.3', ' 1.2.3', 123].map(v => ({ ...active, dsh: { reference, verified: [v] } })),
    ...[{ tag: baseline }, { tag: 'dsh-vv1.2.3' }, { commit: 'abc' }, { extra: true }].map(change =>
      ({ ...active, dsh: { reference: { ...reference, ...change }, verified: [] } })),
    { ...active, dsh: { reference, verified: [baseline, baseline] } },
  ]
  for (const source of ['[', 'status: active\nstatus: deprecated', ...invalid.map(value => stringify(value))]) {
    write('maintenance.yaml', source)
    assert.throws(read, /maintenance\.yaml/u, source)
  }
})

test('same tag must identify the same commit across bundles', t => {
  const a = fixture(t)
  const b = fixture(t, active, '@example/other')
  const read = () => readMaintenance([a.bundle, b.bundle])
  assert.equal(read().size, 2)
  b.write('maintenance.yaml', stringify(active).replace(reference.commit, 'b'.repeat(40)))
  assert.throws(read, /maintenance\.yaml.*dsh-v1\.2\.3-rc\.1/u)
})

test('DSH development pins follow the bundle reference even within a wider engines range', t => {
  const { read, manifest } = fixture(t)
  manifest.devDependencies = {
    '@deepseek-ai/dsh-tools': baseline,
    '@deepseek-ai/dsh-agent': baseline,
    '@deepseek-ai/cordis': '4.0.5',
    '@deepseek-ai/schemastery': '3.18.5',
  }
  assert.equal(read().size, 1)
  for (const pin of ['1.2.3-rc.0', '1.2.3', `^${baseline}`]) {
    manifest.devDependencies['@deepseek-ai/dsh-agent'] = pin
    assert.throws(read, error => {
      assert.match(error.message, new RegExp(`package\\.json: devDependencies\\.@deepseek-ai/dsh-agent: expected ${baseline} from dsh-v${baseline}, got `, 'u'))
      assert.ok(error.message.endsWith(`got ${pin}`))
      return true
    })
  }
  const old = fixture(t, deprecated)
  old.manifest.devDependencies = { '@deepseek-ai/dsh-agent': '1.1.0' }
  assert.throws(old.read, /devDependencies/u)
})

test('historical version outside engines warns; reference outside engines fails', t => {
  const data = { ...active, dsh: { reference, verified: ['1.0.0'] } }
  const { read, manifest } = fixture(t, data)
  const warnings = []
  t.mock.method(console, 'warn', message => warnings.push(message))
  assert.deepEqual(read().get(manifest.name), data)
  assert.match(warnings.join('\n'), /maintenance\.yaml.*1\.0\.0/u)
  manifest.engines.dsh = '>=1.3.0'
  assert.throws(read, /maintenance\.yaml.*engines\.dsh/u)
})

test('checks manifest, root and nested market titles in both directions', t => {
  for (const data of [active, deprecated]) {
    const { manifest, title, read } = fixture(t, data)
    const old = data.status === 'deprecated'
    const good = old ? '[Deprecated] Sample' : 'Sample'
    const bad = old ? 'Sample' : '[Deprecated] Sample'
    manifest.meta = { title: bad }
    assert.throws(read, /package\.json/u)
    manifest.meta.title = good
    title('en', bad)
    assert.throws(read, /locale\/en\.json/u)
    title('en', good)
    manifest.exports['./jobs/locale/*.json'] = './locale/jobs/*.json'
    assert.throws(read, /locale\/jobs\/zh\.json/u)
    title('jobs/zh', old ? '【已弃用】示例' : '示例')
    title('jobs/en', bad)
    assert.throws(read, /locale\/jobs\/en\.json/u)
    title('jobs/en', good)
    assert.deepEqual(read().get(manifest.name), data)
  }
})

test('market translations require an English fallback and reachable locale files', t => {
  const { manifest, read, write } = fixture(t)
  delete manifest.description
  assert.throws(read, /en\.json.*English/u)
  write('locale/en.json', JSON.stringify({ meta: { title: 'Sample', description: 'A sample' } }))
  assert.equal(read().size, 1)
  manifest.exports['./locale/zh.json'] = './locale/en.json'
  assert.throws(read, /redirect/u)
  delete manifest.exports
  assert.throws(read, /expose/u)
})

test('deprecated schema requires a reference and explicit null or named replacement URL', t => {
  const { read, write } = fixture(t, deprecated)
  write('maintenance.yaml', stringify({ ...deprecated, dsh: undefined }))
  assert.throws(read, /maintenance\.yaml/u)
  for (const change of [{ lastVerifiedDsh: baseline }, { replacement: undefined },
    { replacement: {} }, { replacement: { ...replacement, url: 'not-a-url' } }, { extra: true }]) {
    write('maintenance.yaml', stringify({ ...deprecated, deprecation: { ...deprecated.deprecation, ...change } }))
    assert.throws(read, /maintenance\.yaml/u)
  }
})

test('deprecated notices follow verification order, not the reference or highest version', t => {
  const { read, write } = fixture(t, deprecated)
  const set = verified => write('maintenance.yaml', stringify({ ...deprecated, dsh: { reference, verified } }))
  set([baseline, '1.1.0'])
  assert.throws(read, /README\.md/u)
  write('README.md', notice.replace(baseline, '1.1.0'))
  assert.equal(read().size, 1)
  set([])
  assert.throws(read, /README\.md/u)
  write('README.md', notice.replace(/最后验证 DSH `[^`]+`/u, '未实测 DSH'))
  assert.equal(read().size, 1)
})

test('notice must follow H1 and preserve maintenance, last verification, no replacement, retention and policy link', t => {
  const { read, write } = fixture(t, deprecated)
  for (const part of ['# Sample', '已弃用', '停止维护', baseline, '无替代', 'tags', '../docs/deprecated-bundles.md']) {
    write('README.md', notice.replace(part, 'other'))
    assert.throws(read, /README\.md/u, part)
  }
  const current = fixture(t)
  current.write('README.md', notice)
  assert.throws(current.read, /README\.md/u)
})

test('replacement name and URL must match in the same link in the notice, not elsewhere', t => {
  const data = { ...deprecated, deprecation: { replacement } }
  const { read, write, manifest } = fixture(t, data)
  write('README.md', english)
  assert.deepEqual(read().get(manifest.name), data)
  for (const part of [replacement.name, replacement.url]) {
    write('README.md', `${english.replace(part, 'other')}\n\n[Better](${replacement.url})`)
    assert.throws(read, /README\.md/u)
  }
})
