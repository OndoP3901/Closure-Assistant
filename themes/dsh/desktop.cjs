const fs = require('node:fs/promises')
const path = require('node:path')
const net = require('node:net')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')
const { connect, connectBrowser, evaluate } = require('../workbuddy/lib/cdp.cjs')
const { powershellJson } = require('../workbuddy/lib/windows.cjs')

const root = path.join(process.env.LOCALAPPDATA, 'ClosureCompanion/bridges/dsh-cdp')
const sessionFile = path.join(root, 'session.json')
const readyFile = path.join(root, 'ready.json')
const requestFile = path.join(root, 'dsh-request.json')
const snapshotFile = path.join(root, 'dsh.json')
const executable = path.resolve(process.env.CLOSURE_DSH_EXE || '')
const readJson = file => fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null)
const samePath = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase()
const live = pid => {
  if (!Number.isSafeInteger(pid) || pid < 1) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

const { writeJson } = require('../state-file.cjs')

async function start(command, args, visible) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const child = spawn(command, args, { stdio: 'ignore', env, detached: true, windowsHide: !visible })
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  child.unref()
  return child.pid
}

async function endpoint(port, method) {
  const response = await fetch(`http://127.0.0.1:${port}/json/${method}`, {
    redirect: 'error', signal: AbortSignal.timeout(1800),
  })
  if (!response.ok) throw new Error('DSH 调试连接暂不可用。')
  return response.json()
}

async function verify(session) {
  const { port, pid } = session
  if (!samePath(session.executable, executable) || !live(pid) ||
      !Number.isInteger(port) || port < 1024 || port > 65535) return false
  return powershellJson(`
    $process = Get-Process -Id $env:CLOSURE_DSH_PID -ErrorAction SilentlyContinue
    $listeners = @(Get-NetTCPConnection -LocalPort $env:CLOSURE_DSH_PORT -State Listen -ErrorAction SilentlyContinue)
    [bool]($process.Path -eq $env:CLOSURE_DSH_EXE -and $listeners.Count -gt 0 -and
      !($listeners | Where-Object { $_.LocalAddress -ne '127.0.0.1' -or $_.OwningProcess -ne $process.Id }))
  `, { CLOSURE_DSH_PORT: String(port), CLOSURE_DSH_PID: String(pid), CLOSURE_DSH_EXE: executable })
}

async function browserFor(session) {
  if (!await verify(session)) return null
  const { webSocketDebuggerUrl: browser } = await endpoint(session.port, 'version')
  if (typeof browser !== 'string' || !browser.startsWith(`ws://127.0.0.1:${session.port}/devtools/browser/`) ||
      (session.browser && browser !== session.browser)) return null
  return browser
}

async function startHost() {
  const running = await powershellJson(`
    [bool](Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $env:CLOSURE_DSH_EXE -and $_.MainWindowHandle -ne 0 }
    )
  `, { CLOSURE_DSH_EXE: executable })
  if (running) throw new Error('请从系统托盘退出 DSH，再从桌宠菜单启动联动。')
  const server = net.createServer()
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  const pid = await start(executable, ['--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${port}`], true)
  const session = { executable, pid, port }
  for (let attempt = 0; attempt < 55 && live(pid); attempt++) {
    try {
      await endpoint(port, 'version')
      const browser = await browserFor(session)
      if (browser) return { ...session, browser }
    } catch { /* Chromium is still opening its listener. */ }
    await delay(300)
  }
  throw new Error('DSH 未打开联动端口。请从系统托盘退出 DSH 后重试。')
}

function isPage(target) {
  if (target?.type !== 'page' || typeof target.url !== 'string') return false
  try {
    const url = new URL(target.url)
    return url.protocol === 'dsh-app:' && url.host === 'app' && !url.username && !url.password
  } catch { return false }
}

async function rendererSource() {
  const [client, css, bridge, { TOKENS }] = await Promise.all([
    fs.readFile(path.join(__dirname, 'src/theme.mjs'), 'utf8'),
    fs.readFile(path.join(__dirname, 'src/theme.css'), 'utf8'),
    fs.readFile(path.join(__dirname, 'renderer.js'), 'utf8'),
    import(pathToFileURL(path.join(__dirname, 'src/palette.mjs')).href),
  ])
  const source = client
    .replace(/^import .*\r?\n/m, `const TOKENS = ${JSON.stringify(TOKENS)};\n`)
    .replace(/^export function applyAppearance/m, 'function applyAppearance')
  const shared = async name => fs.readFile(path.join(__dirname, 'runtime', name), 'utf8')
    .catch(error => {
      if (error.code !== 'ENOENT') throw error
      return fs.readFile(path.join(__dirname, '../../shared/companion', name), 'utf8')
    })
  const [state, errors] = await Promise.all([shared('linked-state.cjs'), shared('error-summary.cjs')])
  return `(() => {
    const errorSummary = (() => { const module = {}; ${errors}\n return module.exports })();
    const linked = (() => { const module = {}; const require = () => errorSummary; ${state}\n return module.exports })();
    ${source}
    ${bridge}
    installDshBridge(ctx => applyAppearance(ctx, ${JSON.stringify(css)}), linked.createLinkedState)
  })()`
}

async function release(entry) {
  if (entry.client.closed) return
  if (entry.script) await entry.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.script }).catch(() => {})
  await evaluate(entry.client, 'window.__closureDsh?.dispose()').catch(() => {})
  entry.client.close()
}

async function installBridge(client, source) {
  try {
    await client.send('Page.enable')
    const script = await client.send('Page.addScriptToEvaluateOnNewDocument', { source, runImmediately: true })
    if (!script?.identifier) throw new Error('DSH 页面脚本未注册。')
    return script.identifier
  } catch (error) {
    client.close()
    throw error
  }
}

async function worker(id) {
  const session = await readJson(sessionFile)
  if (session?.id !== id || !await browserFor(session)) return
  const source = await rendererSource()
  const anchor = await connectBrowser(session.browser, session.port)
  let entry, lastRevision
  try {
    while (!anchor.closed) {
      const control = await readJson(sessionFile)
      if (!control) {
        if (await fs.stat(sessionFile).then(() => true, error => error.code !== 'ENOENT')) {
          await delay(750)
          continue
        }
        break
      }
      if (control.id !== id) break
      const request = await readJson(requestFile)
      const at = Date.now()
      const linked = request?.enabled === true && request.updatedAt <= at + 5000 && at - request.updatedAt < 18000
      try {
        const pages = (await endpoint(session.port, 'list')).filter(isPage)
        const target = pages.find(page => page.id === entry?.id) ?? pages[0]
        if (entry && (entry.id !== target?.id || entry.client.closed)) {
          await release(entry)
          entry = undefined
        }
        if (target && !entry) {
          const client = await connect(target.webSocketDebuggerUrl, session.port)
          const script = await installBridge(client, source)
          entry = { id: target.id, client, since: at, reloaded: false, script }
        }
        if (entry) {
          const options = JSON.stringify({ theme: control.theme, linked })
          const result = await evaluate(entry.client, `window.__closureDsh?.update(${options})`)
          if (result?.ready) {
            if (control.revision !== lastRevision && result.themed === control.theme) {
              await writeJson(readyFile, { id, revision: control.revision })
              lastRevision = control.revision
            }
            if (linked && result.state) await writeJson(snapshotFile, {
              version: 1, host: 'dsh', instance: result.instance, updatedAt: Date.now(),
              state: result.state, balance: result.balance,
            })
          } else if (result?.booted && !entry.reloaded && at - entry.since > 2500) {
            // The existing document may have registered its account module before attachment.
            entry.reloaded = true
            await entry.client.send('Page.reload')
          }
        }
      } catch { /* Retry on renderer navigation or a temporary local connection failure. */ }
      await delay(750)
    }
  } finally {
    if (entry) await release(entry)
    anchor.close()
  }
}

async function main(mode) {
  if (!['enable', 'link'].includes(mode) || !process.env.CLOSURE_DSH_EXE) throw new Error('DSH 启动参数无效。')
  await fs.mkdir(root, { recursive: true })
  const previous = await readJson(sessionFile)
  const browser = previous && await browserFor(previous).catch(() => null)
  const host = browser ? previous : await startHost()
  const reuse = browser && live(previous.worker)
  const session = { ...host, id: reuse ? previous.id : randomUUID(), revision: randomUUID(), theme: mode === 'enable' }
  await writeJson(sessionFile, session)
  if (!reuse) {
    session.worker = await start(process.execPath, [__filename, 'worker', session.id], false)
    await writeJson(sessionFile, session)
  }
  for (let attempt = 0; attempt < 110 && live(session.worker); attempt++) {
    const ready = await readJson(readyFile)
    if (ready?.id === session.id && ready.revision === session.revision) return
    await delay(250)
  }
  throw new Error('DSH 页面未建立联动。请确认客户端已打开主界面后重试。')
}

if (require.main === module) {
  const [mode, id] = process.argv.slice(2)
  ;(mode === 'worker' ? worker(id) : main(mode)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
module.exports = { installBridge }
