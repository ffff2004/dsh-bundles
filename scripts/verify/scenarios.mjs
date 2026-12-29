// A successful import, setup, or empty scaffold is not evidence of a passing check.
export async function scenarios(verify, context) {
  const tests = []
  async function test(name, callback) {
    const item = { name, status: 'unverified' }
    tests.push(item)
    const start = Date.now()
    try {
      await callback()
      item.status = 'passed'
    } catch (error) {
      item.status = 'failed'
      throw error
    } finally { item.ms = Date.now() - start }
  }
  try {
    await verify({ ...context, test })
    if (!tests.length) throw Error('No scenarios executed')
    if (tests.some(t => t.status !== 'passed')) throw Error('Incomplete scenario')
    return { tests, status: 'passed' }
  } catch (error) {
    const status = tests.some(t => t.status === 'failed') ? 'failed' : 'unverified'
    return { tests, status, error: error?.stack ?? String(error) }
  }
}
