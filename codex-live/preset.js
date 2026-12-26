import { instructions } from './instructions.js'

export const inject = ['codexMode', 'systemPrompt']

export function apply(ctx) {
  const prompts = new WeakMap()
  ctx.systemPrompt.section({ name: 'codex:instructions', order: 0, complete: true, text: '{{codex_instructions}}' })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const { agent, modelSelection: selection } = context
    const result = await next()
    const variables = { ...result.variables, codex_instructions: '' }
    if (!agent || !selection) return { ...result, variables }
    let prompt = prompts.get(agent.session)
    if (prompt?.model !== selection.model) {
      const entry = await ctx.codexMode.entry(agent.session, selection.model)
      const content = instructions(entry, ctx.codexMode.config, message => ctx.logger.warn(message))
      prompt = { model: selection.model, content }
      prompts.set(agent.session, prompt)
    }
    const { model, extra } = prompt.content
    const adapter = ctx.get('codexPtc')
    variables.codex_instructions = adapter ? adapter.adapt(model, extra, result.sections) : [model, extra].join('\n\n')
    return { ...result, variables }
  })
}
