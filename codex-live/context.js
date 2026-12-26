import { project } from './instructions.js'

export const inject = ['codexMode', 'systemPrompt', 'fs', 'workingDirectory']

export function apply(ctx) {
  const workspaces = new WeakMap()
  const { config, global } = ctx.codexMode
  ctx.systemPrompt.context({ name: 'codex:workspace', order: 0, required: true, text: '{{codex_workspace}}' })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const { agent, modelSelection, signal } = context
    const result = await next()
    const variables = { ...result.variables, codex_workspace: '' }
    if (!agent || !modelSelection) return { ...result, variables }
    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    let workspace = workspaces.get(agent.session)
    if (workspace?.cwd !== cwd) {
      workspace = { cwd, text: await project(ctx.fs, cwd, config, signal) }
      workspaces.set(agent.session, workspace)
    }
    variables.codex_workspace = ['Working directory: ' + cwd, global, workspace.text].filter(Boolean).join('\n\n')
    return { ...result, variables }
  })
}
