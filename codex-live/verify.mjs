import assert from 'node:assert/strict'

export default async function verify({ browserTest, url, webConversation }) {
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

  await browserTest('Codex cloud search persists a mode change from plugin settings', async browser => {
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
    await mode.selectOption('cached')
    await page.waitForFunction(() => document.querySelector('select:enabled option[value="cached"]:checked'))
    await page.reload()
    assert.equal(await (await open()).inputValue(), 'cached')
    await page.close()
  })

  await browserTest('Codex quota opens from the input bar', async browser => {
    // Match the isolated model provider; no real Codex credential or upstream calls.
    browser.once('context', context => {
      void context.route('**/api/codex-live/quota?routeOnly=1', route =>
        route.fulfill({ json: { route: 'deepseek-official' } }))
      void context.route('**/api/codex-live/quota', route => route.fulfill({ json: {
        status: 'ok', plan: 'Test', email: '', fetchedAt: Date.now(), credits: { availableCount: 0, items: [] },
        windows: [{ limitSeconds: 18000, remainingPercent: 10 }, { limitSeconds: 604800, remainingPercent: 75 }],
      } }))
    })
    await webConversation({
      async afterReply({ page }) {
        await page.getByText('5h 10%, 7d 75%', { exact: true }).click()
        await page.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Codex quota' }).waitFor()
      },
    })
  })
}
