import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export default async function verify({ test, browser, workspace, conversation }) {
  await test('Mixed-case project skill: lowercase completion and model catalog, unchanged source', async () => {
    const directory = join(workspace, '.agents', 'skills', 'fixture')
    const path = join(directory, 'SKILL.md')
    const source = '---\nname: Mixed-Probe2\ndescription: Project skill probe\n---\nProbe instructions.\n'
    await mkdir(directory, { recursive: true })
    await writeFile(path, source, { flag: 'wx' })
    const { messages } = await conversation(browser, {
      async beforeSend({ page, input }) {
        await input.pressSequentially('/mixed')
        const option = page.getByRole('option').filter({ hasText: 'Project skill probe' })
        await option.getByText('mixed-probe2', { exact: true }).waitFor()
        await input.press('Escape')
      },
    })
    const catalog = messages.flatMap(message => message.content)
      .find(block => block.text?.includes('<available_skills>'))?.text
    assert.match(catalog, /`mixed-probe2`: Project skill probe/)
    assert.doesNotMatch(catalog, /Mixed-Probe2/)
    assert.equal(await readFile(path, 'utf8'), source)
  })
}
