import { instructions } from './instructions.js'

export const inject = ['codexMode', 'systemPrompt', 'tools']

export function apply(ctx) {
  const prompts = new WeakMap()
  ctx.systemPrompt.section({ name: 'codex:instructions', order: 0, complete: true, text: '{{codex_instructions}}' })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const { agent, modelSelection: selection } = context
    const result = await next()
    const variables = { ...result.variables, codex_instructions: '' }
    if (!agent || !selection) return { ...result, variables }
    const parts = ['tools:ptc-only', 'tools:sdk'].map(name => {
      const text = result.sections.find(section => section.name === name)?.text
      if (!text?.trim()) throw new Error('Codex mode requires ' + name)
      return text
    })
    let prompt = prompts.get(agent.session)
    if (prompt?.model !== selection.model) {
      const entry = await ctx.codexMode.entry(agent.session, selection.model)
      const text = instructions(entry, ctx.codexMode.config, message => ctx.logger.warn(message))
      prompt = { model: selection.model, text }
      prompts.set(agent.session, prompt)
    }
    variables.codex_instructions = [prompt.text, ...parts].join('\n\n')
    return { ...result, variables }
  })
}
