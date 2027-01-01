// One account, one reset timer. Waiting never owns the shared upstream fetch.
const RETRY_MS = 60_000

export function createGuard({ quota, turns, threshold }) {
  const pending = new Set()
  let windows = []
  let checkedAt = 0
  let switching = false
  let timer
  let disposed = false

  function schedule(low) {
    clearTimeout(timer)
    if (!pending.size || !low.length || switching) return
    const now = Date.now()
    const latest = Math.max(...low.map(window => window.resetsAt ?? 0))
    // If a cached reading predicted a reset that has since passed, check now.
    // Only postpone when a read *after* that deadline still found low usage.
    const due = latest > checkedAt ? latest : checkedAt + RETRY_MS
    // Node treats delays above INT32_MAX as 1ms. Re-arm distant deadlines.
    const delay = Math.min(2_147_483_647, Math.max(0, due - now))
    timer = setTimeout(() => {
      if (Date.now() < due) wake()
      else void quota.checkUsage(true, () => disposed || !pending.size)
    }, delay)
    timer.unref?.()
  }

  function wake() {
    const limit = threshold()
    const low = windows.filter(window => window.remainingPercent < limit)
    for (const request of pending) {
      if (!limit || (request.ready && (turns.allowed(request.id) || (!switching && !low.length)))) request.finish()
    }
    schedule(low)
  }

  function checkAccount() {
    return quota.checkUsage(false, () => disposed || !pending.size)
  }

  const unsubscribe = quota.observe((result) => {
    if (result.invalidated) {
      if (pending.size) void checkAccount()
      return
    }
    if (result.switched) {
      switching = true
      windows = []
      clearTimeout(timer)
      turns.clearGrants()
      return
    }
    switching = false
    if (result.status === 'ok') windows = result.usage.windows
    else if (result.status === 'no-plan') windows = []
    // Transport failures preserve known low windows. Missing or stale reset
    // instants get a bounded retry instead of a zero-delay loop.
    checkedAt = Date.now()
    wake()
  })

  function wait(id, signal) {
    signal?.throwIfAborted()
    if (disposed) throw new Error('codex-live: quota guard disposed')
    if (!threshold()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const abort = () => finish(signal.reason)
      const request = { id, finish }
      function finish(error) {
        if (!pending.delete(request)) return
        signal?.removeEventListener('abort', abort)
        request.unblock?.()
        if (!pending.size) clearTimeout(timer)
        if (error !== undefined) reject(error)
        else resolve()
      }
      pending.add(request)
      signal?.addEventListener('abort', abort, { once: true })
      void quota.checkUsage(false, () => disposed || !threshold() || turns.allowed(id)).then(() => {
        if (!pending.has(request)) return
        request.ready = true
        wake()
        if (pending.has(request)) request.unblock = turns.block(id)
      }, finish)
    })
  }

  return {
    wait, wake,
    checkAccount,
    dispose() {
      disposed = true
      unsubscribe()
      clearTimeout(timer)
      for (const request of pending) request.finish(new Error('codex-live: quota guard disposed'))
    },
  }
}
