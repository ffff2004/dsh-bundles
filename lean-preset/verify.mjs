import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const presets = [
  ['轻量模式', false, false],
  ['轻量创造模式', true, false],
  ['轻量 PTC 模式', false, true],
  ['轻量创造 PTC 模式', true, true],
]

export default async function verify({ test, browser, workspace, conversation }) {
  await writeFile(join(workspace, 'AGENTS.md'), 'Lean workspace instruction probe.\n', { flag: 'wx' })
  for (const [preset, creator, ptc] of presets) {
    await test(`${preset}: persona, workspace instructions and tool access`, async () => {
      const { tools, system, messages } = await conversation(browser, { preset })
      const names = tools.map(tool => tool.name)
      const persona = /^You are a helpful assistant powered by the [^\n]+ model\./
      assert.match(system, persona)
      if (ptc) {
        assert.deepEqual(names, ['run_code'])
        assert.match(system, /`run_code` is the only tool you can call directly/)
      } else {
        assert.equal(system.replace(persona, '').trim(), '')
        assert.ok(!names.includes('run_code'))
      }

      const hasTool = name => ptc ? system.includes(`tools.${name}: (args:`) : names.includes(name)
      for (const name of ['read', 'apply_patch', 'grep', 'glob', 'skill', 'bash', 'ask_user_question']) {
        assert.ok(hasTool(name), `Missing ${name}`)
      }
      assert.equal(hasTool('cordis_inspect'), creator)
      const context = messages.flatMap(message => message.content).map(block => block.text).join('\n')
      assert.match(context, /Lean workspace instruction probe\./)
      if (creator) assert.match(context, /`dsh-doc`:/)
    })
  }
}
