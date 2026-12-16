export const inject = ['systemPrompt']

export function apply(ctx) {
  // DSH restores the complete persona after this waterfall, but interpolates
  // its variables afterwards. Reuse the executor's output for this assembly.
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const result = await next()
    const parts = ['tools:ptc-only', 'tools:sdk'].map(name => {
      const text = result.sections.find(section => section.name === name)?.text
      if (!text?.trim()) throw new Error(`lean-ptc: missing or empty prompt section ${name}`)
      return text
    })
    return { ...result, variables: { ...result.variables, lean_ptc: parts.join('\n\n') } }
  })
}
