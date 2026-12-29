import { globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, matchesGlob, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Linter } from 'eslint'
import semver from 'semver'
import { parse } from 'yaml'
import { plugins } from './patch-plugins.mjs'
import { discoverBundles, excluded, importVisitors, isTestFile, sourceFiles } from './dependency-policy.mjs'

const errors = []
const outside = file => isAbsolute(file) || file === '..' || file.startsWith('../')
// Node's default discovery pattern, limited to the JS extensions checked here.
const testPattern = '**/{test,test/**/*,test-*,*[._-]test}.{js,mjs,cjs}'

// Only the positive files lists used here. Check directories and globs, not
// ignore rules or the actual tarball. npm always includes README/package.json.
function covered(file, patterns) {
  if (['README.md', 'package.json'].includes(file)) return true
  for (let path = file; path !== '.'; path = dirname(path)) {
    if (patterns.some(pattern => matchesGlob(path, pattern))) return true
  }
  return false
}

function checkPatches(pkg, exported, required, fail) {
  const patch = pkg.dsh.bundle?.patch
  const paths = Array.isArray(patch) ? patch : [patch]
  if (!paths.length || paths.some(p => typeof p !== 'string' || !p.trim() || isAbsolute(p))) {
    return fail('dsh.bundle.patch must be a relative file path or a non-empty list of paths')
  }
  for (const path of paths) {
    const file = required(path, 'dsh.bundle.patch')
    if (!file) continue
    try {
      // DSH !!js tags remain inert scalars; never execute bundle code.
      const rows = parse(readFileSync(file, 'utf8'), { logLevel: 'error' })
      if (!Array.isArray(rows) || !rows.length) {
        fail(`${path}: expected a non-empty YAML patch sequence`)
        continue
      }
      for (const name of plugins(rows)) {
        if (name !== pkg.name && !name.startsWith(`${pkg.name}/`)) continue
        if (!exported.has(`.${name.slice(pkg.name.length)}`)) fail(`${path}: plugin ${name} missing from exports`)
      }
    } catch (error) {
      fail(`${path}: invalid YAML: ${error.message}`)
    }
  }
}

function checkBundle({ dir, path, manifest: pkg }) {
  const fail = message => errors.push(`${path}: ${message}`)
  if (!semver.valid(pkg.version) || !/^\d/u.test(pkg.version) || pkg.version.trim() !== pkg.version) {
    fail('version must be an exact SemVer')
  }
  if (pkg.private !== true) fail('private must be true')
  if (pkg.scripts?.test !== 'node --test') fail('scripts.test must be node --test')
  if (pkg.repository?.directory !== path) fail(`repository.directory must be ${path}`)
  const homepage = `https://github.com/ffff2004/dsh-bundles/tree/main/${path}`
  if (pkg.homepage !== homepage) fail(`homepage must be ${homepage}`)

  let patterns
  if (pkg.files !== undefined) {
    if (!Array.isArray(pkg.files) || !pkg.files.every(p => typeof p === 'string' && p && !p.startsWith('!'))) {
      fail('files must be a list of positive patterns')
    } else patterns = pkg.files.map(p => p.replace(/^\.\//u, '').replace(/\/$/u, ''))
  }
  const root = realpathSync(dir)
  function required(file, from, checkCoverage = true) {
    const target = resolve(dir, file)
    file = relative(dir, target)
    if (outside(file) || file.split('/').includes('node_modules')) {
      fail(`${from}: ${file} is outside the bundle`)
    } else if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
      fail(`${from}: missing file ${file}`)
    } else if (outside(relative(root, realpathSync(target)))) {
      fail(`${from}: ${file} resolves outside the bundle`)
    } else {
      if (checkCoverage && patterns && !covered(file, patterns)) fail(`${from}: files does not cover ${file}`)
      return target
    }
  }
  required('README.md', 'package.json')
  const maintenance = required('maintenance.yaml', 'bundle', false)
  if (maintenance && parse(readFileSync(maintenance, 'utf8'))?.status === 'active') {
    required('verify.mjs', 'active bundle', false)
  }
  const sources = sourceFiles(dir).filter(file => required(file, 'source', false))
  if (!sources.some(file => matchesGlob(file, testPattern))) fail('no test file discoverable by node --test')
  const exported = checkExports(pkg, dir, required, fail)
  checkPatches(pkg, exported, required, fail)
  checkImports(dir, sources, required, fail)
}

function checkExports(pkg, dir, required, fail) {
  // Repository convention: direct targets and single-star subpath mappings.
  const entries = typeof pkg.exports === 'string' ? { '.': pkg.exports } : pkg.exports
  if (!entries || !Object.keys(entries).length) fail('missing exports')
  const exported = new Set()
  let candidates
  for (const [key, target] of Object.entries(entries ?? {})) {
    if ((key !== '.' && !key.startsWith('./')) || typeof target !== 'string' || !target.startsWith('./')
      || target.split('/').some(part => ['..', 'node_modules'].includes(part))
      || key.split('*').length > 2 || target.split('*').length !== key.split('*').length) {
      fail(`invalid or unsupported exports entry ${key}: ${target}`)
      continue
    }
    if (!key.includes('*')) {
      required(target, `exports ${key}`)
      exported.add(key)
      continue
    }
    // Node subpath stars can include slashes, unlike a filesystem glob star.
    const [prefix, suffix] = target.slice(2).split('*')
    candidates ??= globSync('**/*', { cwd: dir, exclude: excluded })
    const files = candidates.filter(f => f.startsWith(prefix) && f.endsWith(suffix)
      && f.length > prefix.length + suffix.length && statSync(join(dir, f), { throwIfNoEntry: false })?.isFile())
    if (!files.length) fail(`exports ${key}: no files match ${target}`)
    for (const file of files) {
      required(file, `exports ${key}`)
      exported.add(key.replace('*', () => file.slice(prefix.length, file.length - suffix.length)))
    }
  }

  return exported
}

function checkImports(dir, sources, required, fail) {
  const linter = new Linter()
  const root = realpathSync(dir)
  for (const file of sources.filter(file => !isTestFile(file))) {
    const source = join(dir, file)
    const collector = {
      meta: { schema: [] },
      create(context) {
        return importVisitors(context, (specifier, node) => {
          if (!/^\.{1,2}(?:\/|$)/u.test(specifier)) return
          const from = `${file}:${node.loc.start.line} (${specifier})`
          try {
            const commonJS = node.type === 'CallExpression'
            const request = commonJS ? resolve(dirname(source), specifier) : fileURLToPath(new URL(specifier, pathToFileURL(source)))
            const target = required(commonJS ? createRequire(source).resolve(specifier) : request, from)
            if (target && (isTestFile(relative(dir, request)) || isTestFile(relative(root, realpathSync(target))))) {
              fail(`${from}: production code cannot import test files`)
            }
          } catch (error) {
            fail(`${from}: ${error.message}`)
          }
        })
      },
    }
    const messages = linter.verify(readFileSync(source, 'utf8'), {
      plugins: { bundle: { rules: { imports: collector } } },
      rules: { 'bundle/imports': 'error' },
    }, { filename: file })
    for (const message of messages) fail(`${file}:${message.line}: ${message.message}`)
  }
}

try {
  const bundles = discoverBundles(process.argv[2] ?? '.')
  for (const bundle of bundles) checkBundle(bundle)
  if (!errors.length) console.log(`Bundle integrity passed: ${bundles.length} bundles`)
} catch (error) {
  errors.push(error.message)
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
}
