import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import test from 'node:test'
import * as zlib from 'node:zlib'

import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'
import { apply, Config } from './index.js'

const result = { type: 'url', url: 'https://example.org', title: 'Example',
  snippet: '\uE200cite\uE202turn0search0\uE201 [wordlim: 200] ' + '内容'.repeat(12000), extra: { rank: 1 } }
const results = [result, { ...result, title: 'Second' }, result]

async function requestSearchTools(t, webSearch, capability, { agents, sessionId, purpose, unfinished } = {}) {
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-live-search-'))
  t.after(() => rm(codexHome, { recursive: true, force: true }))
  const slug = 'gpt-6.3-astra'
  const claims = { 'https://api.openai.com/auth': { chatgpt_account_id: 'test' } }
  const token = 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture'
  await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: token } }))
  await writeFile(join(codexHome, 'models_cache.json'), JSON.stringify({
    models: [{ slug, visibility: 'list', web_search_tool_type: capability }],
  }))

  let body
  let headers
  const server = createServer(async (request, response) => {
    headers = request.headers
    const raw = await buffer(request)
    body = JSON.parse(request.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(raw) : raw)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const item = { type: 'web_search_call', id: 'ws1', status: 'completed', results, action: { type: 'search', query: 'DSH' } }
    const part = { type: 'output_text', text: 'Found DSH.', annotations: [] }
    const message = { type: 'message', id: 'msg1', role: 'assistant', content: [part] }
    const events = [
      { type: 'response.web_search_call.searching', item_id: item.id },
      ...unfinished ? [] : [{ type: 'response.output_item.done', item }],
      { type: 'response.output_item.added', item: { ...message, content: [] } },
      { type: 'response.content_part.added', part: { ...part, text: '' } },
      { type: 'response.output_text.delta', delta: part.text },
      { type: 'response.output_item.done', item: message },
      { type: 'response.completed', response: { status: 'completed', output: unfinished ? [message] : [item, message] } },
    ]
    response.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  const baseUrl = `http://127.0.0.1:${server.address().port}`
  // Exercise the HTTP transport only, and never send a fixture to a real provider.
  t.mock.method(globalThis, 'WebSocket', () => { throw Error('HTTP only') })
  const fetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const { pathname } = new URL(url)
    assert.ok(pathname.endsWith('/responses'))
    return fetch(baseUrl + pathname, init)
  })
  const config = Config({ codexHome, watch: false, baseUrl, webSearch })
  const adapter = await new Promise((resolve, reject) => {
    apply({
      llm: { registerAdapter: (_, registered) => ({ replace: () => resolve(registered) }) },
      inject() {},
      on() {},
      effect: setup => t.after(setup()),
      get: key => key === 'agents' ? agents : undefined,
      logger: { info() {}, warn() {}, error: (_, error) => reject(error) },
    }, config)
  })
  const call = sessionId ? await adapter.prepareCall(config.route, slug) : adapter
  const chunks = await Array.fromAsync(call.stream({
    sessionId, purpose, provider: config.route, model: slug, signal: AbortSignal.timeout(5000),
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Search the web' }] }],
    tools: [{ name: 'run_code', description: 'Run code', parameters: { type: 'object' } }],
  }))
  assert.ok(body, JSON.stringify(chunks))
  assert.equal(body.include?.includes('web_search_call.results') ?? false, webSearch !== 'disabled' && !!capability)
  assert.equal(headers['x-codex-live-auxiliary'], undefined)
  assert.equal(chunks.find(chunk => chunk.type === 'finish')?.reason.kind, 'stop', JSON.stringify(chunks))
  assert.ok(!chunks.some(chunk => chunk.blockType === 'tool-call'), JSON.stringify(chunks))
  const tools = [...body.tools ?? [], ...body.input.flatMap(item => item.tools ?? [])]
  assert.ok(tools.some(tool => tool.name === 'run_code'), JSON.stringify(tools))
  return (body.tools ?? []).filter(tool => tool.type === 'web_search')
}

for (const [mode, externalAccess] of [['live', true], ['cached', false]]) {
  test(`${mode} search sets external access and preserves local tools`, async t => {
    const search = await requestSearchTools(t, mode, 'text_and_image')
    assert.deepEqual(search.map(tool => tool.external_web_access), [externalAccess])
  })
}

test('disabled search omits web search even on a capable model', async t => {
  assert.deepEqual(await requestSearchTools(t, 'disabled', 'text_and_image'), [])
})

test('live search omits web search without a model capability marker', async t => {
  assert.deepEqual(await requestSearchTools(t, 'live'), [])
})

function conversation() {
  const data = new ArraySessionData({ header: { id: 'current' }, events: [], inheritedEventCount: 0 })
  const session = Session.fromData(data, { mode: 'create' })
  const turn = session.append('turn/start', { turn: 3 })
  const step = session.append('step/start', { turn: 3, step: 2 })
  const agent = { id: session.id, session }
  const agents = {
    currentInitiator: () => agent,
    get: id => id === session.id ? agent : undefined,
    turnBoundaryOf: () => ({ openTurnStartSeq: turn.seq, lastStepBoundary: { kind: 'start', seq: step.seq } }),
  }
  return { agents, session, sessionId: session.id }
}

test('hosted search is durable presentation data on the initiating step, not a local tool or message', async t => {
  const current = conversation()
  await requestSearchTools(t, 'live', 'text', current)
  const records = await current.session.readEvents(2)
  assert.deepEqual(records.map(event => [event.type, event.ignorable, event.data.status]), [
    ['plugin:codex-live/search', true, 'running'],
    ['plugin:codex-live/search', true, 'completed'],
  ])
  assert.deepEqual(records[1].data, {
    turn: 3, step: 2, callId: records[0].data.callId, action: 'search', queries: ['DSH'], status: 'completed', results,
  })
  assert.deepEqual(current.session.deriveMessages(), [])
})

test('a search left open when the model finishes is settled on its original step', async t => {
  const current = conversation()
  await requestSearchTools(t, 'cached', 'text', { ...current, unfinished: true })
  const records = await current.session.readEvents(2)
  assert.deepEqual(records.map(event => event.data.status), ['running', 'failed'])
  assert.deepEqual(records[1].data, { ...records[0].data, status: 'failed' })
})

for (const request of [{ sessionId: 'child' }, { purpose: 'session-title' }, { agents: undefined }]) {
  test(`no search records for unrelated requests: ${Object.keys(request)}`, async t => {
    const current = conversation()
    await requestSearchTools(t, 'live', 'text', { ...current, ...request })
    assert.deepEqual(await current.session.readEvents(2), [])
  })
}
