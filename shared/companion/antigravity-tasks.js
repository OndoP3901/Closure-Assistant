function installAntigravityTasks(createLinkedState) {
  if (window !== top) return null
  const version = 2
  const existing = window.__closureAntigravityTasks
  if (existing?.version === version) return existing.snapshot()
  existing?.dispose()

  function findStore() {
    const shell = document.querySelector('.agy-shell, .agy-inset-shell')
    if (!shell) return null
    const fiber = Object.keys(shell).find(key => key.startsWith('__reactFiber$'))
    const pending = []
    for (let node = shell[fiber]; node; node = node.return) {
      pending.push(node.memoizedProps?.value)
      for (let context = node.dependencies?.firstContext; context; context = context.next) {
        pending.push(context.memoizedValue)
      }
    }
    return pending.map(value => value?.store ?? value).find(store =>
      typeof store?.subscribe === 'function' && store.getState?.()?.trajectorySummaries?.summaries)
  }

  const store = findStore()
  if (!store) return null

  // Antigravity 2.36's CascadeRunStatus and ExecutorTerminationReason enums.
  const idle = 1
  const running = 2
  const canceling = 3
  const busy = 4
  const canceled = 2
  const failures = new Set([1, 3, 6, 11])
  const internalTrajectories = new Set([22, 23]) // Side questions and commit messages.
  const instance = crypto.randomUUID()
  const state = createLinkedState()
  const tracked = new Map()
  let previous, lease = Date.now()

  function eligible(id, summary) {
    const metadata = summary.trajectoryMetadata
    return /^[\w-]{1,128}$/.test(id) && !metadata?.parentConversationId &&
      !metadata?.isBattleModeFork && !metadata?.sourceMetadata?.hideFromConversationList &&
      !internalTrajectories.has(summary.trajectoryType)
  }

  function forget(id) {
    tracked.delete(id)
    state.remove(id)
  }

  function read() {
    const slice = store.getState().trajectorySummaries
    if (!slice?.hasLoadedInitialSummaries) {
      previous = undefined
      return
    }
    const summaries = slice.summaries
    if (summaries === previous) return
    const baseline = previous === undefined
    const at = Date.now()
    for (const [id, summary] of Object.entries(summaries)) {
      const prior = previous?.[id]
      if (summary === prior) continue
      if (!eligible(id, summary)) {
        forget(id)
        continue
      }
      const older = tracked.get(id)
      const active = !summary.killed && (summary.notFullyIdle === true || [running, canceling, busy].includes(summary.status))
      const cancelRequested = summary.status === canceling || older?.cancelRequested === true
      if (active && !older?.active) {
        if (baseline || (prior && !eligible(id, prior))) state.seed(id, true, at)
        else state.event(id, 'start', {}, at)
        tracked.set(id, { active, at, cancelRequested: summary.status === canceling })
      } else if (!active && older?.active && (summary.status === idle || summary.killed)) {
        if (baseline) state.seed(id, false, older.at)
        else {
          const reason = summary.latestExecutorTerminationReason
          const kind = failures.has(reason) ? 'error'
            : reason === canceled || cancelRequested || summary.interrupted || summary.killed || !reason ? 'interrupted' : 'completed'
          state.event(id, 'end', { kind, error: kind === 'error' ? 'Antigravity 任务失败' : undefined }, at)
        }
        tracked.set(id, { active, at })
      } else if (active && older?.active) {
        older.cancelRequested = cancelRequested
        if (summary.stepCount !== prior?.stepCount) {
          state.event(id, 'mode', { mode: 'thinking' }, at)
          older.at = at
        }
      }
    }
    for (const id of tracked.keys()) {
      if (!Object.hasOwn(summaries, id)) forget(id)
    }
    if (tracked.size > 128) {
      const older = [...tracked].sort((a, b) => Number(a[1].active) - Number(b[1].active) || a[1].at - b[1].at)
      for (const [id] of older.slice(0, tracked.size - 128)) forget(id)
    }
    previous = summaries
  }

  const unsubscribe = store.subscribe(read)
  read()
  const timer = setInterval(() => {
    if (Date.now() - lease > 15000) window.__closureAntigravityTasks?.dispose()
  }, 5000)
  const observer = {
    version,
    snapshot() {
      lease = Date.now()
      return { instance, conversations: state.snapshot().conversations }
    },
    dispose() {
      clearInterval(timer)
      unsubscribe()
      delete window.__closureAntigravityTasks
    },
  }
  window.__closureAntigravityTasks = observer
  return observer.snapshot()
}
