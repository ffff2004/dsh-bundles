import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

export default async function verify({ browserTest, url, test, conversation, restart, workspace }) {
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

  const model = { provider: 'codex-live', model: 'gpt-5.4' }
  const home = join(process.env.HOME, 'verification-codex')
  const patch = disabled => ({ baseUrl }) => JSON.stringify([
    { id: 'codex-live', config: { baseUrl, codexHome: home, watch: false } },
    { id: 'codex-apps', disabled },
  ])

  await test('Codex mode sends model and workspace instructions with the scoped tool SDK', async () => {
    await mkdir(home)
    const claims = { 'https://api.openai.com/auth': { chatgpt_account_id: 'verify' } }
    const token = 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture'
    await writeFile(join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: token } }))
    await writeFile(join(home, 'models_cache.json'), JSON.stringify({ models: [
      { slug: model.model, visibility: 'list', base_instructions: 'VERIFY_MODEL_GUIDANCE' },
    ] }))
    await writeFile(join(workspace, 'AGENTS.md'), 'VERIFY_WORKSPACE_GUIDANCE')
    await restart(patch(false))
    const body = await conversation({ preset: 'codex', model })
    const input = JSON.stringify(body.input)
    assert.match(input, /VERIFY_MODEL_GUIDANCE/)
    assert.match(input, /VERIFY_WORKSPACE_GUIDANCE/)
    assert.match(input, /exec_command/)
    assert.match(input, /codex_apps_call/)
    const tools = [...body.tools ?? [], ...body.input.flatMap(item => item.tools ?? [])]
    assert.ok(tools.some(tool => tool.name === 'run_code'))
  })

  await test('Standard mode does not inherit Codex instructions or Apps tools', async () => {
    const body = await conversation({ preset: 'standard', model })
    assert.doesNotMatch(JSON.stringify(body), /VERIFY_MODEL_GUIDANCE|codex_apps_call/)
  })

  await test('Codex mode remains usable without the Apps bridge', async () => {
    await restart(patch(true))
    const input = JSON.stringify((await conversation({ preset: 'codex', model })).input)
    assert.match(input, /exec_command/)
    assert.doesNotMatch(input, /codex_apps_call|local_video/)
  })
}
