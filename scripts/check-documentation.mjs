import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { discoverBundles, readJson } from './dependency-policy.mjs'
import { readBaseline } from './dsh-baseline.mjs'
import { readMaintenance } from './maintenance.mjs'

const markdown = unified().use(remarkParse)
const updates = new Map()

// Only replace explicitly delimited blocks. Markdown parsing keeps examples in
// fenced code from being mistaken for a marker or a real section heading.
function project(file, id, content, heading) {
  const source = readFileSync(file, 'utf8')
  const { children } = markdown.parse(source)
  function marker(value) {
    const nodes = children.filter(node => node.type === 'html' && node.value === value)
    if (nodes.length !== 1) throw new Error(`${file}: expected exactly one ${value}`)
    return nodes[0]
  }
  const open = marker(`<!-- sync:${id} -->`)
  const close = marker(`<!-- /sync:${id} -->`)
  const start = open.position.end.offset
  const end = close.position.start.offset
  const previous = children[children.indexOf(open) - 1]
  if (start >= end || (heading && (!previous || previous.type !== 'heading'
    || source.slice(previous.position.start.offset, previous.position.end.offset) !== heading))) {
    throw new Error(`${file}: place the sync:${id} block ${heading ? `immediately after ${heading}` : 'in marker order'}`)
  }
  const next = `${source.slice(0, start)}\n\n${content}\n\n${source.slice(end)}`
  if (source !== next) updates.set(file, next)
  return children.slice(children.indexOf(close) + 1)
}

function activeDocs({ path }, { reference, verified }) {
  const locale = join(path, 'locale/zh.json')
  const description = readJson(locale).meta?.description
  const first = typeof description === 'string' && markdown.parse(description).children[0]?.children?.[0]
  if (first?.type !== 'text' || first.value !== description || description !== description.trim() || /[\r\n|]/u.test(description)) {
    throw new Error(`${locale}: meta.description must be single-line plain text suitable for a table cell`)
  }
  const target = reference.tag.slice('dsh-v'.length)
  const tested = verified.length ? `已在 ${verified.map(v => `\`${v}\``).join('、')} 上实测可用。` : '暂无实测记录。'
  project(join(path, 'README.md'), 'compatibility', `实现和单元测试面向 DSH \`${target}\`。${tested}`, '## 兼容性')
  const file = join(path, 'reference.md')
  const nodes = project(file, 'reference', `按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag \`${reference.tag}\`，commit \`${reference.commit}\`。`)
  // Check that the hand-written notes contain a path and a symbol candidate;
  // checking what those symbols actually do requires the upstream source.
  const code = []
  function visit(node) {
    if (node.type === 'inlineCode') code.push(node.value)
    node.children?.forEach(visit)
  }
  nodes.forEach(visit)
  if (!code.some(value => value.startsWith('packages/')) || !code.some(value => /^[\w$]+(?:\.[\w$]+)*$/u.test(value))) {
    throw new Error(`${file}: document DSH packages/ paths and key symbols in inline code after the reference block`)
  }
  return description
}

// These records document manual source review. Never generate them during sync.
function checkReview(file, { tag, commit }) {
  const { children } = markdown.parse(readFileSync(file, 'utf8'))
  const start = children.findIndex(node => node.type === 'heading' && node.depth === 2
    && node.children.length === 1 && node.children[0].value === '核对记录')
  if (start < 0) throw new Error(`${file}: missing ## 核对记录`)
  const first = children.slice(start + 1).find(node => node.type === 'list' || node.type === 'heading')
  const item = first?.type === 'list' && first.children[0]
  const row = item && item.children[0]
  if (!row) throw new Error(`${file}: missing 核对记录 list`)
  const [name, separator, sha, ...notes] = row.children
  const template = '- `' + tag + '` @ `' + commit + '`：说明'
  if (name?.type !== 'inlineCode' || name.value !== tag || separator?.value?.trim() !== '@'
    || sha?.type !== 'inlineCode' || sha.value !== commit) {
    throw new Error(`${file}: first 核对记录 entry must be ${template}; update it manually`)
  }
  function visible(node) {
    if (node.type === 'text' || node.type === 'inlineCode') return node.value
    return node.children?.map(visible).join('') ?? ''
  }
  if (!/[\p{L}\p{N}]/u.test([...notes, ...item.children.slice(1)].map(visible).join(''))) {
    throw new Error(`${file}: describe the review in the first 核对记录 entry`)
  }
}

function main() {
  const write = process.argv[2] === '--write'
  if (process.argv.length !== (write ? 3 : 2)) throw new Error('Usage: node scripts/check-documentation.mjs [--write]')
  const bundles = discoverBundles('.')
  const tags = new Map()
  const { reference, defaults } = readBaseline(tags)
  const metadata = readMaintenance(bundles, tags)
  checkReview('docs/client-bundle-constraints.md', reference)
  checkReview('docs/dependency-policy.md', reference)
  project('docs/bundle-maintenance.md', 'baseline',
    `当前基线为 DSH \`${reference.tag}\`（\`${reference.commit}\`），新包默认使用 \`engines.dsh\` 范围 \`${defaults.engines}\`。`, '## 开发基线')
  const rows = ['| Bundle | 简介 |', '| --- | --- |']
  const deprecated = []
  for (const bundle of bundles) {
    const data = metadata.get(bundle.manifest.name)
    const name = bundle.manifest.name.split('/').at(-1)
    if (data.status === 'deprecated') deprecated.push(`- [${name}](<../${bundle.path}/README.md>)`)
    else rows.push(`| [${name}](<${bundle.path}/README.md>) | ${activeDocs(bundle, data.dsh)} |`)
  }
  project('README.md', 'catalog', rows.join('\n'), '## Bundle 列表')
  project('docs/deprecated-bundles.md', 'deprecated', deprecated.join('\n') || '暂无。', '## 清单')
  // Validate every input before writing anything.
  for (const [file, content] of updates) {
    if (write) writeFileSync(file, content)
    console.log(`${file}: ${write ? 'updated' : 'out of sync with source metadata'}`)
  }
  if (updates.size && !write) throw new Error('Run pnpm sync:docs and review the diff')
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
