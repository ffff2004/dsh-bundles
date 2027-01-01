import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, Config } from './index.js'

test('a cache-discovered vision model supplies a usable image request target', async (t) => {
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-live-image-'))
  t.after(() => rm(codexHome, { recursive: true, force: true }))
  const slug = 'gpt-6.3-astra'
  await writeFile(join(codexHome, 'models_cache.json'), JSON.stringify({
    models: [{ slug, visibility: 'list', input_modalities: ['text', 'image'] }],
  }))

  const config = Config({ codexHome, watch: false })
  const adapter = await new Promise((resolve, reject) => {
    apply({
      llm: {
        registerAdapter: (_, registered) => ({ replace: () => resolve(registered) }),
      },
      inject() {},
      on() {},
      effect: setup => t.after(setup()),
      logger: { info() {}, warn() {}, error: (_, error) => reject(error) },
    }, config)
  })
  const target = adapter.imageRequestTarget(config.route, slug, { width: 640, height: 480 })
  assert.ok(Number.isSafeInteger(target.maxImageBytes) && target.maxImageBytes > 0)
  assert.ok(Number.isSafeInteger(target.imageTargetBytes) && target.imageTargetBytes > 0)
  assert.ok(target.imageTargetBytes <= target.maxImageBytes)
})
