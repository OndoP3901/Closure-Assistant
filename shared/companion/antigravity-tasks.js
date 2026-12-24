function installAntigravityTasks(createLinkedState) {
  if (window !== top) return null
  const version = 5
  const existing = window.__closureAntigravityTasks
  if (existing?.version === version) return existing.snapshot()
  existing?.dispose()

  function findServices() {
    const shell = document.querySelector('.agy-shell, .agy-inset-shell')
    if (!shell) return null
    const fiber = Object.keys(shell).find(key => key.startsWith('__reactFiber$'))
    const pending = []
    let current = shell[fiber]
    let root = current
    while (root?.return) root = root.return
    if (current?.alternate && root.alternate && root.stateNode?.current === root.alternate) current = current.alternate
    for (let node = current; node; node = node.return) {
      pending.push(node.memoizedProps?.value)
      for (let context = node.dependencies?.firstContext; context; context = context.next) {
        pending.push(context.memoizedValue)
      }
    }
    const store = pending.map(value => value?.store ?? value).find(store =>
      typeof store?.subscribe === 'function' && store.getState?.()?.trajectorySummaries?.summaries)
    const client = pending.find(value => typeof value?.getCascadeTrajectory === 'function')
    return { store, client }
  }

  const { store, client } = findServices() || {}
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
  let previous, selected, lease = Date.now(), inFlight = 0, stopped = false

  function endKind(summary, cancelRequested) {
    const reason = summary.latestExecutorTerminationReason
    return failures.has(reason) ? 'error'
      : reason === canceled || cancelRequested || summary.interrupted || summary.killed || !reason ? 'interrupted' : 'completed'
  }

  function count(value) {
    const n = typeof value === 'bigint' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : value
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined
  }

  // Antigravity 2.43 exposes per-response protobuf counters on the steps.
  // outputTokens already includes thinkingOutputTokens and responseOutputTokens.
  function usageOf(id, summary, result) {
    const trajectory = result?.trajectory
    const steps = trajectory?.steps
    if (trajectory?.cascadeId !== id || !Array.isArray(steps) ||
        (summary.trajectoryId && trajectory.trajectoryId !== summary.trajectoryId) ||
        steps.length < Math.max(summary.stepCount || 0, result.numTotalSteps || 0)) return
    const start = count(summary.lastUserInputStepIndex) ?? steps.findLastIndex(step => step.type === 14)
    const seen = new Set()
    let total = 0, turn = 0, reported = false, turnReported = false
    for (const [index, step] of steps.entries()) {
      const usage = step.metadata?.modelUsage
      if (!usage) continue
      const key = usage.responseId || usage.messageId || usage.providerAssignedMessageId
      if (key && seen.has(key)) continue
      const input = count(usage.inputTokens), output = count(usage.outputTokens)
      if (input == null || output == null || !Number.isSafeInteger(total + input + output)) return
      if (key) seen.add(key)
      total += input + output
      reported = true
      if (start >= 0 && index >= start) {
        turn += input + output
        turnReported = true
      }
    }
    if (reported) return { total, turn: turnReported ? turn : null, scope: 'conversation' }
  }

  async function readUsage(id, task, summary) {
    task.reading = true
    inFlight++
    let timer
    try {
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, 10000) })
      const result = await Promise.race([client.getCascadeTrajectory({ cascadeId: id }), timeout])
      if (stopped || tracked.get(id) !== task) return
      const usage = usageOf(id, summary, result)
      if (usage) task.usage = { ...usage, baseline: task.baseline }
      if (usage?.turn != null) task.attempts = 0
      else task.attempts++
    } catch { task.attempts++ }
    finally {
      clearTimeout(timer)
      inFlight--
      task.reading = false
      task.nextRead = task.attempts > 0 && task.attempts < 4 ? Date.now() + 1000 * task.attempts : Infinity
      if (task.active && previous?.[id]?.stepCount !== summary.stepCount) task.nextRead = Date.now() + 5000
    }
  }

  function track(id, fields) {
    const prior = tracked.get(id)?.usage
    const usage = prior && fields.active ? { ...prior, turn: null } : prior
    tracked.set(id, { nextRead: 0, attempts: 0, baseline: false, usage, ...fields })
  }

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
    const current = store.getState()
    const slice = current.trajectorySummaries
    if (!slice?.hasLoadedInitialSummaries) {
      previous = undefined
      return
    }
    const summaries = slice.summaries
    const focused = current.conversation?.convoState?.cascadeId
    if (summaries === previous && selected === focused) return
    if (selected !== focused && tracked.get(selected)?.restored) forget(selected)
    selected = focused
    const baseline = previous === undefined
    const at = Date.now()
    for (const [id, summary] of Object.entries(summaries)) {
      const prior = previous?.[id]
      if (summary === prior && id !== focused) continue
      if (!eligible(id, summary)) {
        forget(id)
        continue
      }
      const older = tracked.get(id)
      // A blocked run can be reported as idle until its interaction is resolved.
      const waiting = !summary.killed && Array.isArray(summary.waitingSteps) && summary.waitingSteps.length > 0
      const active = !summary.killed && (waiting || summary.notFullyIdle === true || [running, canceling, busy].includes(summary.status))
      const cancelRequested = summary.status === canceling || older?.cancelRequested === true
      if (active && !older?.active) {
        if (baseline || (prior && !eligible(id, prior))) state.seed(id, true, at)
        else state.event(id, 'start', {}, at)
        track(id, { active, at, baseline, cancelRequested: summary.status === canceling })
      } else if (!active && older?.active && (summary.status === idle || summary.killed)) {
        if (baseline) state.seed(id, false, older.at)
        else {
          const kind = endKind(summary, cancelRequested)
          state.event(id, 'end', { kind, error: kind === 'error' ? 'Antigravity 任务失败' : undefined }, at)
        }
        track(id, { active, at, baseline: older.baseline && !older.usage })
      } else if (!older && id === focused && summary.status === idle && summary.stepCount > 0 &&
                 summary.latestExecutorTerminationReason) {
        // Restore only the open conversation, without replaying a completion.
        const time = summary.lastModifiedTime
        const modified = Number(time?.seconds) * 1000 + Math.floor((time?.nanos || 0) / 1e6)
        const last = Number.isSafeInteger(modified) ? Math.min(at, modified) : 0
        state.seed(id, false, last)
        track(id, { active: false, at: last, baseline: true, restored: endKind(summary, false) })
      } else if (active && older?.active) {
        older.cancelRequested = cancelRequested
        if (summary.stepCount !== prior?.stepCount) {
          state.event(id, 'mode', { mode: 'thinking' }, at)
          older.nextRead = Math.min(older.nextRead, older.at + 5000)
          older.at = at
        }
      }
      if (active) {
        const task = tracked.get(id)
        if (waiting !== Boolean(task.waiting) && !baseline && !(prior && !eligible(id, prior))) {
          state.event(id, waiting ? 'question' : 'answer', {}, at)
        }
        task.waiting = waiting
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
      const { conversations } = state.snapshot()
      for (const row of conversations) {
        const summary = previous?.[row.id], task = tracked.get(row.id)
        if (!summary || !task) continue
        const title = [summary.annotations?.title, summary.title, summary.summary]
          .find(text => typeof text === 'string' && text.trim())
        if (title) row.title = title.trim().slice(0, 100)
        row.waiting = task.active && task.waiting === true
        if (task.restored) {
          row.taskEnded = true
          row.turnEnd.kind = task.restored
        }
        if (task.usage) row.closureCompanion.tokenUsage = task.usage
        if (client && !task.reading && inFlight < 2 && lease >= task.nextRead) {
          void readUsage(row.id, task, summary)
        }
      }
      return { instance, conversations }
    },
    dispose() {
      stopped = true
      clearInterval(timer)
      unsubscribe()
      delete window.__closureAntigravityTasks
    },
  }
  window.__closureAntigravityTasks = observer
  return observer.snapshot()
}
