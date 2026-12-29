import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { buffer } from 'node:stream/consumers'
import * as zlib from 'node:zlib'

// DeepSeek uses the streaming Messages protocol for both chat and auxiliary requests.
function reply(model, text) {
  return [
    { type: 'message_start', message: { id: randomUUID(), model, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
}

function responsesReply(model, text) {
  const item = { type: 'message', id: 'msg_verify', role: 'assistant', content: [] }
  const part = { type: 'output_text', text, annotations: [] }
  const response = { id: 'resp_verify', model, status: 'in_progress', output: [] }
  return [
    { type: 'response.created', response },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.content_part.added', output_index: 0, content_index: 0, part: { ...part, text: '' } },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item: { ...item, content: [part] } },
    { type: 'response.completed', response: { ...response, status: 'completed' } },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}

async function openWorkspace(page, workspace) {
  await page.getByRole('button', { name: 'Add workspace', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Select folder' })
  await dialog.getByRole('button', { name: 'Edit path' }).click()
  const path = dialog.getByRole('textbox', { name: 'Edit path' })
  await path.fill(workspace)
  await path.press('Enter')
  await dialog.getByRole('button', { name: 'Open', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}

export async function startModel({ workspace, env, getUrl }) {
  const turns = new Map()
  const server = createServer(async (request, response) => {
    const responses = request.url.endsWith('/responses')
    if (request.method !== 'POST' || !(responses || request.url.endsWith('/messages'))) {
      response.writeHead(404).end()
      return
    }
    try {
      const raw = await buffer(request)
      const body = JSON.parse(request.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(raw) : raw)
      const messages = responses ? body.input : body.messages
      // Session titles also include the user prompt. Only the agent gets tool schemas.
      const hasTools = body.tools?.length || (responses && messages.some(item => item.tools?.length))
      const turn = hasTools && messages.flatMap(message => message.content ?? [])
        .map(block => turns.get(block.text ?? block)).find(Boolean)
      if (turn) turn.request = body
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end((responses ? responsesReply : reply)(body.model, turn ? turn.reply : 'Verification'))
    } catch {
      response.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${server.address().port}`
  env.DEEPSEEK_API_KEY = 'verify-local-only'

  // Exchange the isolated Web launch URL once. Keep its cookie inside this worker.
  let cookie
  async function conversation({ preset, model, beforePrompt } = {}) {
    const url = new URL(getUrl())
    const signal = AbortSignal.timeout(15000)
    if (!cookie) {
      const login = await fetch(url, { redirect: 'manual', signal })
      cookie = login.headers.get('set-cookie')?.split(';')[0]
      if (!cookie) throw Error(`Web login failed: HTTP ${login.status}`)
    }
    async function call(method, request) {
      const rpcId = randomUUID()
      const response = await fetch(`${url.origin}/api/${method}`, {
        method: 'POST', redirect: 'error', signal, headers: { cookie, origin: url.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: { request } } }),
      })
      if (!response.ok) throw Error(`${method}: HTTP ${response.status}`)
      const data = await response.json()
      if (data.rpcId !== rpcId || !data.result?.ok) throw Error(`${method}: ${data.result?.error?.code ?? 'invalid RPC response'}`)
      return data.result.value
    }

    const session = await call('session/create', { cwd: workspace, agentPreset: preset })
    if (!session.sessionId || (preset && session.agentPreset !== preset)) throw Error('Session or preset not confirmed')
    const { sessionId } = session
    if (model) await call('session/selectModel', { sessionId, ...model })
    await beforePrompt?.({ listSkills: async () => (await call('skills/list', { sessionId })).skills })
    return capture(async (prompt, turn) => {
      const { accepted } = await call('session/prompt', { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] })
      if (!accepted) throw Error('Prompt not accepted')
      const { reason, output } = await call('session/wait', { sessionId, timeoutMs: 12000 })
      const replied = output.records.some(({ event }) => JSON.stringify(event.data).includes(JSON.stringify(turn.reply)))
      if (reason !== 'idle' || !replied) throw Error('Missing reply: ' + reason)
    })
  }

  async function capture(send) {
    const prompt = `verify-${randomUUID()}`
    const turn = { reply: `done-${randomUUID()}` }
    turns.set(prompt, turn)
    try {
      await send(prompt, turn)
      if (!turn.request) throw Error('No matching model request')
      return turn.request
    } finally { turns.delete(prompt) }
  }

  // Keep one web client per isolated host. The runner closes it after collecting diagnostics.
  let page
  async function webConversation(browser, { beforeSend, afterReply } = {}) {
    if (!page) {
      page = await browser.newPage({ locale: 'en-US', viewport: { width: 1680, height: 1000 } })
      page.setDefaultTimeout(15000)
      await page.goto(getUrl())
      await openWorkspace(page, workspace)
    } else {
      await page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' }).click()
    }
    // Wait for session creation to replace the picker and focus the new composer.
    const input = page.locator('[data-composer-input][contenteditable="true"]')
    await input.and(page.locator(':focus')).waitFor()
    await beforeSend?.({ page, input })
    return capture(async (prompt, turn) => {
      await input.fill(prompt)
      await input.press('Enter')
      await page.getByText(turn.reply, { exact: true }).first().waitFor()
      await afterReply?.({ page, input })
    })
  }

  async function close() {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  return { conversation, webConversation, close }
}
