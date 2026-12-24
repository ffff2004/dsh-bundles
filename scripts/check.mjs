import { spawn } from 'node:child_process'

// All groups read the same workspace and create their own temporary fixtures.
for (const script of ['lint', 'test:lint', 'test:release', 'test:bundles']) {
  const child = spawn(process.execPath, ['--run', script], { stdio: 'inherit' })
  child.on('exit', (code, signal) => {
    if (code !== 0) {
      console.error(`${script} failed (${signal ?? code})`)
      process.exitCode = 1
    }
  })
}
