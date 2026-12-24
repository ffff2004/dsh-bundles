import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))

// All groups read the same workspace and create their own temporary fixtures.
for (const script of ['lint', 'test:lint', 'test:release', 'test:bundles']) {
  const child = spawn(scripts[script], { shell: true, stdio: 'inherit' })
  child.on('exit', (code, signal) => {
    if (code !== 0 || signal !== null) {
      console.error(`${script} failed (${signal ?? code})`)
      process.exitCode = 1
    }
  })
}
