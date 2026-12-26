import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import semver from 'semver'
import { parse } from 'yaml'

export const inject = ['codexMode', 'skills']

export function apply(ctx) {
  registerSkills(ctx, ctx.codexMode.codexHome, ctx.codexMode.config)
}

const provider = 'codex-local'
const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

async function optional(promise) {
  try { return await promise } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
  }
}

async function read(path, signal) {
  const info = await optional(stat(path))
  if (!info?.isFile()) return
  if (info.size > 1024 * 1024) throw new Error('Skill metadata exceeds 1 MiB')
  return readFile(path, { encoding: 'utf8', signal })
}

async function load(path, signal) {
  const text = await read(path, signal)
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text ?? '')
  if (!match) return
  const meta = parse(match[1])
  if (typeof meta?.name !== 'string' || typeof meta.description !== 'string' || !meta.description.trim()) return
  const yaml = await read(join(dirname(path), 'agents', 'openai.yaml'), signal)
  const settings = yaml ? parse(yaml) : undefined
  // External tool dependencies need an adapter that can verify their availability.
  if (settings?.dependencies?.tools?.length) return
  return {
    name: meta.name,
    description: meta.description.trim(),
    invocation: {
      modelInvocable: settings?.policy?.allow_implicit_invocation !== false && meta['disable-model-invocation'] !== true,
      userInvocable: meta['user-invocable'] !== false,
    },
    content: text.slice(match[0].length),
  }
}

async function pluginRoot(home, id, signal) {
  const parts = /^([a-zA-Z0-9_-][\w.-]*)@([a-zA-Z0-9_-][\w.-]*)$/.exec(id)
  if (!parts) return
  const [, plugin, market] = parts
  const base = join(home, 'plugins', 'cache', market, plugin)
  const entries = await optional(readdir(base, { withFileTypes: true }))
  const versions = entries?.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name)
  if (!versions?.length) return
  const version = versions.includes('local') ? 'local' : versions.sort((a, b) =>
    semver.valid(a) && semver.valid(b) ? semver.compareBuild(a, b) : a < b ? -1 : Number(a > b)).at(-1)
  const root = join(base, version)
  const manifest = JSON.parse(await read(join(root, '.codex-plugin', 'plugin.json'), signal))
  if (manifest.name !== plugin || manifest.apps || manifest.mcpServers || manifest.dependencies?.length) return
  if (await optional(stat(join(root, '.app.json'))) || await optional(stat(join(root, '.mcp.json')))) return
  const path = resolve(root, manifest.skills ?? 'skills')
  if (path.startsWith(root + sep)) return { path, plugin, rank: 550 }
}

// Keep discovery local, lazy and scoped to the preset. DSH merges by name and
// rank with the independently mounted workspace and shared .agents providers.
export function registerSkills(ctx, codexHome, config = {}) {
  const disabled = (config.skills?.config ?? []).filter(rule => rule.enabled === false)
  const disabledPaths = new Set(disabled.filter(rule => rule.path).map(rule => resolve(codexHome, rule.path)))
  const disabledNames = new Set(disabled.map(rule => rule.name))
  const warn = (path, error) => ctx.logger.warn(`Codex skill skipped at ${path}: ${error.message}`)
  ctx.skills.registerProvider(() => ({
    name: provider,
    async list({ signal, host, hostIsOnlyMachine } = {}) {
      if (host && hostIsOnlyMachine) return []
      const roots = [{ path: join(codexHome, 'skills'), rank: 450 }]
      if (config.skills?.bundled?.enabled !== false) roots.push({ path: join(codexHome, 'skills', '.system'), rank: 600 })
      for (const [id, enabled] of Object.entries(config.plugins ?? {})) {
        if (!enabled?.enabled) continue
        try {
          const root = await pluginRoot(codexHome, id, signal)
          if (root) roots.push(root)
        } catch (error) { signal?.throwIfAborted(); warn(id, error) }
      }
      const result = []
      for (const root of roots) {
        const seen = new Set()
        async function visit(dir, depth) {
          signal?.throwIfAborted()
          if (depth > 6 || seen.size >= 2048) return
          try {
            const canonical = await optional(realpath(dir))
            if (!canonical || seen.has(canonical)) return
            seen.add(canonical)
            const path = join(dir, 'SKILL.md')
            if (await optional(stat(path))) {
              if ([path, dir, canonical, await realpath(path)].some(p => disabledPaths.has(p))) return
              const skill = await load(path, signal)
              if (!skill || disabledNames.has(skill.name) || disabledNames.has(root.plugin + ':' + skill.name)) return
              const name = skill.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
              if (!validName.test(name) || disabledNames.has(name)) return
              result.push({
                name, description: skill.description, invocation: skill.invocation,
                source: root.plugin ?? 'codex', provider, rank: root.rank, path,
                resourceBase: { kind: 'directory', path: dir },
                locator: skill.name,
              })
              return
            }
            const entries = await readdir(dir, { withFileTypes: true })
            for (const entry of entries) {
              if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
              if (entry.isDirectory() || entry.isSymbolicLink()) await visit(join(dir, entry.name), depth + 1)
            }
          } catch (error) { signal?.throwIfAborted(); warn(dir, error) }
        }
        await visit(root.path, 0)
      }
      return result
    },
    async get(candidate, { signal, host, hostIsOnlyMachine } = {}) {
      if (host && hostIsOnlyMachine) return
      const skill = await load(candidate.path, signal)
      if (skill?.name !== candidate.locator) return
      const { locator, rank, ...summary } = candidate
      return { ...summary, content: skill.content, invocation: skill.invocation }
    },
  }))
}
