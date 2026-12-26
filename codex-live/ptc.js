// DSH retains only the complete model section. Carry the registry's current
// instructions and SDK into that section without interpolating their contents.
export function apply(ctx) {
  ctx.provide('codexPtc', {
    adapt(text, extra, sections) {
      const parts = ['tools:ptc-only', 'tools:sdk'].map(name => {
        const part = sections.find(section => section.name === name)?.text
        if (!part?.trim()) throw new Error('Codex PTC requires ' + name)
        return part
      })
      return [text.replaceAll('functions.exec', 'run_code'), extra, ...parts].join('\n\n')
    },
  })
}
