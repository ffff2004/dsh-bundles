import assert from 'node:assert/strict'

function checkTool(tools, name, argument) {
  const tool = tools.find(tool => tool.name === name)
  assert.ok(tool, `Missing ${name}`)
  const { properties, required } = tool.input_schema
  assert.ok(Object.hasOwn(properties, argument))
  assert.ok(required.includes(argument))
  assert.ok(!Object.hasOwn(properties, 'description'))
  assert.ok(!required.includes('description'))
  assert.doesNotMatch(tool.description, /`description`/)
}

export default async function verify({ test, conversation }) {
  await test('Standard: one-shot shell requires command without description', async () => {
    const { tools } = await conversation()
    checkTool(tools, process.platform === 'win32' ? 'pwsh' : 'bash', 'command')
  })
  await test('PTC: run_code and SDK omit description instructions', async () => {
    const { tools, system } = await conversation({ preset: 'ptc' })
    checkTool(tools, 'run_code', 'code')
    assert.match(system, /tools[.]bash:/)
    assert.doesNotMatch(system, /`run_code`.*`description`|`description`.*`command`/)
    assert.doesNotMatch(system, /run_code[(][{].*description:/)
  })
}
