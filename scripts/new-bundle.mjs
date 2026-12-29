import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import semver from 'semver'
import { stringify } from 'yaml'
import { readBaseline } from './dsh-baseline.mjs'
import { isMarketPackageName, MARKET_SCOPE } from './market-policy.mjs'

const usage = `pnpm new:bundle                         交互创建
pnpm new:bundle <短包名> [--tag dsh-v<版本>] [--engines '<范围>'] \\
  --zh-title '中文标题' --zh-description '中文简介' \\
  --en-title 'English title' --en-description 'English description' \\
  [--dir <根下目录名>] [--client] [--dsh-repo <本地 DSH 仓库>]

目录默认同短包名，仅含 Host。基准和兼容范围默认取自根 dsh.yaml。
选择其他 tag 时从 ~/repos/deepseek-harness 解析提交。指定 --dsh-repo 时总会核对本地 tag。`

const fields = {
  tag: 'DSH 实现与单测基准 tag（dsh-v…）', engines: 'engines.dsh 兼容范围',
  'zh-title': '中文标题', 'zh-description': '中文简介（单行纯文本）',
  'en-title': '英文标题', 'en-description': '英文简介',
}

async function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries([...Object.keys(fields), 'dir', 'dsh-repo'].map(key => [key, { type: 'string' }])),
      client: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return
  if (positionals.length > 1) throw new Error(usage)
  const { reference, defaults } = readBaseline()
  const fallback = { tag: reference.tag, engines: defaults.engines }
  const enginesFromCli = values.engines !== undefined
  let [short] = positionals
  if (!short && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    const ask = async label => (await rl.question(`${label}：`)).trim()
    try {
      short = await ask('短包名')
      values.dir ??= await ask(`目录名 [${short}]`) || short
      for (const [key, label] of Object.entries(fields)) {
        values[key] ??= await ask(fallback[key] ? `${label} [${fallback[key]}]` : label) || fallback[key]
      }
      if (!values.client) {
        const answer = await ask('包含 browser half？[y/N]')
        if (!/^(?:y(?:es)?|n(?:o)?)?$/iu.test(answer)) throw new Error('请输入 y 或 n')
        values.client = /^y/iu.test(answer)
      }
    } finally {
      rl.close()
    }
  }
  if (!short) throw new Error(usage)
  values.tag ??= fallback.tag
  values.engines ??= fallback.engines
  const name = MARKET_SCOPE + short
  const dir = values.dir ?? short
  if (!isMarketPackageName(name)) throw new Error(`无效的短包名：${short}`)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(dir) || dir === 'node_modules') throw new Error(`无效的目录名：${dir}`)
  for (const key of Object.keys(fields)) {
    if (!values[key]?.trim() || /[\r\n]/u.test(values[key])) throw new Error(`--${key} 需要非空单行值。\n${usage}`)
  }
  const { tag, engines, client } = values
  const version = tag.slice('dsh-v'.length)
  if (!/^dsh-v\d/u.test(tag) || !semver.valid(version) || tag !== tag.trim()) throw new Error(`无效的 DSH tag：${tag}`)
  if (!semver.validRange(engines, { includePrerelease: true })) throw new Error(`无效的 engines 范围：${engines}`)
  if (!semver.satisfies(version, engines, { includePrerelease: true })) {
    const source = enginesFromCli || engines !== fallback.engines ? '--engines' : 'dsh.yaml defaults.engines'
    throw new Error(`${source} 范围 ${engines} 必须包含 ${version}`)
  }
  let commit = reference.commit
  if (tag !== reference.tag || values['dsh-repo'] !== undefined) {
    const repo = values['dsh-repo'] ?? join(homedir(), 'repos/deepseek-harness')
    commit = execFileSync('git', ['-C', repo, 'rev-parse', '--verify', `refs/tags/${tag}^{commit}`], { encoding: 'utf8' }).trim()
    if (tag === reference.tag && commit !== reference.commit) throw new Error(`${tag} 的本地提交与 dsh.yaml 不一致`)
  }
  const locale = lang => ({ meta: { title: values[`${lang}-title`], description: values[`${lang}-description`] } })
  return { short, name, dir, tag, commit, engines, client, zh: locale('zh'), en: locale('en') }
}

function files({ short, name, dir, tag, commit, engines, client, zh, en }) {
  const url = 'https://github.com/ffff2004/dsh-bundles'
  const json = value => JSON.stringify(value, null, 2) + '\n'
  const pkg = {
    name, version: '0.0.0', private: true, type: 'module',
    homepage: `${url}/tree/main/${dir}`,
    repository: { type: 'git', url: `git+${url}.git`, directory: dir },
    engines: { dsh: engines },
    exports: { '.': './index.js', ...(client && { './client': './client.js' }), './locale/*.json': './locale/*.json' },
    files: ['index.js', ...(client ? ['client.js'] : []), 'cordis.patch.yml', 'locale/*.json', 'README.md'],
    scripts: { test: 'node --test' },
    dsh: { bundle: { patch: './cordis.patch.yml' }, ...(client && { client: { platform: 'web' } }) },
  }
  const result = {
    'package.json': json(pkg),
    'locale/zh.json': json(zh), 'locale/en.json': json(en),
    'maintenance.yaml': stringify({ status: 'active', dsh: { reference: { tag, commit }, verified: [] } }),
    'cordis.patch.yml': stringify([{ insert: [{ id: short, name }] }]),
    'index.js': `export const inject = []\n\nexport function apply(ctx) {\n  // TODO: implement the Host plugin.\n}\n`,
    'verify.mjs': 'export default async function verify() {}\n',
    'index.test.js': `import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from './index.js'

test('Host plugin exposes apply', () => {
  assert.equal(typeof apply, 'function')
})
`,
    'README.md': `# ${short}

TODO：说明用途、使用方法和限制。

## 兼容性

<!-- sync:compatibility -->

<!-- /sync:compatibility -->
`,
    'reference.md': `# ${short} 维护参考

<!-- sync:reference -->

<!-- /sync:reference -->

## 宿主装配

\`packages/boot/app-boot/src/profile.ts\` 的 \`bundlePatchFiles\` 读取 \`dsh.bundle.patch\`，本包通过 \`cordis.patch.yml\` 注册 Host 插件。

TODO：根据基准源码核对并补充具体功能依赖的路径、符号和升级风险。
`,
  }
  if (client) result['client.js'] = `window.__ModuleLoader__.load({
  id: '${name}',
  factory(require) {
    return {
      inject: [],
      apply(ctx) {
        // TODO: implement the browser half.
      },
    }
  },
})
`
  return result
}

function create(input) {
  const target = resolve(input.dir)
  const entries = files(input)
  // Exclusive mkdir happens outside rollback: never clean up an existing path.
  mkdirSync(target)
  try {
    mkdirSync(join(target, 'locale'))
    for (const [file, content] of Object.entries(entries)) writeFileSync(join(target, file), content, { flag: 'wx' })
    // Reuse workspace discovery, duplicate-name and maintenance checks before syncing.
    execFileSync(process.execPath, [join(import.meta.dirname, 'check-documentation.mjs'), '--write'], { stdio: 'inherit' })
  } catch (error) {
    if (dirname(target) === process.cwd() && realpathSync(target) === target) rmSync(target, { recursive: true })
    throw error
  }
  console.log(`已创建 ${input.name}（${input.dir}/）。补齐功能、测试和文档后运行 pnpm install、pnpm check 和 pnpm changeset。`)
}

try {
  const input = await options()
  if (input) create(input)
  else console.log(usage)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
