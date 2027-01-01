import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { zstdDecompressSync } from 'node:zlib'

// A tool round trip forces a second model request within the first turn.
function reply(call) {
  const text = call ? `verified-reply-${call}` : 'Verification'
  const item = call === 1
    ? { type: 'function_call', id: 'fc_verify', call_id: 'call_verify', name: 'run_code',
        arguments: JSON.stringify({ code: 'inspect(42)' }), status: 'completed' }
    : { type: 'message', id: `msg_${call}`, role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }] }
  return [
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: `resp_${call}`, status: 'completed', output: [item] } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
}

export async function beforeBoot({ home, profile, defer }) {
  const codex = join(home, '.codex')
  await mkdir(codex)
  const fixture = { used: 95, calls: 0, codex }
  const server = createServer(async (req, res) => {
    if (req.url === '/wham/usage') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ rate_limit: { primary_window: {
        used_percent: fixture.used, limit_window_seconds: 18000, reset_after_seconds: 600,
      } } }))
    } else if (req.method === 'POST' && req.url === '/codex/responses') {
      const raw = await buffer(req)
      const body = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(raw) : raw)
      // Title requests have no tools. Codex can declare tools inline in the history.
      const agent = body.tools?.length || body.input.some(item => item.tools?.length)
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(reply(agent ? ++fixture.calls : 0))
    } else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  defer(() => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    return closed
  })
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'agent-default-model', config: { provider: 'codex-live', model: 'gpt-5.6-luna' } },
    { id: 'codex-live', config: { baseUrl: `http://127.0.0.1:${server.address().port}` } },
  ]))
  return fixture
}

export default async function verify({ browserTest, url, openWebSession, fixture }) {
  await browserTest('Codex quota shows the missing credential and retries a fresh read', async browser => {
    const page = await browser.newPage({ locale: 'en-US' })
    const { origin } = new URL(url)
    // First-run onboarding can close Settings when the session list arrives.
    await page.goto(url)
    await page.getByText('No sessions yet', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Account menu', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const notice = settings.getByRole('region', { name: 'Codex quota' }).getByRole('status')

    async function checkRead(query, action) {
      const [response] = await Promise.all([
        page.waitForResponse(`${origin}/api/codex-live/quota${query}`),
        action(),
      ])
      assert.equal(response.status(), 200)
      const { status, authPath } = await response.json()
      assert.equal(status, 'no-credential')
      assert.ok(authPath.endsWith('/auth.json'))
      await notice.getByText('No Codex login credential was found.', { exact: true }).waitFor()
      await notice.getByText(`Credential file: ${authPath}`, { exact: true }).waitFor()
    }

    // With no account section, opening Settings can already select Codex quota.
    await checkRead('', async () => {
      await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
      await settings.getByRole('button', { name: 'Codex quota' }).click()
    })
    await checkRead('?refresh=1', () => notice.getByRole('button', { name: 'Retry' }).click())
    await page.close()
  })

  await browserTest('Codex guard holds two turns until manual release and quota recovery respectively', async () => {
    const claims = { 'https://api.openai.com/auth': { chatgpt_account_id: 'verify' } }
    const access_token = `test.${Buffer.from(JSON.stringify(claims)).toString('base64')}.test`
    await writeFile(join(fixture.codex, 'auth.json'), JSON.stringify({ tokens: { account_id: 'verify', access_token } }))
    const { page, input } = await openWebSession()
    await page.getByText('5h 5%', { exact: true }).waitFor()
    const play = page.getByRole('button', { name: /Low quota/ })
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true })
    for (const turn of [1, 2]) {
      await input.fill(`Check quota ${turn}`)
      await input.press('Enter')
      await play.waitFor()
      assert.equal(fixture.calls, turn === 1 ? 0 : 2)
      assert.ok((await play.boundingBox()).x < (await refresh.boundingBox()).x)
      if (turn === 1) await play.click()
      else {
        fixture.used = 0
        await refresh.click()
      }
      await play.waitFor({ state: 'hidden' })
      await page.getByText(`verified-reply-${turn + 1}`, { exact: true }).waitFor()
      assert.equal(fixture.calls, turn + 1)
    }
    await page.getByText('5h 100%', { exact: true }).click()
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Codex quota' }).waitFor()
  })

  await browserTest('Codex plugin settings persist the quota threshold and cloud search mode', async browser => {
    const page = await browser.newPage({ locale: 'en-US' })
    await page.goto(url)
    async function open() {
      await page.getByRole('button', { name: 'Plugins', exact: true }).click()
      await page.getByText('OpenAI Codex (live)', { exact: true }).first().click()
      const mode = page.getByRole('combobox', { name: 'Codex cloud search' })
      await mode.waitFor()
      return mode
    }
    const mode = await open()
    assert.equal(await mode.inputValue(), 'disabled')
    const threshold = page.getByRole('spinbutton', { name: 'Codex quota threshold (%, 0 disables)' })
    assert.equal(await threshold.inputValue(), '10')
    await threshold.fill('0')
    await threshold.blur()
    await page.waitForFunction(() => [...document.querySelectorAll('input[type=number]:enabled')].some(input => input.value === '0' && input.max === '100'))
    await mode.selectOption('cached')
    await page.waitForFunction(() => document.querySelector('select:enabled option[value="cached"]:checked'))
    await page.reload()
    assert.equal(await (await open()).inputValue(), 'cached')
    assert.equal(await threshold.inputValue(), '0')
    await page.close()
  })
}
