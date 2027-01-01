import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'

import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm'

import { apply, Config } from './index.js'

test('quota threshold defaults to 10 and accepts only whole percentages including zero', () => {
  assert.equal(Config({}).quotaThreshold.get(), 10)
  for (const quotaThreshold of [0, 100]) assert.equal(Config({ quotaThreshold }).quotaThreshold.get(), quotaThreshold)
  for (const quotaThreshold of [-1, 2.5, 101]) assert.throws(() => Config({ quotaThreshold }))
})

test('only this route’s loop calls wait before dispatch and can be released, cancelled or disabled', { timeout: 5000 }, async t => {
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-live-guard-'))
  t.after(() => rm(codexHome, { recursive: true, force: true }))
  await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'fake', account_id: 'account' } }))
  const usage = t.mock.method(globalThis, 'fetch', async () => Response.json({
    plan_type: 'plus',
    rate_limit: { primary_window: { used_percent: 95, limit_window_seconds: 18000, reset_after_seconds: 600 } },
  }))
  const config = Config({ route: 'custom', codexHome, watch: false })
  const listeners = new Map()
  const routes = new Map()
  apply({
    llm: { registerAdapter: () => ({ replace() {} }) },
    logger: { info() {}, warn() {}, error() {} },
    effect: setup => t.after(setup()),
    on: (event, listener) => listeners.set(event, listener),
    inject: (_, mount) => mount({ connection: { fetch: { register: route => routes.set(route.path, route) } } }),
  }, config)

  const route = routes.get('/api/codex-live/quota/guard')
  const guard = async ticket => {
    const url = `http://localhost${route.path}`
    const request = ticket ? new Request(url, {
      method: 'POST', body: JSON.stringify({ sessionId: 's', ticket }),
    }) : new Request(`${url}?sessionId=s`)
    assert.ok(route.methods.includes(request.method))
    const response = await route.fetch(request)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }
  const waitForHold = async () => {
    for (;;) {
      const status = await guard()
      if (status.blocked) return status
      await setImmediate(undefined, { signal: t.signal })
    }
  }
  const next = t.mock.fn(() => ['chunk'])
  const stream = request => Array.fromAsync(listeners.get('llm/stream')(request, next))
  const request = { provider: 'custom', sessionId: 's' }
  assert.deepEqual(await stream(markAgentLoopRequest({ ...request, provider: 'elsewhere' })), ['chunk'])
  assert.deepEqual(await stream({ ...request, purpose: 'title' }), ['chunk'])
  assert.deepEqual(await stream(request), ['chunk'])
  assert.equal(usage.mock.callCount(), 0)
  next.mock.resetCalls()

  const first = stream(markAgentLoopRequest({ ...request }))
  const hold = await waitForHold()
  assert.deepEqual(await guard('stale'), hold)
  assert.equal(next.mock.callCount(), 0)
  assert.deepEqual(await guard(hold.ticket), { blocked: false, ticket: null })
  assert.deepEqual(await first, ['chunk'])

  const controller = new AbortController()
  const second = stream(markAgentLoopRequest({ ...request, signal: controller.signal }))
  await waitForHold()
  controller.abort()
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(next.mock.callCount(), 1)
  assert.deepEqual(await guard(), { blocked: false, ticket: null })

  const third = stream(markAgentLoopRequest({ ...request }))
  await waitForHold()
  config.quotaThreshold = Config({ quotaThreshold: 0 }).quotaThreshold
  listeners.get('loader/volatile-update')([['quotaThreshold']])
  assert.deepEqual(await third, ['chunk'])
  assert.equal(next.mock.callCount(), 2)
})
