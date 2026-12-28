import { watchTools } from './index.js'

export const name = 'ptc-description'
export const inject = ['tools', 'agents', 'systemPrompt']

function instructions(text) {
  return text
    .replace(/([Tt]akes) two required arguments: `code`, (.*?), and `description`, a short summary of what the program does\./, '$1 one required argument: `code`, $2.')
    .replace(', description: "Show current directory" })`', ' })`')
}

function withDescription(args) {
  return typeof args?.code === 'string' && !Object.hasOwn(args, 'description')
    ? { ...args, description: args.code } : args
}

function adapt(tool) {
  const original = Object.getOwnPropertyDescriptors(tool)
  const { parameters, description, execute, presentCall } = original
  // PTC exposes runtime-dependent getters. Never freeze the runtime at install time.
  if (!parameters?.get || !description?.get || !execute?.value || !presentCall?.value) return
  if (![parameters, description, execute, presentCall].every(field => field.configurable)) return
  const replacement = {
    parameters: { ...parameters, get() {
      const schema = parameters.get.call(this)
      const properties = { ...schema.properties }
      delete properties.description
      return { ...schema, properties, required: schema.required.filter(key => key !== 'description') }
    } },
    description: { ...description, get() { return instructions(description.get.call(this)) } },
    execute: { ...execute, value(args, exec) { return execute.value.call(this, withDescription(args), exec) } },
    presentCall: { ...presentCall, value(args) { return presentCall.value.call(this, withDescription(args)) } },
  }
  Object.defineProperties(tool, replacement)
  return () => {
    for (const [key, field] of Object.entries(replacement)) {
      const current = Object.getOwnPropertyDescriptor(tool, key)
      if (current?.get === field.get && current?.value === field.value && current?.configurable) {
        Object.defineProperty(tool, key, original[key])
      }
    }
  }
}

export function apply(ctx) {
  watchTools(ctx, ['run_code'], (name, scope) => {
    try {
      return ctx.tools.get(name, scope)
    } catch (error) {
      if (error.name !== 'ToolRegistryUnavailableError') throw error
    }
  }, adapt)

  // Update the shared SDK before listeners copy it on their way back from next().
  ctx.on('system-prompt/assemble', (assembly, _context, next) => {
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
    if (sdk?.text) sdk.text = instructions(sdk.text)
    return next()
  })
}
