import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const presets = [
  ['lean', false, false],
  ['lean-cordis', true, false],
  ['lean-ptc', false, true],
  ['lean-cordis-ptc', true, true],
]

export default async function verify({ test, workspace, conversation }) {
  await writeFile(join(workspace, 'AGENTS.md'), 'Lean workspace instruction probe.\n', { flag: 'wx' })
  for (const [preset, creator, ptc] of presets) {
    await test(`${preset}: persona, workspace instructions and tool access`, async () => {
      const { tools, system, messages } = await conversation({ preset })
      const names = tools.map(tool => tool.name)
      const persona = /^You are a helpful assistant powered by the [^\n]+ model\./
      assert.match(system, persona)
      if (ptc) {
        assert.deepEqual(names, ['run_code'])
        assert.match(system, /\brun_code\b/)
      } else {
        assert.equal(system.replace(persona, '').trim(), '')
        assert.ok(!names.includes('run_code'))
      }

      const hasTool = name => ptc ? system.includes(`tools.${name}:`) : names.includes(name)
      // Composition tests cover parity; check the shared tool set once on the real host.
      const probes = preset === 'lean'
        ? ['read', 'apply_patch', 'grep', 'glob', 'skill', 'bash', 'ask_user_question']
        : ['read']
      for (const name of probes) {
        assert.ok(hasTool(name), `Missing ${name}`)
      }
      assert.equal(hasTool('cordis_inspect'), creator)
      const context = messages.flatMap(message => message.content).map(block => block.text).join('\n')
      assert.match(context, /Lean workspace instruction probe\./)
      if (creator) assert.match(context, /`dsh-doc`:/)
    })
  }
}
