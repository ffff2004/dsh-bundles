import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerSkills } from './skills.js'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'codex-skills-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  async function skill(base, name) {
    const path = join(home, base, name)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'SKILL.md'), `---\nname: ${name}\ndescription: Test skill\n---\nRun ${name}.`)
    return path
  }
  function provider(config) {
    let registered
    registerSkills({ skills: { registerProvider(create) { registered = create() } }, logger: { warn: () => {} } }, home, config)
    return registered
  }
  return { home, skill, provider }
}

test('Codex skills respect disable rules, resource directories, and remote-only hosts', async t => {
  const { skill, provider } = await fixture(t)
  const root = await skill('skills', 'Example_One')
  const off = await skill('skills', 'off')
  await skill('skills', 'disabled')
  await skill('skills/.system', 'bundled')
  const catalog = provider({ skills: { bundled: { enabled: false }, config: [
    { path: join(off, 'SKILL.md'), enabled: false }, { name: 'disabled', enabled: false },
  ] } })
  assert.deepEqual(await catalog.list({ host: 'remote', hostIsOnlyMachine: true }), [])
  const entries = await catalog.list()
  assert.deepEqual(entries.map(entry => entry.name), ['example-one'])
  const result = await catalog.get(entries[0])
  assert.equal(result.content, 'Run Example_One.')
  assert.deepEqual(result.resourceBase, { kind: 'directory', path: root })
})

test('only enabled standalone plugins advertise skills, using the active installed version', async t => {
  const { home, skill, provider } = await fixture(t)
  for (const [name, version, label] of [
    ['present', '1.9.0', 'stale'], ['present', '1.10.0', 'active'], ['hidden', 'local', 'disabled'], ['remote', '1.0.0', 'app'],
  ]) {
    const base = join('plugins', 'cache', 'example', name, version)
    await skill(join(base, 'skills'), label)
    const manifest = join(home, base, '.codex-plugin')
    await mkdir(manifest)
    await writeFile(join(manifest, 'plugin.json'), JSON.stringify({ name, skills: './skills/' }))
    if (name === 'remote') await writeFile(join(home, base, '.app.json'), '{}')
  }
  const catalog = provider({ plugins: {
    'present@example': { enabled: true },
    'hidden@example': { enabled: false },
    'remote@example': { enabled: true },
  } })
  assert.deepEqual((await catalog.list()).map(entry => entry.name), ['active'])
})
