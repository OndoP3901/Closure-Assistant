// Global shortcuts remain registered during capture. An already bound chord arrives
// through the host channel, while new combinations arrive as ordinary key events.
export function createShortcuts({ api, panel, button, reposition }) {
  const labels = ['显示/隐藏', '一键静音', 'Agent 监控', '设置面板']
  const menu = document.createElement('details')
  const summary = document.createElement('summary')
  summary.textContent = '快捷键设置'
  const form = document.createElement('fieldset')
  form.style.cssText = 'margin:0;padding:4px 0 0;border:none;min-width:0'
  form.disabled = true
  const master = document.createElement('input')
  master.type = 'checkbox'
  const label = document.createElement('label')
  label.style.cssText = 'display:flex;gap:4px;align-items:center;margin-bottom:5px'
  label.append(master, '启用全局快捷键')
  form.append(label)
  const status = document.createElement('div')
  status.style.cssText = 'overflow-wrap:anywhere;margin-top:4px'
  status.setAttribute('role', 'status')
  let saved, defaults, draft, editing = -1, timer, saving = false
  const rows = labels.map((text, index) => {
    const row = document.createElement('div')
    row.className = 'shortcut-row'
    const record = button('', () => begin(index))
    record.setAttribute('aria-label', '录入' + text)
    const clear = button('清除', () => {
      cancel()
      draft.bindings[index] = null
      render()
      message('保存后生效')
    })
    clear.setAttribute('aria-label', '清除' + text)
    row.append(text, record, clear)
    form.append(row)
    return { record, clear }
  })
  function message(text, error = false) {
    status.textContent = text
    status.style.color = error ? '#ffb8c9' : '#b7c8e8'
    reposition()
  }
  function render() {
    master.checked = draft.enabled
    rows.forEach(({ record, clear }, index) => {
      const chord = draft.bindings[index]
      record.textContent = editing === index ? '请按组合键…' : chord || '未绑定'
      record.style.color = editing === index ? '#ffb8d8' : draft.enabled ? '#dfe4f0' : '#9299ac'
      record.disabled = !draft.enabled
      clear.disabled = !draft.enabled || !chord
    })
  }
  function cancel() {
    if (editing < 0) return
    editing = -1
    clearTimeout(timer)
    window.removeEventListener('keydown', keydown, true)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('pagehide', cancel)
    api.record(false).catch(console.error)
    render()
    message('')
  }
  function capture(chord) {
    if (editing < 0) return false
    draft.bindings[editing] = chord
    cancel()
    message('保存后生效')
    return true
  }
  function keydown(event) {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.repeat || /^(Control|Alt|Shift|Meta)(Left|Right)$/.test(event.code)) return
    if (event.code === 'Escape') return cancel()
    const mods = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Win'].filter(Boolean)
    const key = event.code.replace(/^(Key|Digit)/, '')
    if (!mods.length || (mods.join() === 'Shift' && !/^F\d+$/.test(key)) ||
        !/^([A-Z0-9]|F([1-9]|1[013-9]|2[0-4]))$/.test(key)) {
      message('请用 Ctrl、Alt 或 Win 搭配字母、数字或功能键（F12 除外）。', true)
      return
    }
    capture([...mods, key].join('+'))
  }
  async function begin(index) {
    const same = editing === index
    cancel()
    if (same) return
    editing = index
    render()
    message('按下组合键，Esc 取消。')
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('blur', cancel)
    window.addEventListener('pagehide', cancel)
    timer = setTimeout(cancel, 15000)
    try { await api.record(true) }
    catch (error) { cancel(); message(String(error), true) }
  }
  master.onchange = () => {
    const enabled = master.checked
    cancel()
    draft.enabled = enabled
    render()
    message('保存后生效')
  }
  const actions = document.createElement('div')
  actions.style.cssText = 'display:flex;justify-content:space-between;gap:6px;margin-top:7px'
  actions.append(button('恢复默认', () => {
    cancel()
    draft = structuredClone(defaults)
    render()
    message('保存后生效')
  }), button('保存快捷键', async () => {
    cancel()
    saving = true
    form.disabled = true
    try {
      await api.save(draft)
      saved = structuredClone(draft)
      warning = ''
      summary.textContent = '快捷键设置'
      message('已保存')
    } catch (error) {
      message(String(error), true)
    } finally {
      saving = false
      form.disabled = false
    }
  }))
  form.append(actions)
  menu.append(summary, form, status)
  panel.append(menu)
  menu.ontoggle = () => {
    if (!menu.open) cancel()
    reposition()
  }
  let warning = ''
  api.ready.then(value => {
    defaults = value.defaults
    saved = value.config
    draft = structuredClone(saved)
    form.disabled = false
    render()
    if (value.warning) {
      warning = value.warning
      summary.textContent = '快捷键设置 · 需要检查'
      message(warning, true)
    }
  }).catch(() => message('无法读取快捷键设置。', true))
  function close() {
    cancel()
    if (saved && !saving) {
      draft = structuredClone(saved)
      render()
      message(warning, true)
    }
  }
  return { capture, close }
}
