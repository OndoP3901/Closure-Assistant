export function createUpdates(api, panel, button, reposition) {
  const box = document.createElement('section')
  const row = document.createElement('div')
  const current = document.createElement('span')
  row.className = 'setting'
  current.textContent = '桌宠版本'
  const check = button('检查更新', () => run(() => api.check(), '正在连接 GitHub…'))
  check.dataset.checkUpdate = ''
  row.append(current, check)
  const status = document.createElement('div')
  status.setAttribute('role', 'status')
  status.style.cssText = 'color:#b7c8e8;overflow-wrap:anywhere'
  const details = document.createElement('details')
  const summary = document.createElement('summary')
  const notes = document.createElement('div')
  notes.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:155px;overflow:auto;user-select:text;margin:5px 0'
  const hint = document.createElement('div')
  hint.textContent = '下载并校验 GitHub 正式版，安装后自动重启桌宠。'
  hint.style.color = '#b7c8e8'
  let offered = null
  const install = button('更新并重启', () => {
    if (offered) run(() => api.install(offered), '正在下载并校验，完成后将重启…')
  })
  install.style.cssText += ';width:100%;margin-top:6px;background:#563654'
  details.append(summary, notes, hint, install)
  details.hidden = true
  details.ontoggle = reposition
  box.append(row, status, details)
  panel.append(box)

  let busy = false
  let revision = 0
  function lock(value) {
    check.disabled = install.disabled = value
  }
  async function refresh() {
    if (busy) return
    const request = ++revision
    try {
      const { current: version, state } = await api.status()
      if (request !== revision) return
      current.textContent = '当前版本 v' + version
      lock(state.checking || state.installing)
      status.textContent = state.installing ? '正在下载并校验，完成后将重启…'
        : state.checking ? '正在连接 GitHub…' : state.message
      const pkg = state.package
      if (offered !== pkg?.version) details.open = false
      offered = pkg?.version
      details.hidden = !pkg
      if (pkg) {
        summary.textContent = '发现新版 v' + pkg.version + ' · ' + (pkg.size / 1048576).toFixed(1) + ' MB'
        const text = pkg.notes || '此版本未提供更新说明。'
        if (notes.textContent !== text) notes.textContent = text
      }
    } catch {
      status.textContent = '读取更新状态失败，请重新打开菜单。'
    }
    reposition()
  }
  async function run(action, message) {
    if (busy) return
    busy = true
    revision++
    lock(true)
    status.textContent = message
    reposition()
    let failure
    try { await action() }
    catch (error) { failure = String(error) }
    finally {
      busy = false
      lock(false)
      await refresh()
      if (failure) {
        status.textContent = failure
        reposition()
      }
    }
  }
  return { refresh }
}
