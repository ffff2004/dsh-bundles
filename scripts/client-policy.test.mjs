import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fixtureReference, writePolicy } from './baseline-fixture.mjs'

const repo = dirname(import.meta.dirname)
const registration = (body = '') => `window.__ModuleLoader__.load({ id: 'NAME', factory(require) { ${body} } })`

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-client-'))
  t.after(() => {
    assert.equal(dirname(root), tmpdir())
    assert.ok(root.startsWith(join(tmpdir(), 'dsh-client-')))
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(join(root, 'package.json'), '{"name":"tooling","private":true}')
  writePolicy(root)
  writeFileSync(join(root, 'dsh.yaml'), JSON.stringify({ reference: fixtureReference }))
  writeFileSync(join(root, 'pnpm-workspace.yaml'), "packages: ['*']\n")
  function add(folder, source, edit = () => {}, reference = fixtureReference) {
    const dir = join(root, folder)
    mkdirSync(dir)
    writeFileSync(join(dir, 'maintenance.yaml'), JSON.stringify({ status: 'active', dsh: { reference } }))
    const name = `@ffff2004-dsh-packages/${folder}`
    const manifest = {
      name, version: '1.0.0', engines: { dsh: '^1.0.0' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
      exports: { './client': './client.js' },
    }
    edit(manifest)
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    if (source != null) writeFileSync(join(dir, 'client.js'), source.replaceAll('NAME', name))
  }
  function run(tool, expected) {
    const [command, ...args] = tool === 'eslint'
      ? [join(repo, 'node_modules/.bin/eslint'), '--config', join(repo, 'eslint.config.mjs'), '--format', 'json', '.']
      : [process.execPath, join(repo, 'scripts/check-dependencies.mjs')]
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.status, expected, result.stdout + result.stderr)
    return result.stdout + result.stderr
  }
  return { root, add, run }
}

test('direct and IIFE clients use host modules without npm dependencies; host-only bundles need no client', t => {
  const { add, run } = workspace(t)
  add('host', null, pkg => { delete pkg.dsh.client; delete pkg.exports })
  add('direct', registration("const render = () => require('react'); require('@deepseek-ai/dsh-client-ui-primitives')"))
  add('wrapped', `;(function () { const NS = 'local'; function helper(require) { require(NS) } ${registration()} })()`)
  add('arrow', `;(() => { window.__ModuleLoader__.load({id:'NAME', factory: () => ({})}) })()`)
  run('eslint', 0)
  run('policy', 0)
})

test('client loader follows each bundle snapshot, not the workspace default', t => {
  const { root, add, run } = workspace(t)
  const other = { tag: 'dsh-v1.1.0', commit: 'b'.repeat(40) }
  writePolicy(root, other, { platformModules: ['react/jsx-runtime'] })
  const source = registration("require('react/jsx-runtime')")
  add('supported', source, undefined, other)
  run('eslint', 0)
  add('unsupported', source)
  add('removed', registration("require('react')"), undefined, other)
  const results = JSON.parse(run('eslint', 1))
  for (const folder of ['unsupported', 'removed']) {
    const file = results.find(row => row.filePath.endsWith(`/${folder}/client.js`))
    assert.ok(file.messages.some(m => m.ruleId === 'client/registration'))
  }
})

test('deprecated clients use their frozen platform modules, not a legacy list', t => {
  const { root, add, run } = workspace(t)
  const reference = { tag: 'dsh-v1.1.0', commit: 'c'.repeat(40) }
  writePolicy(root, reference, { platformModules: ['react/jsx-runtime'] })
  function archived(folder, spec) {
    add(folder, registration(`require('${spec}')`))
    writeFileSync(join(root, folder, 'maintenance.yaml'), JSON.stringify({
      status: 'deprecated', dsh: { reference, verified: [] }, deprecation: { replacement: null },
    }))
  }
  archived('supported', 'react/jsx-runtime')
  run('eslint', 0)
  archived('unsupported', 'react')
  assert.match(run('eslint', 1), /client\/registration/u)
})

test('client lint fails instead of falling back when the bundle snapshot is missing', t => {
  const { add, run } = workspace(t)
  add('missing', registration("require('react')"), undefined, { tag: 'dsh-v1.1.0', commit: 'b'.repeat(40) })
  assert.match(run('eslint', 2), /sync:dsh-policy/u)
})

test('dependency CLI requires web declaration, exact export and root file in all directions', t => {
  const { add, run } = workspace(t)
  add('file-only', registration(), pkg => { delete pkg.dsh.client; delete pkg.exports })
  add('export-only', null, pkg => { delete pkg.dsh.client })
  add('client-only', null, pkg => { delete pkg.exports })
  add('platform', registration(), pkg => { pkg.dsh.client.platform = 'node' })
  add('target', registration(), pkg => { pkg.exports['./client'] = './other.js' })
  const output = run('policy', 1)
  for (const [dir, field] of [
    ['file-only', 'dsh.client.platform'], ['export-only', 'client.js'], ['client-only', 'exports["./client"]'],
    ['platform', 'dsh.client.platform'], ['target', './client.js'],
  ]) {
    assert.ok(output.split('\n').some(line => line.startsWith(`${dir}/package.json:`) && line.includes(field)), output)
  }
})

test('ESLint rejects unsafe combo scripts, malformed registrations and unsupported loading', t => {
  const { add, run } = workspace(t)
  const load = registration()
  const cases = {
    declaration: `const NS = 'global'; ${load}`,
    sideEffect: `${load}; boot()`,
    absent: `// ${load}`,
    conditional: `;(function () { if (ready) ${load} })()`,
    shadow: `;(function () { const window = fake; ${load} })()`,
    duplicate: `;(function () { ${load}; ${load} })()`,
    nested: registration(load),
    id: load.replace('NAME', 'wrong'),
    computed: load.replace("'NAME'", 'name'),
    spread: load.replace('id:', '...props, id:'),
    missingFactory: `window.__ModuleLoader__.load({id:'NAME'})`,
    invalidFactory: `window.__ModuleLoader__.load({id:'NAME', factory: false})`,
    duplicateFactory: load.replace('factory(', 'factory() {}, factory('),
    unlisted: registration("require('react/jsx-runtime')"),
    dynamic: registration('function render() { require(specifier) }'),
    alias: registration('const loadModule = require; loadModule(id)'),
    extra: registration("require('react', id)"),
    template: registration('require(`react`)'),
    commonjs: registration('module.exports = {}'),
    globalRequire: registration("require('node:fs')").replace('factory(require)', 'factory()'),
    import: `import './other.js'; ${load}`,
    export: `${load}; export {}`,
    lazy: registration('import(moduleName)'),
    meta: registration('const url = import.meta.url'),
  }
  for (const [dir, source] of Object.entries(cases)) add(dir, source)
  const results = JSON.parse(run('eslint', 1))
  for (const dir of Object.keys(cases)) {
    const file = results.find(result => result.filePath.endsWith(`/${dir}/client.js`))
    assert.ok(file?.messages.some(m => m.ruleId === 'client/registration'), `${dir}: ${JSON.stringify(file?.messages)}`)
  }
})
