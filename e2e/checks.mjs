// End-to-end checks against a freshly started NextOP app (template defaults), driven over the
// Chrome DevTools Protocol. Run through e2e/run.mjs, or against any app started with
// --remote-debugging-port (NEXTOP_CDP=http://127.0.0.1:<port>). Uses only Node built-ins.
const CDP = process.env.NEXTOP_CDP ?? 'http://127.0.0.1:9333'
const OUTSIDE_FILE = process.platform === 'win32' ? 'C:/Windows/win.ini' : '/etc/hostname'
const results = []
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`) }

async function connect(targetFilter) {
    const targets = await (await fetch(`${CDP}/json/list`)).json()
    const target = targets.find(targetFilter)
    if (!target) throw new Error('target not found: ' + JSON.stringify(targets.map((t) => t.url)))
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let id = 0
    const pending = new Map()
    ws.onmessage = (event) => {
        const msg = JSON.parse(event.data)
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    }
    const send = (method, params = {}) => new Promise((resolve) => { const i = ++id; pending.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })) })
    const evaluate = async (expression) => {
        const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (res.result?.exceptionDetails) return { error: res.result.exceptionDetails.exception?.description ?? res.result.exceptionDetails.text }
        return { value: res.result?.result?.value }
    }
    return { ws, send, evaluate, url: target.url }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const main = await connect((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:'))
const origin = new URL(main.url).origin
console.log('main window:', main.url)

// ── HTTP protection of the local server ──
const plain = await fetch(origin + '/')
check('server rejects requests without the app token', plain.status === 403, `status ${plain.status}`)
const http = await import('node:http')
const rebinding = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: new URL(origin).port, path: '/', headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode)).on('error', () => resolve(-1))
})
check('server rejects a foreign Host header (DNS rebinding)', rebinding === 403, `status ${rebinding}`)

// ── Renderer API surface ──
const bridge = await main.evaluate(`({ desktop: typeof window.desktop, ipc: typeof window.desktop?.ipcRenderer?.invoke, nextop: typeof window.nextop, require: typeof require, process: typeof process })`)
check('preload exposes window.desktop / window.nextop', bridge.value?.desktop === 'object' && bridge.value?.ipc === 'function' && bridge.value?.nextop === 'object', JSON.stringify(bridge.value))
check('no Node in the renderer (sandbox, contextIsolation)', bridge.value?.require === 'undefined' && bridge.value?.process === 'undefined')

// ── Commands from the renderer ──
const greet = await main.evaluate(`window.desktop.ipcRenderer.invoke('nextop:command', 'greet', { name: 'Ada' }, null)`)
check('command greet (validated input → result)', typeof greet.value === 'string' && greet.value.includes('Hello, Ada'), greet.value ?? greet.error)

const invalid = await main.evaluate(`window.desktop.ipcRenderer.invoke('nextop:command', 'greet', { name: '' }, null)`)
check('command rejects invalid input (zod via Standard Schema)', !!invalid.error && /Invalid input/.test(invalid.error), (invalid.error ?? '').split('\n')[0])

const unknown = await main.evaluate(`window.desktop.ipcRenderer.invoke('nextop:command', 'constructor', {}, null)`)
check('unknown / prototype command names are rejected', !!unknown.error && /Unknown command/.test(unknown.error))

const stream = await main.evaluate(`(async () => {
  const events = []
  const off = window.desktop.ipcRenderer.on('nextop:command-event', (id, e) => { if (id === 'cid-1') events.push(e) })
  const result = await window.desktop.ipcRenderer.invoke('nextop:command', 'countdown', { from: 3 }, 'cid-1')
  off()
  return { result, events }
})()`)
check('streaming command emits progress events', stream.value?.result === 'liftoff' && JSON.stringify(stream.value?.events) === '[3,2,1]', JSON.stringify(stream.value ?? stream.error))

const sys = await main.evaluate(`window.desktop.ipcRenderer.invoke('nextop:command', 'systemInfo', undefined, null)`)
check('command without input', !!sys.value?.electron, JSON.stringify(sys.value))

// ── Preload allowlist + main-process checks ──
const blocked = await main.evaluate(`window.desktop.ipcRenderer.invoke('evil:channel')`)
check('preload blocks non-allowlisted channels', !!blocked.error && /not an allowed invoke channel/.test(blocked.error))

const fsOutside = await main.evaluate(`window.desktop.fs.readFile(${JSON.stringify(OUTSIDE_FILE)})`)
check('fs outside allowedRoots is denied', !!fsOutside.error && /Access denied|outside/.test(fsOutside.error))

const fsInside = await main.evaluate(`(async () => { await window.desktop.fs.writeFile('e2e.txt', 'ok'); return await window.desktop.fs.readFile('e2e.txt') })()`)
check('fs inside userData works', fsInside.value === 'ok', fsInside.error ?? '')

const shell = await main.evaluate(`window.desktop.ipcRenderer.invoke('shell-execute', { command: 'cmd', args: ['/c','echo','x'] })`)
check('shell disabled by default', shell.value?.success === false && /disabled/.test(shell.value?.error ?? ''), JSON.stringify(shell.value))

const store = await main.evaluate(`(async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => window.desktop.ipcRenderer.invoke('store:set', 'k' + i, i)))
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => window.desktop.ipcRenderer.invoke('store:get', 'k' + i)))
  return all.every((v, i) => v === i)
})()`)
check('20 concurrent store writes all persisted', store.value === true, store.error ?? '')

const perm = await main.evaluate(`navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state)`)
check('geolocation permission denied by default', perm.value === 'denied', String(perm.value ?? perm.error))

// ── Server Action → main-process command through the utility-process bridge ──
// Hydration / runtime errors: the template turns Next's own indicator off (devIndicators: false), so
// collect what React and Next report on the console and as uncaught errors instead.
await main.send('Page.enable')
await main.send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.__nextopErrors = []
  const original = console.error
  console.error = function (...args) { window.__nextopErrors.push(args.map(String).join(' ')); return original.apply(this, args) }
  addEventListener('error', (e) => window.__nextopErrors.push(String(e.message)))
` })
await main.evaluate(`location.href = '/demo'`)
await sleep(6000)
const issues = await main.evaluate(`(() => {
  if (!Array.isArray(window.__nextopErrors)) return 'error hook not installed'
  const errors = window.__nextopErrors.filter((m) => /hydrat|did not match|Uncaught|Error:/i.test(m))
  return errors.length ? errors[0].slice(0, 160) : 'none'
})()`)
check('demo page renders without Next.js errors (hydration)', issues.value === 'none', String(issues.value ?? issues.error))

// ── Dev indicator: drawn by the preload (closed shadow root) in dev only; pages can't reach its channels ──
const devMode = !process.env.NEXTOP_E2E_PACKAGED
const indicator = await main.evaluate(`(async () => {
  for (let i = 0; i < 20 && !document.querySelector('nextop-dev-indicator'); i++) await new Promise((r) => setTimeout(r, 250))
  const host = document.querySelector('nextop-dev-indicator')
  let bridge = 'allowed'
  try { await window.desktop.ipcRenderer.invoke('nextop:dev:info') } catch (e) { bridge = /not an allowed/.test(String(e)) ? 'blocked' : String(e) }
  return { present: !!host, openShadow: !!host?.shadowRoot, bridge }
})()`)
check(devMode ? 'dev indicator is shown (closed shadow root)' : 'no dev indicator in the packaged app',
    devMode ? indicator.value?.present === true && indicator.value.openShadow === false : indicator.value?.present === false,
    JSON.stringify(indicator.value ?? indicator.error))
check('pages cannot call the dev indicator channels', indicator.value?.bridge === 'blocked', JSON.stringify(indicator.value?.bridge))
const action = await main.evaluate(`(async () => {
  const form = document.querySelector('form')
  if (!form) return 'no form (page not loaded yet)'
  form.requestSubmit()
  for (let i = 0; i < 60; i++) {
    const text = document.querySelector('[data-testid=output]')?.textContent ?? ''
    if (text.includes('serverGreet')) return text
    await new Promise((r) => setTimeout(r, 500))
  }
  return 'timeout: ' + document.querySelector('[data-testid=output]')?.textContent
})()`)
check('Server Action calls a main-process command + desktop.app.getVersion', typeof action.value === 'string' && /Hello, Grace.*via Server Action.*app v/.test(action.value), (action.value ?? action.error ?? '').trim())
check('Server Action knows its window (signed webContents id)', /from window #[1-9]\d*\b/.test(action.value ?? ''), (action.value ?? '').match(/window #\S+/)?.[0] ?? '')
check('server-called command streams ctx.emit events back', /countdown 2,1 → liftoff/.test(action.value ?? ''), (action.value ?? '').match(/countdown.*/)?.[0] ?? '')

// ── SQLite: the "notes" database from nextop.config `databases` is migrated before the server starts ──
const note = await main.evaluate(`(async () => {
  const form = document.querySelector('[data-testid=note-form]')
  if (!form) return 'no note form'
  form.requestSubmit()
  for (let i = 0; i < 40; i++) {
    const text = document.querySelector('[data-testid=output]')?.textContent ?? ''
    const line = text.split('\\n').find((l) => l.startsWith('saveNote'))
    if (line) return line
    await new Promise((r) => setTimeout(r, 500))
  }
  return 'timeout'
})()`)
check('Server Action writes to a migrated SQLite database (openDatabase)', /saveNote → saved note #[1-9]\d* · [1-9]\d* in notes\.db/.test(note.value ?? ''), String(note.value ?? note.error))

// ── Content Security Policy (template proxy.ts) ──
const csp = await main.evaluate(`fetch(location.href).then((r) => r.headers.get('content-security-policy'))`)
check('pages are served with a nonce-based CSP', typeof csp.value === 'string' && /script-src [^;]*'nonce-[^']+'[^;]*'strict-dynamic'/.test(csp.value), String(csp.value ?? csp.error).slice(0, 90))
const nonced = await main.evaluate(`[...document.scripts].filter((s) => !s.src && s.textContent.trim()).map((s) => !!s.nonce)`)
check('every inline script Next renders carries the nonce', Array.isArray(nonced.value) && nonced.value.length > 0 && nonced.value.every(Boolean), JSON.stringify(nonced.value ?? nonced.error))
// HTML injection (the XSS path: innerHTML, injected markup) — 'strict-dynamic' trusts scripts that
// already-running code creates, so the meaningful test is markup that tries to run script.
const injected = await main.evaluate(`(async () => {
  const violations = []
  document.addEventListener('securitypolicyviolation', (e) => violations.push(e.violatedDirective))
  window.__nextopInjected = false
  const box = document.createElement('div')
  box.innerHTML = '<img src="data:," onerror="window.__nextopInjected = true">'
  document.body.appendChild(box)
  await new Promise((r) => setTimeout(r, 500))
  box.remove()
  return { ran: window.__nextopInjected, violations }
})()`)
check('CSP blocks script injected as HTML', injected.value?.ran === false && injected.value.violations.length > 0, JSON.stringify(injected.value ?? injected.error))

// ── Navigation guard + internal window capabilities ──
const nav = await main.evaluate(`(async () => { location.href = 'https://nextopapp.vercel.app/'; await new Promise((r) => setTimeout(r, 1500)); return location.origin })()`)
check('navigation to a foreign origin is blocked', nav.value === origin, String(nav.value ?? nav.error))

await main.evaluate(`window.desktop.ipcRenderer.send('open-internal-window', 'https://attacker.example/', { webPreferences: { nodeIntegration: true } })`)
await main.evaluate(`window.desktop.ipcRenderer.send('open-internal-window', '/demo', { width: 500, height: 400, webPreferences: { nodeIntegration: true, sandbox: false } })`)
await sleep(8000)
const targets = await (await fetch(`${CDP}/json/list`)).json()
check('internal window to a foreign URL was refused', !targets.some((t) => t.url.includes('attacker.example')))
const internalTargets = targets.filter((t) => t.type === 'page' && t.url.startsWith(origin) && t.id !== undefined)
check('internal window opened on the app origin', internalTargets.length >= 2, `${internalTargets.length} app pages`)

const allPages = []
for (const t of internalTargets) {
    const c = await connect((x) => x.id === t.id)
    const caps = await c.evaluate(`(async () => {
      const r = {}
      r.require = typeof require
      try { await window.desktop.fs.readFile('e2e.txt'); r.fs = 'allowed' } catch (e) { r.fs = /capability/.test(String(e)) ? 'denied' : String(e) }
      try { await window.desktop.ipcRenderer.invoke('read-clipboard', 'clipboard'); r.clipboard = 'allowed' } catch (e) { r.clipboard = 'denied' }
      return r
    })()`)
    allPages.push({ ...caps.value, id: t.id })
    c.ws.close()
}
const internal = allPages.find((p) => p?.fs === 'denied')
check('internal window: no Node even though the renderer asked for nodeIntegration', allPages.every((p) => p?.require === 'undefined'))
check('internal window: fs denied, clipboard allowed (capabilities)', !!internal && internal.clipboard === 'allowed', JSON.stringify(allPages.map(({ id, ...rest }) => rest)))

// ── Server Actions act with the calling window's capabilities (security.serverCallerRole) ──
if (internal) {
    const c = await connect((x) => x.id === internal.id)
    const roleAction = await c.evaluate(`(async () => {
      const form = document.querySelector('form')
      if (!form) return 'no form'
      form.requestSubmit()
      for (let i = 0; i < 60; i++) {
        const text = document.querySelector('[data-testid=output]')?.textContent ?? ''
        if (text.includes('serverGreet')) return text
        await new Promise((r) => setTimeout(r, 500))
      }
      return 'timeout'
    })()`)
    c.ws.close()
    check('internal window: Server Action cannot reach a command it lacks the capability for',
        typeof roleAction.value === 'string' && /✖.*internal window lacks the "commands" capability/.test(roleAction.value),
        (roleAction.value ?? roleAction.error ?? '').trim())
} else {
    check('internal window: Server Action cannot reach a command it lacks the capability for', false, 'no internal window')
}

main.ws.close()
const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
