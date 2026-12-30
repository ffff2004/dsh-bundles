import assert from 'node:assert/strict'
import test from 'node:test'

import { requestOptions } from './request.js'

test('removes only the body key and preserves session and request options', async () => {
  const options = { sessionId: 'session-123', cacheRetention: 'long', signal: new AbortController().signal }
  const wrapped = requestOptions(options)
  const body = { prompt_cache_key: 'session-123', model: 'gpt-5.6', input: [] }

  assert.equal(wrapped.sessionId, options.sessionId)
  assert.equal(wrapped.cacheRetention, options.cacheRetention)
  assert.equal(wrapped.signal, options.signal)
  await wrapped.onPayload(body, {})
  assert.equal(Object.hasOwn(body, 'prompt_cache_key'), false)
  assert.deepEqual(body, { model: 'gpt-5.6', input: [] })
})

test('supports missing options without disabling caching', async () => {
  const wrapped = requestOptions()
  assert.equal(Object.hasOwn(wrapped, 'cacheRetention'), false)
  assert.deepEqual(await wrapped.onPayload({ input: [] }, {}), { input: [] })
})

test('runs a mutating callback before removing the key', async () => {
  const model = { id: 'gpt-5.6' }
  const body = { prompt_cache_key: 'original' }
  const wrapped = requestOptions({
    onPayload(payload, receivedModel) {
      assert.equal(receivedModel, model)
      payload.prompt_cache_key = 'overridden'
      payload.store = false
    },
  })

  assert.deepEqual(await wrapped.onPayload(body, model), { store: false })
})

test('uses an async callback replacement and removes its key', async () => {
  const replacement = { prompt_cache_key: 'replacement', input: ['updated'] }
  const wrapped = requestOptions({ onPayload: async () => replacement })

  assert.deepEqual(await wrapped.onPayload({ prompt_cache_key: 'original' }, {}), { input: ['updated'] })
})

test('propagates callback failures', async () => {
  const error = new Error('callback failed')
  const wrapped = requestOptions({ onPayload: async () => { throw error } })

  await assert.rejects(wrapped.onPayload({}, {}), candidate => candidate === error)
})

test('an existing hosted search policy in a replacement payload takes precedence', async () => {
  const tools = [{ type: 'web_search', external_web_access: false }]
  const request = requestOptions({ onPayload: async () => ({ tools }) }, 'live')
  assert.deepEqual(await request.onPayload({}), { tools, include: ['web_search_call.results'] })
})

test('preserves existing include fields and requests results exactly once', async () => {
  const payload = { include: ['reasoning.encrypted_content'] }
  await requestOptions({}, 'cached').onPayload(payload)
  await requestOptions({}, 'live').onPayload(payload)
  assert.deepEqual(payload.include, ['reasoning.encrypted_content', 'web_search_call.results'])
})
