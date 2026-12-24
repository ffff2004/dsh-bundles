import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { base, fixture, json, packages, passes, policyErrors, rejects } from './dependency-fixture.mjs'

const invalid = [
  ['shared dependency', p => { p.dependencies['@deepseek-ai/dsh-llm'] = p.devDependencies['@deepseek-ai/dsh-llm'] }, /shared-instance packages belong/u],
  ['shared optional dependency', p => { p.optionalDependencies = { '@deepseek-ai/dsh-llm': '1.3.0-beta.4' } }, /shared-instance packages belong/u],
  ['missing peer', p => { delete p.peerDependencies['@deepseek-ai/dsh-llm'] }, /requires both peerDependencies/u],
  ['missing dev', p => { delete p.devDependencies['@deepseek-ai/dsh-llm'] }, /requires both peerDependencies/u],
  ['nonexact dev', p => { p.devDependencies['@deepseek-ai/dsh-llm'] = '^1.3.0-beta.4' }, /must be an exact SemVer/u],
  ['dev outside peer', p => { p.peerDependencies['@deepseek-ai/dsh-llm'] = '>=1.4.0 <2.0.0' }, /does not satisfy peer/u],
  ['missing engines', p => { delete p.engines }, /engines.dsh must be a non-empty valid SemVer range/u],
  ['missing dsh engine', p => { p.engines = { node: '>=24' } }, /engines.dsh must be a non-empty valid SemVer range/u],
  ['invalid engine', p => { p.engines.dsh = 'not-a-range' }, /engines.dsh must be a non-empty valid SemVer range/u],
  ['empty engine', p => { p.engines.dsh = '' }, /engines.dsh must be a non-empty valid SemVer range/u],
  ['nonstring engine', p => { p.engines.dsh = 42 }, /engines.dsh must be a non-empty valid SemVer range/u],
  ['invalid peer', p => { p.peerDependencies['@deepseek-ai/dsh-llm'] = 'not-a-range' }, /invalid peer range/u],
  ['empty peer', p => { p.peerDependencies['@deepseek-ai/dsh-llm'] = '' }, /invalid peer range/u],
  ['nonstring peer', p => { p.peerDependencies['@deepseek-ai/dsh-llm'] = 42 }, /invalid peer range/u],
  ['dsh peer replacing engines', p => { p.peerDependencies['@deepseek-ai/dsh'] = '*' }, /Use engines.dsh, not a dsh peer/u],
  ['unknown scoped classification', p => { p.devDependencies['@deepseek-ai/new-host'] = '1.0.0' }, /classify explicitly/u],
]
test('semantic CLI rejects invalid declarations in each bundle', t => {
  const manifests = packages(invalid)
  invalid.forEach(([, change], i) => change(manifests[i]))
  const diagnostics = policyErrors(fixture(t, manifests))
  invalid.forEach(([title, , pattern], i) => assert.match(diagnostics(i), pattern, title))
})

test('cordis ctx contract is scoped to codex-live, exact 4.0.5 is not DSH 0.x', t => {
  const pkg = base()
  pkg.name = '@ffff2004-dsh-packages/codex-live'
  pkg.peerDependencies['@deepseek-ai/cordis'] = '4.0.5'
  pkg.devDependencies['@deepseek-ai/cordis'] = '4.0.5'
  passes(fixture(t, [pkg]), 'policy')
  pkg.name = '@ffff2004-dsh-packages/not-codex-live'
  rejects(fixture(t, [pkg]), 'policy', /cordis: unused peer/u)
  pkg.name = '@ffff2004-dsh-packages/codex-live'
  delete pkg.peerDependencies['@deepseek-ai/cordis']
  rejects(fixture(t, [pkg]), 'policy', /stale unused-peer host contract/u)
})

test('bundles may use different runtime and dev versions with disjoint peer ranges', t => {
  const a = base()
  const b = base()
  b.name = '@ffff2004-dsh-packages/other'
  b.dependencies['@deepseek-ai/schemastery'] = '3.18.4'
  b.peerDependencies['@deepseek-ai/dsh-llm'] = '^2.0.0'
  b.devDependencies['@deepseek-ai/dsh-llm'] = '2.1.0'
  const root = fixture(t, [a, b])
  passes(root, 'eslint')
  passes(root, 'policy')

  b.devDependencies['@deepseek-ai/dsh-llm'] = a.devDependencies['@deepseek-ai/dsh-llm']
  json(join(root, 'bundle-1/package.json'), b)
  rejects(root, 'policy', /does not satisfy peer/u)
})

const versions = [
  ['raised minimum and new prerelease dev', '>=2.4.0 <3.0.0-0', '>=2.5.0-rc.2 <3.0.0-0', '2.5.0-rc.3'],
  ['tightened package range', '~1.3.2', '>=1.3.2 <1.3.4', '1.3.3'],
  ['wildcard ranges', '*', '*', '4.0.0-next.1'],
  ['cross-minor compatibility', '>=0.1.0 <0.8.0', '>=0.3.0 <0.7.0', '0.6.0'],
  ['equal engine and peer floors', '>=1.3.0-beta.2 <2.0.0-0', '>=1.3.0-beta.2 <2.0.0-0', '1.3.0-beta.4'],
]
const prereleases = [
  ['>=1.6.0-beta.2 <1.7.0-0', '1.6.0-beta.1', false],
  ['>=1.6.0-beta.2 <1.7.0-0', '1.6.0-beta.2', true],
  ['>=1.6.0-beta.2 <1.7.0-0', '1.6.0-beta.3', true],
  ['>=1.6.0-beta.2 <1.7.0-0', '1.6.0', true],
  ['>=1.6.0-beta.2 <1.7.0-0', '1.6.1-rc.1', true],
  ['>=1.6.0-beta.2 <1.7.0-0', '1.7.0-0', false],
  ['>=1.6.0-beta.2 <1.7.0-0', '1.7.0-rc.1', false],
  ['>=1.6.0-beta.2 <1.7.0-0', '1.7.0', false],
  ['>=1.6.0-beta.2 <1.7.0', '1.7.0-rc.1', true],
]
for (const satisfied of [true, false]) {
  test(`semantic CLI ${satisfied ? 'accepts compatible' : 'rejects incompatible'} versions including prereleases`, t => {
    const cases = prereleases.filter(([, , matches]) => matches === satisfied)
      .map(([peer, dev]) => [dev + ' vs ' + peer, base().engines.dsh, peer, dev])
    if (satisfied) cases.push(...versions)
    const manifests = packages(cases)
    cases.forEach(([, engine, peer, dev], i) => {
      const pkg = manifests[i]
      pkg.engines.dsh = engine
      pkg.peerDependencies['@deepseek-ai/dsh-llm'] = peer
      pkg.devDependencies['@deepseek-ai/dsh-llm'] = dev
    })
    const root = fixture(t, manifests)
    if (satisfied) return passes(root, 'policy')
    const diagnostics = policyErrors(root)
    cases.forEach(([title], i) => assert.match(diagnostics(i), /does not satisfy peer/u, title))
  })
}
