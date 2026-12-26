import { readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parse } from 'smol-toml'

function optional(path) {
  try { return readFileSync(path, 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return ''
  }
}

export function preferences(home) {
  const config = parse(optional(join(home, 'config.toml')))
  const global = optional(join(home, 'AGENTS.override.md')).trim() || optional(join(home, 'AGENTS.md')).trim()
  return { config, global }
}

const adapted = new Map([
  ['Working with the user', 'Give brief progress updates as assistant text when useful. Use the available question tool for decisions that block work. Return a self-contained final answer.'],
  ['Intermediate commentary', 'When useful, give progress updates in assistant text. DSH does not provide a separate commentary channel.'],
  ['Using skills', 'Use the DSH skill catalog and skill tool to load relevant skills. Resolve resources relative to the skill directory. Do not assume external services are installed.'],
  ['Plugins and Apps', 'When codex_apps_list is present, discover enabled tools and their schemas there before using codex_apps_call. Do not assume access to other connectors.'],
])
const known = new Set(['Personality', 'Rules for getting work done', 'Completing the user\'s task',
  'Autonomy and persistence', 'When to ask for permission', 'When to ask the user for permission',
  'Frontend Design Guidance', 'Coding Style', 'Other instructions:', 'Destructive actions'])

export function instructions(entry, config, warn) {
  const template = entry.model_messages?.instructions_template ?? entry.base_instructions
  if (typeof template !== 'string' || !template.trim()) throw new Error('Missing Codex instructions for ' + entry.slug)
  const lines = []
  let skip = 0
  for (const line of template.split(/\r?\n/)) {
    const heading = /^(#{1,2}) (.+)$/.exec(line)
    if (heading && heading[1].length <= skip) skip = 0
    if (skip) continue
    if (heading && adapted.has(heading[2])) {
      lines.push(line, adapted.get(heading[2]), '')
      skip = heading[1].length
    } else {
      if (heading?.[1] === '#' && !known.has(heading[2])) warn('Unrecognized Codex section: ' + heading[2])
      lines.push(line)
    }
  }
  const model = lines.join('\n').trim()
  const extra = [config.personality && 'Preferred communication style: ' + config.personality,
    config.developer_instructions,
    'You are operating in DSH. Use only the tools and parameters actually exposed below. DSH controls permissions, sandboxing and approvals. Never claim to have escalated privileges. Use apply_patch for manual edits. Only select another provider for a subagent together with a compatible non-Codex preset. When entering a nested directory, check its AGENTS.override.md or AGENTS.md before editing.'].filter(Boolean).join('\n\n')
  return { model, extra }
}

function names(values) {
  return Array.isArray(values) ? values.filter(name => typeof name === 'string' && name && name !== '.' && name !== '..' && basename(name) === name) : []
}

// Read workspace data through DSH. Project text belongs in user context, never
// in the developer instructions or inside the interpolation template.
export async function project(files, cwd, config, signal) {
  const dirs = []
  const markers = names(config.project_root_markers ?? ['.git'])
  const candidates = ['AGENTS.override.md', 'AGENTS.md', ...names(config.project_doc_fallback_filenames)]
  let remaining = config.project_doc_max_bytes ?? 32768
  if (!Number.isSafeInteger(remaining)) throw new Error('Invalid project_doc_max_bytes')
  if (remaining <= 0) return ''
  async function probe(path) {
    try {
      const target = await files.resolve(path, { signal })
      const info = await files.stat(target, signal)
      if (info) return { target, info }
    } catch { signal?.throwIfAborted() }
  }
  for (let dir = cwd; ; dir = dirname(dir)) {
    dirs.unshift(dir)
    let found = false
    for (const marker of markers) if (await probe(join(dir, marker))) { found = true; break }
    if (found) break
    if (!markers.length || dirname(dir) === dir) { dirs.splice(0, dirs.length - 1); break }
  }
  const parts = []
  for (const dir of dirs) {
    if (!remaining) break
    for (const name of candidates) {
      const path = join(dir, name)
      const hit = await probe(path)
      if (hit?.info.type !== 'file') continue
      const chunks = []
      for await (const text of await files.streamText(hit.target, signal)) {
        const bytes = Buffer.from(text).subarray(0, remaining)
        chunks.push(bytes)
        remaining -= bytes.length
        if (!remaining) break
      }
      const text = new TextDecoder().decode(Buffer.concat(chunks), { stream: !remaining }).trim()
      if (text) parts.push('Instructions from ' + path + '\n' + text)
      break
    }
  }
  return parts.join('\n\n')
}
