import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

const cli = join(import.meta.dirname, 'check-bundles.mjs')
function fixture(t, changes = {}, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-integrity-'))
  t.after(() => {
    assert.equal(dirname(root), tmpdir())
    assert.ok(root.startsWith(join(tmpdir(), 'dsh-integrity-')))
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(join(root, 'package.json'), '{"name":"tooling"}')
  writeFileSync(join(root, 'pnpm-workspace.yaml'), "packages: ['*']\n")
  const manifest = {
    name: '@example/plugin', version: '1.0.0-beta.3+build', private: true, type: 'module',
    scripts: { test: 'node --test', prepack: 'exit 1' },
    repository: { directory: 'source' },
    homepage: 'https://github.com/ffff2004/dsh-bundles/tree/main/source',
    dsh: { bundle: { patch: './patch.yml' } },
    exports: { '.': './main.js', './parts/*': './lib/*.mjs' },
    files: ['main.js', 'lib/', 'patch.yml', 'data/**/*.json'],
    ...changes,
  }
  for (const [file, text] of Object.entries({
    'package.json': JSON.stringify(manifest),
    'README.md': '# Fixture',
    'maintenance.yaml': 'status: active',
    'verify.mjs': "import './not-runtime.mjs'",
    'main.js': `export * from './lib/plugin.mjs'
      function factory(require) { require('./host-loader') }
      throw new Error('must not run')`,
    'lib/plugin.mjs': `import '../data/en.json' with { type: 'json' }`,
    'data/en.json': '{}',
    'test/check.cjs': "require('../not-runtime')",
    'patch.yml': `- insert:
    - name: '@example/plugin'
      disabled: !!js false
    - name: '@example/plugin-extra'
      config:
        name: '@example/plugin/not-a-plugin'
        plugins:
          - name: '@example/plugin/parts/plugin'`,
    ...files,
  })) {
    if (text === null) continue
    const target = join(root, 'source', file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  return root
}

function check(root, ...errors) {
  const result = spawnSync(process.execPath, [cli, root], { encoding: 'utf8' })
  assert.ifError(result.error)
  assert.equal(result.status, errors.length ? 1 : 0, result.stderr)
  for (const pattern of errors) assert.match(result.stderr, pattern)
}

test('checks nested plugins, directory and glob coverage without executing bundle code', t => {
  check(fixture(t))
})

test('allows implicit files, direct root exports and a default-discovered .test.mjs', t => {
  check(fixture(t, { files: undefined, exports: './main.js' }, {
    'test/check.cjs': null, 'entry.test.mjs': '', 'patch.yml': "- insert: [{name: '@example/plugin'}]",
  }))
})

test('reports manifest drift, missing README and a tests directory with no discoverable tests', t => {
  check(fixture(t, {
    version: '^1.0.0', private: false, scripts: { test: 'echo ok' },
    repository: { directory: 'plugin' }, homepage: 'https://example.org',
  }, { 'README.md': null, 'test/check.cjs': null, 'tests/helper.js': '' }),
  /version/u, /private/u, /scripts.test/u, /repository.directory/u, /homepage/u, /README.md/u, /discoverable/u)
})

test('requires a root verify.mjs only for active bundles, outside the distribution files list', t => {
  check(fixture(t, {}, { 'verify.mjs': null, 'lib/verify.mjs': '' }), /active bundle: missing file verify\.mjs/u)
  check(fixture(t, {}, { 'maintenance.yaml': 'status: deprecated', 'verify.mjs': null }))
})

test('production references cannot load tests, even through a symlink or without a files list', t => {
  const root = fixture(t, { files: undefined }, {
    'main.js': `import './verify.mjs'; export * from './unit.test.js'; require('./test/check.cjs'); import('./alias.mjs'); require('./link.test.js')`,
    'unit.test.js': '',
  })
  symlinkSync('verify.mjs', join(root, 'source/alias.mjs'))
  symlinkSync('main.js', join(root, 'source/link.test.js'))
  check(root, /verify\.mjs.*cannot import test/u, /unit\.test\.js.*cannot import test/u,
    /check\.cjs.*cannot import test/u, /alias\.mjs.*cannot import test/u, /link\.test\.js.*cannot import test/u)
})

test('requires patch declaration, patch file and nonempty exports', t => {
  check(fixture(t, { dsh: { bundle: {} }, exports: undefined }), /dsh.bundle.patch/u, /missing exports/u)
  check(fixture(t, {}, { 'patch.yml': null }), /missing file patch.yml/u)
})

test('checks every path in a non-empty patch list', t => {
  const manifest = { dsh: { bundle: { patch: ['./patch.yml', 'extra.yml'] } }, files: ['*.yml', 'main.js', 'lib', 'data'] }
  check(fixture(t, manifest, { 'extra.yml': "- name: '@example/plugin'" }))
  check(fixture(t, manifest, { 'extra.yml': "- name: '@example/plugin/not-exported'" }), /extra.yml.*not-exported/u)
  check(fixture(t, { dsh: { bundle: { patch: [] } } }), /dsh.bundle.patch/u)
})

test('rejects broken YAML and missing direct or wildcard export targets', t => {
  check(fixture(t, { exports: { '.': './bad.js', './x/*': './missing/*.js' } }, { 'patch.yml': '- insert: [' }),
    /patch.yml: invalid YAML/u, /missing file bad.js/u, /no files match/u)
})

test('root and nested plugin names must resolve to concrete exports', t => {
  check(fixture(t, { exports: { './parts/*': './lib/*.mjs' } }, {
    'patch.yml': `- insert:
    - name: '@example/plugin'
      config:
        plugins:
          - name: cordis:group
            group: true
            config:
              - name: '@example/plugin/parts/missing'`,
  }), /plugin @example\/plugin missing/u, /parts\/missing/u)
})

test('checks local exports inside Cordis group and include shorthand', t => {
  const patch = (initial, inserted) => `- insert:
    - name: cordis:group
      config:
        - name: cordis:include
          config:
            path: './local.yml'
            initial:
              - name: '@example/plugin/${initial}'
            patches:
              - insert:
                  - name: '@example/plugin/${inserted}'`
  check(fixture(t, {}, { 'patch.yml': patch('parts/plugin', 'parts/plugin') }))
  check(fixture(t, {}, { 'patch.yml': patch('missing-initial', 'missing-insert') }),
    /plugin @example\/plugin\/missing-initial missing/u, /plugin @example\/plugin\/missing-insert missing/u)
})

test('rejects missing imports, re-exports, literal dynamic imports and Node require', t => {
  check(fixture(t, {}, {
    'main.js': `import './a.js'; export * from './b.js'; import('./c.js'); require('./d.js')`,
  }), /a\.js/u, /b\.js/u, /c\.js/u, /d\.js/u)
})

test('patch, exports and production references may not escape via parent or symlink', t => {
  const root = fixture(t, {
    dsh: { bundle: { patch: '../pnpm-workspace.yaml' } }, exports: { '.': './../package.json' },
  }, { 'main.js': `import './link.json'; import '../package.json'` })
  symlinkSync('../package.json', join(root, 'source/link.json'))
  check(root, /patch.*outside/u, /exports.*package.json/u, /link.json.*outside/u, /main.js.*package.json.*outside/u)
})

test('files must include patch, every matching export and transitive runtime targets', t => {
  check(fixture(t, { files: ['main.js', 'lib/plugin.mjs'] }, { 'lib/other.mjs': '' }),
    /files.*patch.yml/u, /files.*lib\/other.mjs/u, /files.*data\/en.json/u)
})
