import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'yaml'

export function writeBaselineFixture(write, baseline) {
  const { tag, commit } = baseline.reference
  write('dsh.yaml', stringify(baseline))
  write('docs/bundle-maintenance.md', '## 开发基线\n\n<!-- sync:baseline -->\n\n<!-- /sync:baseline -->\n')
  for (const file of ['client-bundle-constraints', 'dependency-policy']) {
    write(`docs/${file}.md`, `## 核对记录\n\n- \`${tag}\` @ \`${commit}\`：已核对。\n`)
  }
}

export const fixtureReference = { tag: 'dsh-v1.0.0', commit: 'a'.repeat(40) }

export function writePolicy(root, reference = fixtureReference, overrides = {}) {
  const dir = join(root, 'scripts/dsh-policies')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, reference.tag + '.json'), JSON.stringify({
    ...reference,
    platformModules: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
    duplicateSafePackages: ['@deepseek-ai/dsh-util'],
    safeHostDependencyExports: { '@deepseek-ai/schemastery': ['default'], '@deepseek-ai/dsh-llm': ['render'] },
    peerRequiredHostExports: { '@deepseek-ai/dsh-llm': ['Service'] },
    ...overrides,
  }))
}
