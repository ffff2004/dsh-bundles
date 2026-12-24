import { readFileSync } from 'node:fs'
import semver from 'semver'
import { parse } from 'yaml'

export function check(condition, message) {
  if (!condition) throw new Error(message)
}

export function at(file, validate) {
  try {
    return validate()
  } catch (cause) {
    throw new Error(`${file}: ${cause.message}`, { cause })
  }
}

export function fields(value, key, names) {
  const valid = value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
  check(valid, `${key} must contain exactly ${names.join(', ')}`)
}

export function version(value, key) {
  check(typeof value === 'string' && /^\d/u.test(value) && value === value.trim() && semver.valid(value),
    `${key} must be an exact SemVer without a prefix`)
}

export function validateReference(reference, range, tags, file) {
  fields(reference, 'dsh.reference', ['tag', 'commit'])
  const { tag, commit } = reference
  check(typeof tag === 'string' && tag.startsWith('dsh-v'), 'expected dsh-v<version> tag')
  const baseline = tag.slice('dsh-v'.length)
  version(baseline, 'dsh.reference.tag')
  check(typeof commit === 'string' && /^[a-f0-9]{40}$/u.test(commit), 'expected full lowercase commit SHA')
  const previous = tags.get(tag)
  check(!previous || previous.commit === commit, `${tag} commit conflicts with ${previous?.file}`)
  tags.set(tag, { file, commit })
  check(typeof range === 'string' && range.trim() && semver.validRange(range, { includePrerelease: true }),
    'engines.dsh must be a non-empty valid SemVer range')
  check(semver.satisfies(baseline, range, { includePrerelease: true }), `${tag} outside engines.dsh ${range}`)
  return baseline
}

export function readBaseline(tags = new Map()) {
  const file = 'dsh.yaml'
  return at(file, () => {
    const data = parse(readFileSync(file, 'utf8'))
    fields(data, 'baseline', ['reference', 'defaults'])
    fields(data.defaults, 'defaults', ['engines'])
    check(typeof data.defaults.engines === 'string' && !/[\r\n]/u.test(data.defaults.engines),
      'defaults.engines must be a single-line SemVer range')
    validateReference(data.reference, data.defaults.engines, tags, file)
    return data
  })
}
