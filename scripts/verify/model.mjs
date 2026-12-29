import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { text } from 'node:stream/consumers'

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
    if (request.method !== 'POST' || !request.url.endsWith('/messages')) {
      response.writeHead(404).end()
      return
    }
    try {
      const body = JSON.parse(await text(request))
      // Session titles also include the user prompt. Only the agent gets tool schemas.
      const turn = body.tools?.length && body.messages.flatMap(message => message.content)
        .map(block => turns.get(block.text)).find(Boolean)
      if (turn) turn.request = body
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(reply(body.model, turn ? turn.reply : 'Verification'))
    } catch {
      response.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${server.address().port}`
  env.DEEPSEEK_API_KEY = 'verify-local-only'

  // Keep one web client per isolated host. The runner closes it after collecting diagnostics.
  let page
  async function conversation(browser, { preset = 'Standard mode', beforeSend, afterReply } = {}) {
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
    const picker = page.getByTitle('Choose the agent preset for your new task')
    if ((await picker.innerText()).trim() !== preset) {
      await picker.click()
      await page.getByRole('menuitem').getByText(preset, { exact: true }).click()
      await picker.filter({ hasText: preset }).waitFor()
    }
    await beforeSend?.({ page, input })
    const prompt = `verify-${randomUUID()}`
    const turn = { reply: `done-${randomUUID()}` }
    turns.set(prompt, turn)
    await input.fill(prompt)
    await input.press('Enter')
    await page.getByText(turn.reply, { exact: true }).first().waitFor()
    turns.delete(prompt)
    await afterReply?.({ page, input })
    return turn.request
  }

  async function close() {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  return { conversation, close }
}
