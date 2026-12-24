import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'

const root = resolve('.')
const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const groups = ['lint', 'test:lint', 'test:release', 'test:bundles']
for (const script of groups) {
  if (typeof scripts[script] !== 'string' || !scripts[script].trim()) {
    throw new Error(`Missing package.json script: ${script}`)
  }
}
const env = {
  ...process.env,
  PATH: [join(root, 'node_modules/.bin'), process.env.PATH].filter(Boolean).join(delimiter),
}

// All groups read the same workspace and create their own temporary fixtures.
for (const script of groups) {
  const child = spawn(scripts[script], { shell: true, env, stdio: 'inherit' })
  child.on('error', error => {
    console.error(`${script} failed (${error.message})`)
    process.exitCode = 1
  })
  child.on('exit', (code, signal) => {
    if (code !== 0 || signal !== null) {
      console.error(`${script} failed (${signal ?? code})`)
      process.exitCode = 1
    }
  })
}
