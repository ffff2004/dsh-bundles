import { stringify } from 'yaml'

export function writeBaselineFixture(write, baseline) {
  const { tag, commit } = baseline.reference
  write('dsh.yaml', stringify(baseline))
  write('docs/bundle-maintenance.md', '## 开发基线\n\n<!-- sync:baseline -->\n\n<!-- /sync:baseline -->\n')
  for (const file of ['client-bundle-constraints', 'dependency-policy']) {
    write(`docs/${file}.md`, `## 核对记录\n\n- \`${tag}\` @ \`${commit}\`：已核对。\n`)
  }
}
