import assert from 'node:assert/strict'

export default async function verify({ browserTest, webConversation, workspace, url }) {
  await browserTest('Code opens from the right sidebar and reaches the authenticated Host', async () => {
    const endpoint = new URL('code-server/_dsh/start', url)
    assert.equal((await fetch(endpoint)).status, 401)
    await webConversation({
      async afterReply({ page }) {
        await page.getByRole('button', { name: 'Open right sidebar' }).click()
        const [result] = await Promise.all([
          page.waitForResponse(endpoint.href),
          page.getByRole('button', { name: 'Code', exact: true }).click(),
        ])
        // The isolated verifier normally has no code-server on PATH.
        if (result.status() === 503) {
          const { error } = await result.json()
          assert.equal(error, 'code-server executable not found')
          await page.getByText(error, { exact: true }).waitFor()
          await page.getByRole('button', { name: 'Retry', exact: true }).waitFor()
          return
        }
        assert.equal(result.status(), 204)
        const editor = page.locator('iframe[title="Code"]')
        await editor.waitFor()
        const target = new URL(await editor.getAttribute('src'), url)
        assert.equal(target.origin, endpoint.origin)
        assert.equal(target.searchParams.get('folder'), workspace)
      },
    })
  })
}
