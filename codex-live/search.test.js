import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import test from 'node:test'
import * as zlib from 'node:zlib'

import { apply, Config } from './index.js'

async function requestSearchTools(t, webSearch, capability) {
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
  const server = createServer(async (request, response) => {
    const raw = await buffer(request)
    body = JSON.parse(request.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(raw) : raw)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n')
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
      logger: { info() {}, warn() {}, error: (_, error) => reject(error) },
    }, config)
  })
  const chunks = await Array.fromAsync(adapter.stream({
    provider: config.route, model: slug, signal: AbortSignal.timeout(5000),
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Search the web' }] }],
    tools: [{ name: 'run_code', description: 'Run code', parameters: { type: 'object' } }],
  }))
  assert.ok(body, JSON.stringify(chunks))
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
