import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, Config, inject } from './index.js'

test('without connection, the model selector follows atomic Codex cache updates', { timeout: 5000 }, async (t) => {
  assert.ok(!inject.includes('connection'), 'connection must not be a required Host service')
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-live-catalog-'))
  const config = Config({ codexHome, route: 'test-codex', watch: true })
  const updates = new EventEmitter()
  const disposers = []
  t.after(async () => {
    for (const dispose of disposers) dispose()
    await rm(codexHome, { recursive: true, force: true })
  })
  const publish = async (slug) => {
    const temp = join(codexHome, 'cache.tmp')
    await writeFile(temp, JSON.stringify({ models: [
      { slug, visibility: 'list' },
      { slug: 'test-hidden', visibility: 'hide' },
    ] }))
    await rename(temp, join(codexHome, 'models_cache.json'))
  }
  await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'fixture' } }))
  await publish('test-first')
  const startup = once(updates, 'catalog')
  apply({
    llm: {
      registerAdapter: (_, adapter) => ({ replace: () => updates.emit('catalog', adapter) }),
    },
    provide() {},
    inject() {},
    effect: setup => disposers.push(setup()),
    logger: { info() {}, warn() {}, error: (_, error) => updates.emit('error', error) },
  }, config)

  const ids = async ([adapter]) => (await adapter.listModels(config.route)).map(model => model.id)
  assert.deepEqual(await ids(await startup), ['test-first'])
  const refreshed = once(updates, 'catalog')
  await publish('test-next')
  assert.deepEqual(await ids(await refreshed), ['test-next'])
})
