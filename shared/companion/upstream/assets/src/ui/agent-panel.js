import { createDailyUsage } from './daily-usage.js'
import { createPanelShell, logo, path, positionBesidePet } from './panel-shell.js'

const icons = {
  down:path('<path d="m6 9 6 6 6-6"/>'),right:path('<path d="m9 6 6 6-6 6"/>'),
  ask:path('<path d="M20 13a4 4 0 0 1-4 4H9l-5 4v-5a4 4 0 0 1-2-3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z"/><path d="M9 8a2 2 0 1 1 3 2l-1 1m0 2h.01"/>'),
  run:path('<path d="M2 12h5l3-8 4 16 3-8h5"/>'),
  think:path('<circle cx="12" cy="12" r="9"/><path d="M8 12h.1m3.9 0h.1m3.9 0h.1" stroke-width="2.8"/>'),
  done:path('<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>'),
  clock:path('<circle cx="12" cy="12" r="9"/><path d="M12 6v6l3 2"/>'),
  calendar:path('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  filter:path('<path d="M3 6h18M6 12h12M9 18h6"/>'),
  coin:path('<circle cx="12" cy="12" r="9"/><path d="m12 7 4 5-4 5-4-5z"/>'),
  wallet:path('<rect x="2" y="5" width="20" height="15" rx="3"/><path d="M22 10h-6v5h6M5 5l13-3v3"/>'),
  idle:path('<circle cx="12" cy="12" r="7"/>'),
  error:path('<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3h.01"/>'),
}

const states = {
  waiting: ['等待回答', 'ask', '#ffc26e'],
  thinking: ['思考中', 'think', '#baabff'],
  outputting: ['输出中', 'run', '#60e3bf'],
  completed: ['已完成', 'done', '#a6aecb'],
  interrupted: ['已中断', 'idle', '#ffc26e'],
  error: ['任务失败', 'error', '#ff849d'],
  idle: ['空闲', 'idle'],
  unavailable: ['状态暂不可用', 'idle'],
}

const filters = { all: '全部任务', waiting: '等待回答', active: '进行中', completed: '已完成',
  error: '任务失败', interrupted: '已中断', idle: '空闲' }
const category = task => ['thinking', 'outputting'].includes(task.task) ? 'active' : task.task
const priority = task => ({ waiting: 0, active: 1, error: 2, interrupted: 3, completed: 4 }[category(task)] ?? 5)

function add(parent, tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text != null) el.textContent = text
  parent.append(el)
  return el
}

function period(minutes) {
  if (minutes === 10080) return '每周'
  if (!minutes) return '当前模型'
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天'
  if (minutes % 60 === 0) return minutes / 60 + ' 小时'
  return minutes + ' 分钟'
}

function resetText(at, countdown, now) {
  if (at <= now) return '等待额度刷新'
  const pad = n => String(n).padStart(2, '0')
  if (!countdown) {
    const date = new Date(at)
    return (date.getMonth() + 1) + '/' + date.getDate() + ' ' +
      pad(date.getHours()) + ':' + pad(date.getMinutes()) + ' 重置'
  }
  const minutes = Math.ceil((at - now) / 60000)
  const days = Math.floor(minutes / 1440)
  return (days ? days + ' 天 ' : '') + pad(Math.floor(minutes / 60) % 24) + ':' +
    pad(minutes % 60) + ' 后重置'
}

function wallets(column, agent) {
  const groups = new Map()
  for (const [source, label] of [[agent.wallets, '充值'], [agent.bonusWallets, '赠送']]) {
    for (const { currency, balance } of source || []) {
      if (!groups.has(currency)) groups.set(currency, [])
      groups.get(currency).push([label, Number(balance)])
    }
  }
  for (const [currency, entries] of groups) {
    const amount = n => (currency === 'CNY' ? '¥ ' : currency + ' ') +
      n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
    const box = add(column, 'div', 'amount')
    add(box, 'span', 'symbol').innerHTML = icons.wallet
    add(box, 'span', '', '钱包余额')
    add(box, 'strong', '', amount(entries.reduce((sum, [, n]) => sum + n, 0)))
    box.title = entries.map(([label, n]) => label + ' ' + amount(n)).join('　')
  }
}

function account(column, agent) {
  for (const { minutes, remaining, resetsAt } of agent.quota || []) {
    if (!Number.isFinite(remaining)) continue
    const percent = Math.max(0, Math.min(100, Math.round(remaining * 10) / 10)) + '%'
    const group = add(column, 'div', 'window')
    const ring = add(group, 'div', 'ring')
    ring.style.setProperty('--remaining', percent)
    if (remaining <= 10) ring.style.setProperty('--accent', '#ff849d')
    add(ring, 'b', '', percent)
    const label = add(group, 'div', 'period')
    add(label, 'b', '', period(minutes) + '额度')
    if (Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt <= 8.64e15) {
      const time = add(label, 'time')
      time.dataset.reset = resetsAt
      time.dateTime = new Date(resetsAt).toISOString()
    } else add(label, 'span', '', '重置时间未上报')
  }
  const credits = agent.credits
  if (credits?.unlimited || credits?.balance != null) {
    const inline = column.childElementCount > 0
    const box = add(column, 'div', inline ? 'credit' : 'amount')
    add(box, 'span', 'symbol').innerHTML = icons.coin
    add(box, 'span', '', agent.host === 'codex' ? 'ChatGPT 积分' : '可用积分')
    const value = credits.unlimited ? '不限量' : String(credits.balance).replace(/^\d+/, digits =>
      digits.replace(/\B(?=(\d{3})+(?!\d))/g, ','))
    add(box, 'strong', '', value)
  }
  if (agent.wallets || agent.bonusWallets) wallets(column, agent)
  if (!column.childElementCount) {
    column.textContent = ({
      'signed-out': '未登录官方账号', checking: '正在查询额度…', disconnected: '等待额度连接',
      ready: agent.host === 'dsh' ? '暂无钱包' : '暂无额度数据',
    })[agent.accountStatus] || '额度暂不可用'
  }
}

function compact(n) {
  if (n < 1000) return String(n)
  const [unit, suffix] = n >= 1e6 ? [1e6, 'M'] : [1e3, 'k']
  return Number((n / unit).toFixed(unit === 1e6 ? 2 : 1)) + suffix
}

function renderTask(group, agent, task) {
  const waiting = task.task === 'waiting'
  const row = add(group, 'div', waiting ? 'task wait' : 'task')
  const title = task.title || '会话 · ' + String(task.id).slice(-8)
  add(row, 'span', 'task-name', title).title = title
  const [label, symbol, color] = states[task.task] || states.unavailable
  const status = add(row, 'span', 'state')
  status.innerHTML = icons[symbol]
  status.append(label)
  if (color) status.style.color = color

  const { total, turn, scope } = task.tokenUsage || {}
  const tokens = add(row, 'span', 'tokens')
  const observed = scope === 'observed' || (agent.host === 'dsh' && scope !== 'conversation')
  const details = []
  if (Number.isSafeInteger(turn)) details.push('本轮 Token ' + turn.toLocaleString('zh-CN'))
  if (Number.isSafeInteger(total)) details.push((observed ? '联动累计' : '对话') + ' Token ' + total.toLocaleString('zh-CN'))
  tokens.textContent = details.length ? compact(total ?? turn) + ' tok' : '未上报'
  tokens.title = details.join(' · ') || '客户端未上报 Token 用量'
  if (observed && details.length) add(tokens, 'span', '', '联动累计')
}

function renderRow(list, agent, tasks, collapsed, toggle) {
  const row = add(list, 'article')
  row.dataset.agent = agent.host
  const app = add(row, 'div', 'app')
  const open = tasks.length > 0 && !collapsed
  const who = add(app, 'button', 'identity')
  who.disabled = !tasks.length
  if (tasks.length) who.setAttribute('aria-expanded', String(open))
  who.onclick = () => toggle(agent.host)
  who.innerHTML = open ? icons.down : icons.right
  const mark = add(who, 'span', 'logo')
  if (Object.hasOwn(logo, agent.host)) mark.innerHTML = logo[agent.host]
  else mark.textContent = agent.name?.[0] || '?'
  add(who, 'strong', '', agent.name || agent.host)
  if (tasks.length) {
    add(who, 'span', 'caption badge', tasks.length)
    if (collapsed && tasks.some(t => t.task === 'waiting')) add(who, 'span', 'pending', '等待回答')
  } else {
    add(who, 'span', 'caption', (states[agent.task] || states.idle)[0])
  }
  account(add(app, 'div', 'account'), agent)
  if (open) {
    const group = add(row, 'div', 'group')
    for (const task of tasks) renderTask(group, agent, task)
  }
}

export function createAgentPanel({ host, shortcuts, onClose }) {
  const { panel, header, rows: list, footer } = createPanelShell('closure-agents', 'Agent 监控')
  header.insertAdjacentHTML('beforeend', '<div class="switch" role="group" aria-label="重置时间显示方式">' +
    '<button>' + icons.calendar + '重置时间</button><button>' + icons.clock + '倒计时</button></div>')
  const observe = createDailyUsage(localStorage)
  const collapsed = new Set()
  const overview = document.createElement('div')
  overview.className = 'overview'
  list.before(overview)
  const counters = {}
  for (const [key, icon] of [['waiting', 'ask'], ['active', 'run'], ['completed', 'done']]) {
    const button = add(overview, 'button', key)
    button.innerHTML = icons[icon]
    button.append(filters[key])
    counters[key] = add(button, 'b')
    button.onclick = () => select(filter === key ? 'all' : key)
  }
  const menu = add(overview, 'div', 'filter')
  const trigger = add(menu, 'button')
  trigger.innerHTML = icons.filter + '<span></span>' + icons.down
  const choices = add(menu, 'div', 'choices')
  function dropdown(open) {
    choices.hidden = !open
    trigger.setAttribute('aria-expanded', String(open))
    if (!panel.hidden) position()
  }
  dropdown(false)
  trigger.onclick = () => dropdown(choices.hidden)
  panel.addEventListener('pointerdown', event => {
    if (!choices.hidden && !menu.contains(event.target)) dropdown(false)
  })
  for (const [key, label] of Object.entries(filters)) {
    const choice = add(choices, 'button', '', label)
    choice.onclick = () => select(key)
  }
  footer.innerHTML = '<span class="count"></span><span class="today"></span><span class="keys"></span><button>收起面板</button>'
  const buttons = panel.querySelectorAll('.switch button')
  const count = panel.querySelector('.count')
  const keys = panel.querySelector('.keys')
  let countdown = localStorage.getItem('closure-countdown') === '1'
  const today = footer.querySelector('.today')
  let timer, last, agents = [], filter = 'all', emptyMessage
  const isOpen = () => !panel.hidden

  function refreshTimes() {
    const now = Date.now()
    for (const time of list.querySelectorAll('time')) {
      const text = resetText(Number(time.dataset.reset), countdown, now)
      if (time.textContent !== text) time.textContent = text
    }
  }

  function mode(value) {
    countdown = value
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(Boolean(i) === value)))
    refreshTimes()
  }
  buttons.forEach((button, i) => {
    button.onclick = () => {
      mode(Boolean(i))
      localStorage.setItem('closure-countdown', String(i))
    }
  })
  panel.querySelector('footer button').onclick = close

  function position() { positionBesidePet(panel, host) }

  function select(key) {
    filter = key
    dropdown(false)
    if (key !== 'all') collapsed.clear()
    list.scrollTop = 0
    render()
  }

  function toggle(host) {
    if (collapsed.has(host)) collapsed.delete(host)
    else collapsed.add(host)
    render()
  }

  function render() {
    const scroll = list.scrollTop
    list.replaceChildren()
    const totals = { waiting: 0, active: 0, completed: 0 }
    const order = ['codex', 'workbuddy', 'dsh', 'antigravity']
    const rank = agent => order.includes(agent.host) ? order.indexOf(agent.host) : order.length
    for (const agent of [...agents].sort((a, b) => rank(a) - rank(b))) {
      const tasks = agent.tasks || []
      for (const task of tasks) {
        const key = category(task)
        if (Object.hasOwn(totals, key)) totals[key]++
      }
      const visible = tasks.filter(t => filter === 'all' || category(t) === filter)
      if (!visible.length && filter !== 'all') continue
      visible.sort((a, b) => priority(a) - priority(b))
      renderRow(list, agent, visible, collapsed.has(agent.host), toggle)
    }
    for (const [key, el] of Object.entries(counters)) {
      el.textContent = totals[key]
      el.parentElement.setAttribute('aria-pressed', String(key === filter))
    }
    trigger.querySelector('span').textContent = filters[filter]
    for (const button of choices.children) button.setAttribute('aria-pressed', String(button.textContent === filters[filter]))
    overview.hidden = !agents.length
    if (overview.hidden) dropdown(false)
    if (!agents.length) add(list, 'div', 'empty', emptyMessage)
    else if (!list.childElementCount) add(list, 'div', 'empty', '暂无符合条件的任务')
    count.textContent = agents.length + ' / ' + agents.length + ' 已连接'
    count.classList.toggle('online', agents.length > 0)
    refreshTimes()
    list.scrollTop = scroll
    position()
  }

  function update(state) {
    const linked = state?.closureCompanion?.agents
    const enabled = (linked || []).filter(agent => agent.enabled !== false)
    // Keep the usage baseline across a temporary disconnect, but hide offline clients.
    const sum = linked ? observe(enabled) : null
    if (panel.hidden) return
    const next = enabled.filter(agent => agent.connected === true)
    emptyMessage = !linked ? '正在读取联动状态…' : enabled.length
      ? '暂无已连接的 Agent，连接后会自动显示'
      : '尚未开启联动，请在桌宠设置中选择客户端'
    const key = JSON.stringify([emptyMessage, next, sum])
    if (last === key) return
    last = key
    agents = next
    today.replaceChildren('今日用量　')
    add(today, 'b', '', sum == null ? '—' : compact(sum))
    today.append(' Tokens')
    today.title = '在线客户端今日观测增量' + (sum == null ? '，暂无上报' : ' · ' + sum.toLocaleString('zh-CN') + ' Tokens')
    render()
  }

  function open(state) {
    if (isOpen()) return
    if (!panel.isConnected) document.body.append(panel)
    panel.hidden = false
    mode(countdown)
    update(state)
    timer = setInterval(refreshTimes, 1000)
    keys.replaceChildren()
    shortcuts?.ready.then(({ config, warning }) => {
      const chord = config.enabled && config.bindings[2]
      if (chord && !warning?.includes(chord)) {
        for (const key of chord.split('+')) add(keys, 'kbd', '', key)
      }
    }).catch(() => {})
  }

  function close() {
    if (panel.hidden) return
    panel.hidden = true
    clearInterval(timer)
    dropdown(false)
    agents = []
    filter = 'all'
    list.replaceChildren()
    last = undefined
    onClose()
  }

  return { open, close, update, position, isOpen, contains: target => panel.contains(target),
    dispose() { close(); panel.remove() } }
}
