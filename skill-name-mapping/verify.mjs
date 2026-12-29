import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export default async function verify({ test, browserTest, workspace, conversation, webConversation }) {
  const directory = join(workspace, '.agents', 'skills', 'fixture')
  const path = join(directory, 'SKILL.md')
  const source = '---\nname: Mixed-Probe2\ndescription: Project skill probe\n---\nProbe instructions.\n'
  await mkdir(directory, { recursive: true })
  await writeFile(path, source, { flag: 'wx' })
  await test('Lowercase skill in session and model catalogs, unchanged source', async () => {
    const { messages } = await conversation({
      async beforePrompt({ listSkills }) {
        const matches = (await listSkills()).filter(skill => skill.description === 'Project skill probe')
        assert.deepEqual(matches.map(skill => skill.name), ['mixed-probe2'])
      },
    })
    const catalog = messages.flatMap(message => message.content)
      .find(block => block.text?.includes('<available_skills>'))?.text
    assert.match(catalog, /`mixed-probe2`: Project skill probe/)
    assert.doesNotMatch(catalog, /Mixed-Probe2/)
    assert.equal(await readFile(path, 'utf8'), source)
  })
  await browserTest('Lowercase slash completion in the Web client', async () => {
    await webConversation({
      async beforeSend({ page, input }) {
        await input.pressSequentially('/mixed')
        const option = page.getByRole('option').filter({ hasText: 'Project skill probe' })
        await option.getByText('mixed-probe2', { exact: true }).waitFor()
        await input.press('Escape')
      },
    })
  })
}
