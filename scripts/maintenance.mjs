import { globSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import remarkParse from 'remark-parse'
import semver from 'semver'
import { unified } from 'unified'
import { parse } from 'yaml'

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function at(file, validate) {
  try {
    return validate()
  } catch (cause) {
    throw new Error(`${file}: ${cause.message}`, { cause })
  }
}

function fields(value, key, names) {
  const valid = value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
  check(valid, `${key} must contain exactly ${names.join(', ')}`)
}

function version(value, key) {
  check(typeof value === 'string' && /^\d/u.test(value) && value === value.trim() && semver.valid(value),
    `${key} must be an exact SemVer without a prefix`)
}

function validate(data, range, tags, file) {
  const satisfies = v => semver.satisfies(v, range, { includePrerelease: true })
  function historical(v, key) {
    version(v, key)
    if (!satisfies(v)) console.warn(`${file}: ${key} ${v} outside current engines.dsh ${range}`)
  }
  if (data?.status === 'deprecated') {
    fields(data, 'deprecated', ['status', 'deprecation'])
    fields(data.deprecation, 'deprecation', ['lastVerifiedDsh', 'replacement'])
    const { lastVerifiedDsh, replacement } = data.deprecation
    historical(lastVerifiedDsh, 'lastVerifiedDsh')
    if (replacement !== null) {
      fields(replacement, 'replacement', ['name', 'url'])
      check(typeof replacement.name === 'string' && replacement.name.trim(), 'missing replacement.name')
      check(typeof replacement.url === 'string' && /^https?:\/\/\S+$/u.test(replacement.url)
        && URL.canParse(replacement.url), 'invalid replacement.url')
    }
    return
  }
  check(data?.status === 'active', 'status must be active or deprecated')
  fields(data, 'active', ['status', 'dsh'])
  fields(data.dsh, 'dsh', ['reference', 'verified'])
  const { reference, verified } = data.dsh
  fields(reference, 'dsh.reference', ['tag', 'commit'])
  const { tag, commit } = reference
  check(typeof tag === 'string' && tag.startsWith('dsh-v'), 'expected dsh-v<version> tag')
  const baseline = tag.slice('dsh-v'.length)
  version(baseline, 'dsh.reference.tag')
  check(typeof commit === 'string' && /^[a-f0-9]{40}$/u.test(commit), 'expected full lowercase commit SHA')
  const previous = tags.get(tag)
  check(!previous || previous.commit === commit, `${tag} commit conflicts with ${previous?.file}`)
  tags.set(tag, { file, commit })
  check(typeof range === 'string' && range.trim() && satisfies(baseline), `${tag} outside engines.dsh ${range}`)
  check(Array.isArray(verified) && new Set(verified).size === verified.length, 'dsh.verified must be an array without duplicates')
  for (const v of verified) historical(v, 'dsh.verified')
}

function checkTitle(value, deprecated, prefix) {
  check(typeof value === 'string' && value.trim(), 'missing meta.title')
  if (!deprecated) {
    check(!/^(?:【已弃用】|\[Deprecated\])/iu.test(value.trimStart()), 'active meta.title has a deprecation prefix')
    return
  }
  const prefixes = prefix ? [prefix] : ['【已弃用】', '[Deprecated]']
  check(prefixes.some(p => value.startsWith(p) && value.slice(p.length).trim()),
    `meta.title must start with ${prefixes.join(' or ')} followed by a title`)
}

function checkTitles({ dir, manifest }, deprecated) {
  at(join(dir, 'package.json'), () => {
    check(manifest.exports?.['./locale/*.json'] === './locale/*.json', 'expose ./locale/*.json for the market')
    for (const lang of ['zh', 'en']) {
      const key = `./locale/${lang}.json`
      check(!Object.hasOwn(manifest.exports, key) || manifest.exports[key] === key, `do not redirect ${key}`)
    }
  })
  if (manifest.meta?.title !== undefined) {
    at(join(dir, 'package.json'), () => checkTitle(manifest.meta.title, deprecated))
  }
  const locale = join(dir, 'locale')
  // The pinned market generator locates ALL translations via locale/en.json.
  const files = new Set(['zh.json', 'en.json', ...globSync('**/*.json', { cwd: locale })])
  // Include exported subentries even if their entire locale directory is missing.
  for (const target of Object.values(manifest.exports ?? {})) {
    if (typeof target === 'string' && target.startsWith('./locale/') && target.endsWith('/*.json')) {
      files.add(join(dirname(target.slice('./locale/'.length)), 'zh.json'))
    }
  }
  for (const file of files) {
    const prefix = /^zh[.-]/u.test(basename(file)) ? '【已弃用】' : '[Deprecated]'
    const path = join(locale, file)
    at(path, () => {
      const meta = JSON.parse(readFileSync(path, 'utf8'))?.meta
      checkTitle(meta?.title, deprecated, prefix)
      if (file === 'en.json') {
        const english = meta.description ?? manifest.description
        check(typeof english === 'string' && english.trim(), 'market translations require an English meta.description or package description')
      }
    })
  }
}

const markdown = unified().use(remarkParse)
function text(node) {
  return node.value ?? (node.children ?? []).map(text).join(node.type === 'paragraph' ? '' : ' ')
}

function checkReadme(source, data) {
  const { children } = markdown.parse(source)
  if (data.status === 'active') {
    const declared = children.some(node => ['blockquote', 'paragraph', 'heading'].includes(node.type)
      && /^(?:【?已弃用|\[?deprecated\b|停止维护|maintenance has ended|(?:本插件|本包|此插件|bundle)\s*(?:已弃用|is deprecated))/iu.test(text(node).trim()))
    check(!declared, 'active bundle has a deprecation notice')
    return
  }
  const [heading, notice] = children
  check(heading?.type === 'heading' && heading.depth === 1 && notice?.type === 'blockquote', 'expected deprecation notice immediately after H1')
  const message = text(notice).replace(/\s+/gu, ' ')
  const links = notice.children.flatMap(node => node.children ?? []).filter(node => node.type === 'link')
  const { lastVerifiedDsh, replacement } = data.deprecation
  check(/^(?:已弃用|Deprecated\b)/u.test(message) && /停止维护|maintenance has ended/iu.test(message), 'missing deprecation status or end of maintenance')
  const last = /(?:最后验证 DSH|last verified on DSH) ([\w.+-]+)/iu.exec(message)?.[1]?.replace(/\.$/u, '')
  check(last === lastVerifiedDsh, `expected lastVerifiedDsh ${lastVerifiedDsh}`)
  check(/历史版本与 tags 保留|historical versions and tags are retained/iu.test(message), 'missing retention of historical versions and tags')
  check(links.some(link => link.url === '../docs/deprecated-bundles.md'), 'missing link to ../docs/deprecated-bundles.md')
  const none = /无替代|no replacement/iu.test(message)
  if (replacement === null) check(none && links.length === 1, 'expected explicit notice of no replacement')
  else check(!none && links.some(link => text(link) === replacement.name && link.url === replacement.url),
    `expected replacement [${replacement.name}](${replacement.url})`)
}

export function readMaintenance(bundles) {
  const result = new Map()
  const tags = new Map()
  for (const bundle of bundles) {
    const { dir, manifest } = bundle
    const file = join(dir, 'maintenance.yaml')
    const data = at(file, () => {
      const value = parse(readFileSync(file, 'utf8'))
      validate(value, manifest.engines?.dsh, tags, file)
      return value
    })
    checkTitles(bundle, data.status === 'deprecated')
    const readme = join(dir, 'README.md')
    at(readme, () => checkReadme(readFileSync(readme, 'utf8'), data))
    result.set(manifest.name, data)
  }
  return result
}
