import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

export default async function verify({ browserTest, workspace, webConversation }) {
  await browserTest('No GitHub entry appears without a remote', async () => {
    const isLinks = response => new URL(response.url()).pathname === '/api/github-link'
    let received
    function capture(response) {
      if (isLinks(response)) received = response
    }
    await webConversation({
      // The session header can finish loading before the model replies.
      beforeSend({ page }) { page.on('response', capture) },
      async afterReply({ page }) {
        page.off('response', capture)
        const response = received ?? await page.waitForResponse(isLinks)
        assert.equal(response.status(), 200)
        assert.deepEqual(await response.json(), { links: [] })
        assert.equal(await page.getByRole('link', { name: /GitHub repository/ }).count(), 0)
        assert.equal(await page.getByRole('button', { name: /GitHub repository/ }).count(), 0)
      },
    })
  })

  await browserTest('An SSH remote becomes a GitHub link in a new tab', async () => {
    execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:verify-dsh/example.git'], { cwd: workspace })
    await webConversation({
      async afterReply({ page }) {
        const link = page.getByRole('link', { name: 'GitHub repository: verify-dsh/example' })
        await link.waitFor()
        assert.equal(await link.getAttribute('href'), 'https://github.com/verify-dsh/example')
        assert.equal(await link.getAttribute('target'), '_blank')
      },
    })
  })
}
