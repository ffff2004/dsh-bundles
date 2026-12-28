import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { SystemPrompt, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import * as plugin from '../ptc.js'

test('PTC hides description, uses full source for calls and restores its declaration', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('sessionProjections', { register: async () => ({}) })
  ctx.provide('workingDirectory', { ensure: async () => '/tmp' })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  function copySdk(key) {
    ctx.systemPrompt.section({ name: key, order: 1, text: `{{${key}}}` })
    ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next()
      const sdk = result.sections.find(section => section.name === 'tools:sdk').text
      return { ...result, variables: { ...result.variables, [key]: sdk } }
    })
  }
  copySdk('before')
  const fiber = ctx.plugin(plugin)
  await fiber
  copySdk('after')
  const runtime = { language: 'typescript', programFormat: 'script', resolve: spec => spec, run: async () => ({ output: [], outputTruncated: false }) }
  const registry = new PtcToolRegistry(ctx, { name: 'run_code', runtime })
  registry.register({
    name: 'bash', description: 'Run a command',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    output: { schema: { type: 'string' }, render: value => value },
    execute: async () => '/tmp',
  })
  registry.mountRoot()
  const tool = ctx.tools.get('run_code')
  const code = '// ' + 'x'.repeat(5000) + '\ninspect(1)'
  const args = Object.freeze({ code })
  assert.equal(tool.parameters.properties.description, undefined)
  assert.ok(!tool.parameters.required.includes('description'))
  assert.doesNotMatch(tool.description, /two required arguments/)
  assert.equal(tool.presentCall(args).title, code)
  assert.equal(tool.presentCall({ code, description: 'old' }).title, 'old')
  const agent = { id: 'test', session: { id: 'test' } }
  const toolStep = { agent, declarations: [tool] }
  const prompt = async () => renderPrompt(await ctx.systemPrompt.assemble({ toolStep }))
  const text = await prompt()
  // The SDK and both copies must agree regardless of listener registration order.
  assert.equal(text.match(/takes one required argument/g)?.length, 3)
  assert.match(text, /run_code\(\{ code:/)
  assert.doesNotMatch(text, /two required arguments|description: "Show current directory"/)
  runtime.programFormat = 'function-body'
  assert.match(tool.description, /async function/)
  await tool.execute(args, { name: 'run_code', arguments: args, callId: 'test', signal: new AbortController().signal })
  await fiber.dispose()
  assert.ok(tool.parameters.required.includes('description'))
  assert.equal(tool.presentCall(args), undefined)
  assert.match(await prompt(), /takes two required arguments/)
})
