// Persist only per-client totals for the current local day. Conversation IDs stay in memory.
export function createDailyUsage(storage) {
  const key = 'closure-daily-tokens'
  const clients = new Map()
  let day, totals
  const valid = n => Number.isSafeInteger(n) && n >= 0

  return function observe(agents, now = new Date()) {
    const today = now.toDateString()
    if (today !== day) {
      day = today
      clients.clear()
      totals = new Map()
      try {
        const saved = JSON.parse(storage.getItem(key))
        if (saved?.day === day) {
          for (const [host, n] of Object.entries(saved.totals)) if (valid(n)) totals.set(host, n)
        }
      } catch { /* A missing or damaged cache starts a new count. */ }
    }
    const enabled = new Set(agents.map(agent => agent.host))
    for (const host of clients.keys()) if (!enabled.has(host)) clients.delete(host)
    let sum = 0, reported = false, changed = false
    for (const { host, instance, connected, tasks, task } of agents) {
      if (connected !== true) continue
      if (task !== 'unavailable' && Array.isArray(tasks)) {
        const previous = clients.get(host)
        const same = previous && previous.instance === instance
        const samples = new Map()
        for (const { id, tokenUsage: usage } of tasks) {
          const before = same ? previous.samples.get(id) : undefined
          const total = usage?.total
          if (!valid(total)) {
            samples.set(id, before ?? null)
            continue
          }
          samples.set(id, usage)
          let delta = 0
          // Never import a pre-existing conversation balance on initial connection.
          if (before && before.scope === usage.scope) {
            delta = Math.max(0, total - before.total)
          } else if (same && !before && !usage.baseline && valid(usage.turn)) {
            delta = Math.min(usage.turn, total)
          }
          if (delta || !totals.has(host)) {
            totals.set(host, (totals.get(host) ?? 0) + delta)
            changed = true
          }
        }
        clients.set(host, { instance, samples })
      }
      if (totals.has(host)) {
        reported = true
        sum += totals.get(host)
      }
    }
    if (changed) {
      try { storage.setItem(key, JSON.stringify({ day, totals: Object.fromEntries(totals) })) }
      catch { /* Keep counting in memory if storage is unavailable. */ }
    }
    return reported ? sum : null
  }
}
