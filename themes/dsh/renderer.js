// Runs in the DSH desktop document before its built-in client modules load.
function installDshBridge(applyAppearance, createLinkedState) {
  if (location.protocol !== 'dsh-app:' || location.hostname !== 'app' || window !== top ||
      window.__closureDsh) return

  const accountModule = '@deepseek-ai/dsh-client-ui-settings-account'
  const question = /^(ask_user_question|ask_user_question_async|request_user_input)$/
  let context, sessionApi, observer, unmount
  let instance = crypto.randomUUID()
  let themeRequested = false

  // Keep the native module's lifecycle and use its already-authorized services.
  function wrap(registration) {
    if (registration.id !== accountModule || registration.chunk) return registration
    return { ...registration, factory(require) {
      const module = registration.factory(require)
      return { ...module, apply(ctx, ...args) {
        const result = module.apply(ctx, ...args)
        context = ctx
        // DSH scopes remotes per module. The account module only declares
        // remote:account, so acquire the session service in its own scope.
        if (typeof ctx.inject === 'function' && !module.inject?.includes?.('remote:session')) {
          ctx.inject(['remote', 'remote:session'], scope => {
            const api = scope.remote.session
            sessionApi = api
            scope.effect(() => () => {
              if (sessionApi !== api) return
              sessionApi = undefined
              stopObserving()
            }, 'Closure session monitor')
          })
        } else sessionApi = ctx.remote.session
        ctx.effect(() => () => {
          if (context === ctx) {
            reset()
            sessionApi = undefined
            context = undefined
          }
        }, 'Closure desktop companion')
        return result
      } }
    } }
  }

  function intercept(value) {
    if (typeof value?.load !== 'function') return
    let load = value.load
    Object.defineProperty(value, 'load', {
      configurable: true,
      get: () => registration => load.call(value, wrap(registration)),
      set: replacement => { load = replacement },
    })
  }

  if (window.__ModuleLoader__) intercept(window.__ModuleLoader__)
  else Object.defineProperty(window, '__ModuleLoader__', {
    configurable: true,
    get: () => undefined,
    set(value) {
      intercept(value)
      Object.defineProperty(window, '__ModuleLoader__', {
        configurable: true, enumerable: true, writable: true, value,
      })
    },
  })

  function answered(message) {
    return Array.isArray(message?.content) && message.content.some(block => {
      if (block.type !== 'text' || typeof block.text !== 'string' || block.text.length > 262144) return false
      try {
        const result = JSON.parse(block.text)
        return result.pending !== true && Array.isArray(result.answers)
      } catch { return false }
    })
  }

  function observe(ctx) {
    const remote = ctx.remote
    const model = createLinkedState()
    const began = Date.now()
    const sessions = new Map()
    const sessionLimit = 32
    let stopped = false, listing = false, nextList = 0
    let listRevision = 0
    let balance = { status: 'checking' }, reading = false, nextRead = 0, accountRevision = 0

    function applyTitle(session, title, seq) {
      if (title !== null && typeof title !== 'string') return
      if (Number.isSafeInteger(seq)) {
        if (seq < (session.titleSeq ?? 0)) return
        session.titleSeq = seq
      } else if (session.titleSeq != null) return
      session.title = title?.trim().slice(0, 100)
    }

    function applyUsageBaseline(session, projection) {
      const usage = projection?.values?.tokenUsage
      if (!usage || !Number.isSafeInteger(projection.asOfSeq) || projection.asOfSeq < session.usageSeq) return
      const buckets = [usage.uncachedInputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens]
      if (!buckets.every(value => Number.isSafeInteger(value) && value >= 0)) return
      const total = buckets.reduce((sum, value) => sum + value, 0)
      if (!Number.isSafeInteger(total)) return
      model.setUsageTotal(session.id, total)
      session.usageSeq = projection.asOfSeq
    }

    function endKind(record) {
      const reason = record.data?.reason?.kind
      return reason === 'completed' ? 'completed' : reason === 'error' ? 'error' : 'interrupted'
    }

    function event(session, record) {
      if (!Number.isSafeInteger(record?.seq) || record.seq <= session.seq) return
      session.seq = record.seq
      const { id, tools } = session
      const data = record.data || {}
      const at = record.time
      switch (record.type) {
        case 'session/title':
          applyTitle(session, data.title, record.seq)
          break
        case 'turn/start':
          session.restoredEnd = undefined
          session.pending = undefined
          session.running = true
          model.event(id, 'start', {}, at)
          break
        case 'turn/end': {
          session.restoredEnd = undefined
          session.pending = undefined
          session.running = false
          model.event(id, 'end', {
            kind: endKind(record),
            error: data.reason?.error,
          }, at)
          nextRead = 0
          break
        }
        case 'tool/call':
          model.event(id, 'mode', { mode: 'thinking' }, at)
          tools.set(data.callId, data.name)
          if (tools.size > 500) tools.delete(tools.keys().next().value)
          if (question.test(data.name)) {
            session.pending = undefined
            model.event(id, 'question', {}, at)
          }
          break
        case 'tool/result': {
          const callId = data.message?.toolCallId
          const name = tools.get(callId)
          tools.delete(callId)
          const failed = data.message?.isError === true
          model.event(id, 'tool', { failed }, at)
          if (question.test(name) && (failed || answered(data.message))) {
            session.pending = undefined
            model.event(id, 'answer', {}, at)
          }
          break
        }
        case 'user/message':
          if (data.source?.kind === 'user-question-reply') {
            session.pending = undefined
            model.event(id, 'answer', {}, at)
          }
          break
        case 'assistant/message': {
          const usage = data.usage
          if (!usage) break
          const total = usage.totalTokens ?? (usage.inputTokens + usage.outputTokens +
            (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0))
          if (!Number.isSafeInteger(total) || total < 0) break
          model.event(id, 'usage', { total, includedInTotal: record.seq <= session.usageSeq }, at)
          session.usageSeq = Math.max(session.usageSeq, record.seq)
          break
        }
      }
    }

    async function follow(session) {
      const abort = new AbortController()
      session.abort = abort
      try {
        const stream = sessionApi.follow({
          address: { kind: 'session', sessionId: session.id }, maxMessages: 20, assistantStream: true,
        }, abort.signal)
        for await (const value of stream) {
          if (abort.signal.aborted || stopped) break
          if (value.type === 'snapshot') {
            if (value.header?.origin === 'subagent') break
            if (value.cursor < session.seq) continue
            applyTitle(session, value.projections?.values?.title, value.projections?.asOfSeq)
            applyUsageBaseline(session, value.projections)
            for (const { event: record } of value.records) {
              if (!record || record.seq <= session.seq) continue
              if (record.time >= began) {
                event(session, record)
                continue
              }
              // Restore the last known state without replaying historical
              // notifications, errors or token increments on attachment.
              if (record.type === 'turn/end' && !session.running) {
                session.restoredEnd = endKind(record)
                model.seed(session.id, false, record.time)
              } else if (record.type === 'tool/call' && question.test(record.data?.name)) {
                session.tools.set(record.data.callId, record.data.name)
              } else if (record.type === 'tool/result') {
                session.tools.delete(record.data?.message?.toolCallId)
              }
            }
            session.seq = Math.max(session.seq, value.cursor)
            restoreQuestions(session, value.projections)
          } else if (value.type === 'event') event(session, value.event)
          else if (value.type === 'assistant-stream' && session.running) {
            const frame = value.frame
            if (frame.type !== 'chunk' || frame.chunk?.type === 'text-delta') {
              model.event(session.id, 'mode', { mode: frame.type === 'chunk' ? 'outputting' : 'thinking' }, frame.time)
            }
          }
        }
      } catch { /* The next session refresh reopens a disconnected stream. */ }
      finally {
        if (session.abort === abort) session.abort = undefined
      }
    }

    function remove(id) {
      sessions.get(id)?.abort?.abort()
      sessions.delete(id)
      model.remove(id)
    }

    function eligible(summary) {
      return typeof summary?.sessionId === 'string' && summary.sessionId.length > 0 &&
        summary.origin !== 'subagent' && (summary.running || summary.agentAvailable || sessions.has(summary.sessionId))
    }

    function restoreQuestions(session, projection) {
      const active = projection?.values?.userQuestions?.active
      if (Array.isArray(active) && projection.asOfSeq >= session.seq) {
        session.pending = active.length > 0 || undefined
      }
    }

    function track(summary) {
      const id = summary.sessionId
      let session = sessions.get(id)
      if (!session) {
        session = { id, seq: -1, usageSeq: -1, at: summary.updatedAt || 0, running: summary.running === true, tools: new Map() }
        sessions.set(id, session)
        // The opening journal emits the start of a turn begun after attachment.
        model.seed(id, session.running && session.at < began, session.at)
      }
      const projection = summary.projections
      const title = projection?.values?.title
      applyTitle(session, title === undefined ? summary.title : title,
        projection?.kind === 'sequenced' ? projection.asOfSeq : undefined)
      session.at = Math.max(session.at, summary.updatedAt || 0)
      if (projection?.kind === 'sequenced') {
        applyUsageBaseline(session, projection)
        restoreQuestions(session, projection)
        // Recover a stream that silently missed a turn across a host reconnect.
        if (projection.asOfSeq > session.seq && typeof summary.running === 'boolean' &&
            summary.running !== session.running) {
          session.running = summary.running
          session.restoredEnd = undefined
          model.seed(id, session.running, session.at)
          session.abort?.abort()
          session.abort = undefined
        }
      }
      if (sessionApi && !session.abort) void follow(session)
    }

    function refreshSelection() {
      listRevision++
      nextList = 0
    }

    const off = [
      remote.$on('api-session/added', summary => {
        refreshSelection()
        if (eligible(summary) && (sessions.has(summary.sessionId) || sessions.size < sessionLimit)) track(summary)
      }),
      remote.$on('api-session/removed', id => { remove(id); refreshSelection() }),
      remote.$on('api-session/status', refreshSelection),
      ctx.on('account-ui/change', (snapshot, changed) => {
        if (!changed) return
        accountRevision++
        balance = { status: snapshot?.view?.status === 'signed-out' ? 'signed-out' : 'checking' }
        nextRead = 0
      }),
    ]

    async function refreshSessions() {
      if (!sessionApi || listing || Date.now() < nextList) return
      listing = true
      nextList = Date.now() + 5000
      const revision = listRevision
      try {
        const result = await sessionApi.list({}, AbortSignal.timeout(10000))
        if (stopped || revision !== listRevision || !result.ok) return
        const selected = result.value.items.filter(eligible).sort((a, b) =>
          Number(!!b.running) - Number(!!a.running) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) ||
          a.sessionId.localeCompare(b.sessionId)).slice(0, sessionLimit)
        const ids = new Set(selected.map(summary => summary.sessionId))
        for (const id of sessions.keys()) if (!ids.has(id)) remove(id)
        for (const summary of selected) track(summary)
      } catch { /* A disconnected host is retried. */ }
      finally { listing = false }
    }

    function wallets(value) {
      if (!Array.isArray(value)) return []
      return value.filter(item => ['CNY', 'USD'].includes(item?.currency) &&
        typeof item.balance === 'string' && /^-?\d+(?:\.\d+)?$/.test(item.balance) &&
        item.balance.length < 64 && Number.isFinite(Number(item.balance)))
        .map(({ currency, balance }) => ({ currency, balance }))
    }

    async function refreshBalance() {
      if (reading || Date.now() < nextRead) return
      reading = true
      nextRead = Date.now() + 60000
      const revision = accountRevision
      let result
      try {
        const locale = ctx.locale.getSnapshot().active
        const metadata = ctx.get('accountUi').clientMetadata(locale)
        const timeout = AbortSignal.timeout(12000)
        const response = await Promise.race([
          remote.account.getBalance(metadata),
          new Promise(resolve => timeout.addEventListener('abort', () => resolve(null), { once: true })),
        ])
        if (response?.ok) result = response.value
      } catch { /* Expose a status, without copying account or request details. */ }
      finally { reading = false }
      if (stopped || accountRevision !== revision) return
      balance = result?.status === 'ready'
        ? { status: 'ready', wallets: wallets(result.value), bonusWallets: wallets(result.bonusWallets) }
        : { status: result === null ? 'signed-out' : 'unavailable' }
      if (balance.status === 'unavailable') nextRead = Math.min(nextRead, Date.now() + 5000)
    }

    return {
      snapshot() {
        void refreshSessions()
        void refreshBalance()
        const state = model.snapshot()
        for (const row of state.conversations) {
          const session = sessions.get(row.id)
          if (session?.title) row.title = session.title
          if (session?.restoredEnd) {
            row.taskEnded = true
            row.turnEnd.kind = session.restoredEnd
          }
          if (session?.pending != null) row.waiting = session.pending
        }
        return { state, balance }
      },
      dispose() {
        stopped = true
        for (const unsubscribe of off) if (typeof unsubscribe === 'function') unsubscribe()
        for (const id of sessions.keys()) remove(id)
      },
    }
  }

  function stopObserving() {
    observer?.dispose()
    observer = undefined
    instance = crypto.randomUUID()
  }

  function reset() {
    stopObserving()
    unmount?.()
    unmount = undefined
  }

  window.__closureDsh = {
    update({ theme, linked }) {
      const ready = Boolean(context && document.body)
      if (!ready) return { ready, booted: window.__ModuleLoader__?.mode === 'live' }
      if (theme !== themeRequested || (theme && !unmount)) {
        unmount?.()
        unmount = theme ? applyAppearance(context) : undefined
        themeRequested = theme
      }
      if (linked && !observer) observer = observe(context)
      if (!linked && observer) stopObserving()
      return { ready, themed: Boolean(unmount), instance, ...observer?.snapshot() }
    },
    dispose: reset,
  }
}
