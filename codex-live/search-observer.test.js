import assert from 'node:assert/strict'
import test from 'node:test'
import { observeSearch } from './search-observer.js'

const item = (id, action) => ({ type: 'web_search_call', id, action, status: 'completed' })
const done = item => ({ type: 'response.output_item.done', item })

test('one card per hosted call, with late queries and only public source fields', () => {
  const cards = []
  const { options: { onProviderStreamEvent: send }, close } = observeSearch({}, card => cards.push(card))
  send({ type: 'response.output_item.added', item: { type: 'web_search_call', id: 'a', status: 'in_progress' } })
  for (const stage of ['in_progress', 'searching', 'completed']) {
    send({ type: `response.web_search_call.${stage}`, item_id: 'a' })
  }
  const action = { type: 'search', query: 'one', queries: ['one', 'two'], sources: [
    { url: 'https://example.org', title: 'Example', body: 'private' }, { url: 'javascript:void(0)' },
  ] }
  send(done(item('a', action)))
  send({ type: 'response.completed', response: { output: [item('a', action), item('b', action)] } })
  close('failed')
  assert.deepEqual(cards.map(card => card.status), ['running', 'completed', 'completed'])
  assert.notEqual(cards[1].callId, cards[2].callId)
  assert.deepEqual(cards[1], {
    callId: cards[0].callId, status: 'completed', action: 'search', queries: ['one', 'two'],
    sources: [{ url: 'https://example.org', title: 'Example' }],
  })
})

test('page operations, failure and cancellation are independent', () => {
  const cards = new Map()
  const { options: { onProviderStreamEvent: send }, close } = observeSearch({}, card => cards.set(card.callId, card))
  const url = 'https://example.org'
  send(done(item('1', { type: 'open_page', url })))
  send(done(item('2', { type: 'find_in_page', url, pattern: 'hello' })))
  send({ type: 'response.web_search_call.failed', item_id: '3' })
  send({ type: 'response.web_search_call.searching', item_id: '4' })
  send(done({ type: 'function_call', id: '5' }))
  close('cancelled')
  assert.deepEqual(Array.from(cards.values(), ({ callId, ...data }) => data), [
    { action: 'open_page', url, status: 'completed' },
    { action: 'find_in_page', url, pattern: 'hello', status: 'completed' },
    { action: 'search', status: 'failed' },
    { action: 'search', status: 'cancelled' },
  ])
})

test('presentation errors do not block existing provider callbacks', () => {
  const options = { onProviderStreamEvent: event => event.type }
  const observer = observeSearch(options, () => { throw Error('session closed') })
  const event = done(item('1', { type: 'search', query: 'one' }))
  assert.equal(observer.options.onProviderStreamEvent(event), event.type)
})
