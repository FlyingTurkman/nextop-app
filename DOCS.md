# NextOP — Documentation

> The fullstack React framework for the desktop. Real Next.js on the inside, a native Electron shell on the outside.

This document is the single source of truth for the NextOP API. It is written to be
self-contained — everything needed to build a documentation website (concepts, install flow,
CLI, every hook/component, the security model, and the IPC surface) lives here.

- **Repository:** https://github.com/FlyingTurkman/nextop-app
- **Packages:** `create-nextop-app` (scaffolder), `nextop-app` (runtime library + `nextop` CLI)
- **Status:** `1.2.x` stable line · `2.0.0-canary` on the npm `next` tag (this chapter 0).
- **Platform focus:** Windows (PowerShell). macOS/Linux work but are less validated.

---

## 0. NextOP 2.0 (canary)

2.0 adds a framework-owned Electron layer on top of everything below. Chapters 1–13 still apply.
The 1.x setup (`registerNextOP`, §6) remains supported for custom main processes. Upgrade guide:
[MIGRATION.md](MIGRATION.md).

### 0.1 Project layout

```
nextop.config.ts        ← the app's description (window, security, commands, plugins, …)
electron/main.ts        ← createApp(config) — nothing else
electron/commands.ts    ← your typed native commands (optional)
electron/assets/        ← icons
app/                    ← Next.js App Router
```

### 0.2 `nextop.config.ts` reference (`nextop-app/config`)

| Key | Type | Default | |
|---|---|---|---|
| `appName` | `string` | Electron app name | Splash text, default window title. |
| `icon` | `string` | — | Path relative to the project root. |
| `window` | `{ width, height, minWidth, minHeight, title, backgroundColor, frame, titleBarStyle, autoHideMenuBar, rememberState }` | 1200×800, `rememberState: true` | Main window. |
| `splash` | `boolean \| { html, width, height }` | on in production | Shown while the Next server starts. |
| `singleInstance` | `boolean` | `true` | A second launch focuses the running app (and forwards deep links). |
| `protocols` | `string[]` | `[]` | Deep-link schemes → `useDeepLink`. |
| `security.fs` | `{ mode, allowedRoots }` | `allowed`, `['userData']` | Roots: Electron path names (`userData`, `documents`, …) or paths. |
| `security.shell` | `{ mode, allowedCommands, requireConsent }` | `none` | As in §10. |
| `security.capabilities` | `{ main?, internal? }` | `main: '*'`, `internal: [window, clipboard, notification, dialog, external]` | API groups per window role (§0.5). |
| `security.permissions` | `string[]` | `['clipboard-sanitized-write', 'fullscreen']` | Chromium permissions granted to the app origin; everything else denied. |
| `security.externalProtocols` | `string[]` | `['https:', 'http:', 'mailto:']` | |
| `commands` | `CommandRegistry` | `{}` | §0.3. |
| `plugins` | `NextOPPlugin[]` | `[]` | §0.7. |
| `autoUpdate` | `boolean \| { checkOnStartup, autoDownload, channel }` | off | Needs `electron-updater` + a `publish` target. Packaged builds only. |
| `next` | `{ preferredPort, restartOnCrash }` | `3000`, `true` | |
| `onReady` | `(ctx) => void` | — | `ctx: { config, appOrigin, mainWindow, dev, openWindow(path, opts), extendIpc(fn) }`. |

### 0.3 Commands (`nextop-app/commands`)

```ts
defineCommand({
  input?: StandardSchema,              // zod ≥3.24, valibot, arktype, … — validated in main
  capability?: 'notes:write',          // extra capability required (in addition to 'commands')
  callers?: ['main', 'internal', 'server'],
  run: (input, ctx: CommandContext<Event>) => Result,   // ctx: { caller, window, emit(event) }
})
```

Errors: unknown command, wrong caller, missing capability and invalid input all reject with a
`CommandError` message. The client gets it as a rejected promise.

**Renderer:** `createCommandClient<typeof commands>()` from `nextop-app/commands/client`.
`api.name(input)` returns a `Promise<Result>`; `api.name.stream(input, onEvent)` also delivers every
`ctx.emit`. `hasDesktopCommands()` is false on the web.

**Server:** `createServerCommandClient<typeof commands>()` from `nextop-app/server` (caller
`'server'`, no streaming).

### 0.4 Server-side native access (`nextop-app/server`)

The Next server runs in an Electron **utility process**. Node APIs work directly. Electron APIs go
through the main process:

| API | |
|---|---|
| `isNextOPServer()` | true inside the NextOP server process (false in plain `next dev`/web). |
| `desktop.app.getVersion()`, `desktop.app.getPath(name)` | |
| `desktop.clipboard.readText()` / `.writeText(text)` | |
| `desktop.notification.show({ title, body })` | |
| `desktop.dialog.showOpenDialog / showSaveDialog / showMessageBox` | Parented to the main window. |
| `desktop.shell.openExternal(url)` | Subject to `externalProtocols`. |
| `desktop.window.focusMain()` | |
| `openDatabase(fileName = 'app.db')` | `node:sqlite` `DatabaseSync` in `userData` (no native module). Node prints an "experimental" warning once. |
| `parseInput(schema, value)` | Standard Schema validation for Server Action input. |

Server Actions are HTTP endpoints. They are protected by the per-launch token (§0.6), but they
don't know which window called them, so window capabilities don't apply to them. Put
window-sensitive logic in commands.

### 0.5 Capabilities

Every IPC channel belongs to a group: `fs`, `shell`, `clipboard`, `notification`, `dialog`,
`window`, `menu`, `tray`, `shortcut`, `store`, `secure-store`, `external`, `internal-window`,
`commands`, `updater`, `deep-link`. Window roles: `main` (the main window) and `internal` (windows
opened by `<Link target="_blank">` / `ctx.openWindow`). A message from a role without the group is
rejected in the main process. Custom capabilities (`'notes:write'`) gate commands that declare them.

### 0.6 Runtime behaviour

- **Boot:** single-instance lock → deep-link registration → splash → hidden main window (state
  restored if visible on a current display) → Next server in a utility process → `registerNextOP`
  → load → show.
- **Server process:** binds `127.0.0.1`. It requires the `x-nextop-token` header (added by the app's
  session) and a loopback `Host`, otherwise 403. WebSocket upgrades (dev HMR) get the Host check. If
  it exits, it is restarted on the same port when possible and every window reloads. After 3
  crashes in a minute the app shows an error and quits.
- **Logs:** main-process lines are prefixed `[nextop]`, server lines `[next]`.

### 0.7 Plugins

```ts
definePlugin({
  name: 'my-plugin',
  commands: { 'my-plugin:do': defineCommand({ capability: 'my-plugin:do', run: () => … }) },
  requires: { main: ['my-plugin:do'] },   // warned at startup if the app didn't grant it
  setup: async (ctx) => { … },            // after the main window loaded
})
```

Plugin command names share one namespace with the app's commands (duplicates throw at startup).
React hooks for a plugin ship in the plugin's own package (typically wrapping
`createCommandClient<typeof plugin.commands>()`).

### 0.8 New hooks & components

- `useDeepLink(cb)`: every deep-link URL once, including the launch URL.
- `useUpdater()`: `{ status, version, percent, error, check(), install() }`.
- `<TitleBar title hideControls height>` (`nextop-app/title-bar`): drag region + window buttons.

### 0.9 CLI additions

| Command | |
|---|---|
| `nextop dev [--no-watch]` | Next HMR, and Electron recompiles/restarts when `electron/` or `nextop.config.ts` change. |
| `nextop start` | `next build` + run in production mode without packaging. |
| `nextop build [args]` | Arguments go to electron-builder (`--win --mac --linux`, `--dir`, `--publish always`). Prints a size report. |
| `nextop doctor` | Node, packages, Electron binary, config, `main` entry, Windows Developer Mode. |
| `nextop add <pkg>` | Installs a plugin and prints the registration snippet. |

### 0.10 Testing (`nextop-app/testing`)

`installMockDesktop({ invoke, commands, isMaximized })` installs a fake `window.desktop` /
`window.nextop` and returns `{ calls, emit(channel, ...args), uninstall(), api }`.

### 0.11 Distribution

The template's `package.json → build` includes `electronFuses` (electron-builder ≥ 26), Win/Mac/Linux
targets, and a GitHub `publish` target. `.github/workflows/release.yml` builds all three platforms
on a `v*` tag and signs and notarizes when the `CSC_*` / `APPLE_*` secrets are set. Packaged apps are
unpacked (`asar: false`). Expect several hundred MB, because Chromium and the Next.js runtime ship
with the app.

---

## 1. What is NextOP?

**NextOP** bundles **Next.js + Electron** to build desktop applications for the React ecosystem.
The goal is to combine the Next.js developer experience (App Router, SSR, Server Components, API
routes, `next/image`) with Electron's native capabilities (filesystem, shell, notifications,
clipboard, secure storage, native menus, multi-window).

### The key idea: a live Next.js server, not a static export

NextOP does **not** statically export Next.js. Instead it runs a **live Next.js HTTP server inside
the Electron main process**:

```
Electron app.whenReady()
  → startNextServer(): next({ dir, dev }) + http.createServer → 127.0.0.1:<port>
  → BrowserWindow.loadURL("http://127.0.0.1:<port>")
```

**Consequence:** every Next.js feature works — App Router, SSR, Server Components, Route Handlers,
Server Actions, middleware, `next/image`. This is the differentiator versus static-export-based
desktop wrappers.

**Cost:** Chromium + Node + a live Next server is the heaviest runtime profile among comparable
frameworks. This weight is inherent to the design, not a bug.

### Same runtime model for dev and production

`main.ts` runs the Next server in-process for both modes:
- **dev** → `next({ dir: process.cwd(), dev: true })`
- **production** → `next({ dir: app.getAppPath(), dev: false })` against the prebuilt `.next` output.

The server binds to **`127.0.0.1` only** (never the LAN), and `loadURL` uses `127.0.0.1` to match
(avoiding IPv4/IPv6 mismatch). Port preference is `3000`, falling back to an OS-assigned free port
on `EADDRINUSE` (race-free — the server binds the port itself and reports the actual one).

---

## 2. Architecture

```
┌─────────────────────────── Electron Main Process ───────────────────────────┐
│                                                                              │
│  app.whenReady()                                                             │
│    ├─ new BrowserWindow({ contextIsolation, sandbox, nodeIntegration:false })│
│    ├─ registerNextOP(mainWindow, options)   ← from "nextop-app/main"         │
│    │     ├─ ipcMain handlers: fs, shell, clipboard, notification, menu,      │
│    │     │   window controls, secure-store, store, dialog, tray,             │
│    │     │   global-shortcut, internal windows                               │
│    │     └─ navigation guards (will-navigate / setWindowOpenHandler)         │
│    └─ startNextServer(dir, dev) → live Next.js on 127.0.0.1:<port>           │
│                                                                              │
└───────────────▲──────────────────────────────────────────────▲─────────────┘
                │ contextBridge (preload.ts)                     │ http
                │ window.desktop / window.nextop                 │
┌───────────────┴────────────────────────────────────────────────┴────────────┐
│                       Renderer (your Next.js app)                            │
│   React hooks: useFs, useWindow, useMenu, useShell, useNotification,         │
│                useClipboard, useSecureStore, useSocket, useDialog,           │
│                useTray, useGlobalShortcut, useStore                          │
│   Components:  <Link> (nextop-app/link), <VirtualList> (nextop-app/...)      │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Renderer ↔ main bridge

- `preload.ts` exposes two globals via `contextBridge`:
  - `window.desktop` — namespaced helpers (`window`, `fs`, `menu`) + a guarded generic
    `ipcRenderer` (`send` / `on` / `invoke`).
  - `window.nextop` — `{ openExternal(url) }`.
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` — the correct Electron
  security baseline.
- Hooks **degrade gracefully to `null` / no-op when `window.desktop` is absent** (e.g. rendered on
  the web / during SSR). Keep this pattern when extending.

---

## 3. Monorepo / package layout

npm workspaces monorepo. Two published packages plus a live test app.

| Path | Package | Role |
|------|---------|------|
| `packages/create-nextop-app` | `create-nextop-app` | CLI that scaffolds a project via `npx create-nextop-app` |
| `packages/nextop-app` | `nextop-app` | Runtime library (hooks + main-process IPC) and the `nextop` CLI |
| `test/` | — | Live example copy of the scaffolded template (uses a linked `nextop-app`) |

`packages/create-nextop-app/templates/default/` is the template the CLI copies. The scaffolded app
contains an `app/` (Next.js App Router), an `electron/` entry layer (`main.ts`, `preload.ts`,
`startNext.ts`, `types.d.ts`), `next.config.mjs` at the project root, Tailwind v4, and TypeScript.

**Stack of a freshly scaffolded app:** Next.js 16, React 19, Tailwind CSS v4, Electron 39,
TypeScript 5, electron-builder 25.

---

## 4. Getting started

### Scaffold a project

```bash
npx create-nextop-app my-app
# or with an explicit name prompt:
npx create-nextop-app
```

The CLI:
1. Copies the default template into `./my-app`.
2. Rewrites `package.json` `name` to the project directory name.
3. Runs `npm install`.

**Flags**

| Flag | Description |
|------|-------------|
| `[project-directory]` | Target directory (prompted if omitted). |
| `--link` | Runs `npm link nextop-app` **before** install to use a locally linked build of the library. Best-effort — silently continues with the registry version if no global link exists. Intended for NextOP development. |

### Run it

```bash
cd my-app
npm run dev      # nextop dev  → compiles Electron + launches the in-process Next dev server
npm run build    # nextop build → next build + Electron compile + electron-builder package
```

---

## 5. CLI (`nextop`)

Provided by the `nextop-app` package (`bin/cli.js`), exposed as the `nextop` binary.

### `nextop dev`
1. Stops only the Electron instance a previous `nextop dev` of **this project** left running (its PID
   is kept in `node_modules/.cache/nextop/dev.pid`). Other Electron apps are never touched.
2. Compiles the Electron layer: `tsc -p tsconfig.json`.
3. Copies `electron/assets/**` → `dist/electron/assets`.
4. Launches `electron .` with `NODE_ENV=development`, `NEXTOP_RUNTIME=true`.

The Next server runs in dev mode (`dev: true`, `dir: cwd`) — HMR and fast refresh work.

### `nextop build`
1. Compiles the Electron layer (`tsc`) + copies assets.
2. `next build` (production `.next` output).
3. `electron-builder` → distributable package in `release/`.

**Packaging notes**
- `asar: false` — Next.js cannot read its files from inside an asar archive.
- `electron` lives in `devDependencies` (electron-builder requirement); production `node_modules`
  (including `next`) ship automatically.
- `next.config.mjs` sets `images.unoptimized: true` — the read-only package can't write the image
  optimization cache.
- On Windows, electron-builder's winCodeSign extraction needs symlink privilege → enable
  **Developer Mode** or run the terminal as **Administrator**.

---

## 6. Main-process setup — `registerNextOP`

Import from the `nextop-app/main` subpath and call it inside `app.whenReady()`, **after** the
`BrowserWindow` is created and the Next server has started (so the real port is known), and
**before** `loadURL`.

```ts
// electron/main.ts
import { app, BrowserWindow } from "electron"
import path from "path"
import { randomBytes } from "crypto"
import { startNextServer } from "./startNext"
import { registerNextOP } from "nextop-app/main"

const preloadPath = path.join(__dirname, "preload.js")
const iconPath = path.join(__dirname, "assets", "favicon.ico")
const serverToken = randomBytes(32).toString("hex")

let mainWindow: BrowserWindow | null = null

app.whenReady().then(async () => {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    backgroundColor: "#0a0a0a",
    icon: iconPath,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.once("ready-to-show", () => mainWindow?.show())

  const dev = !app.isPackaged
  const nextServer = await startNextServer(dev ? process.cwd() : app.getAppPath(), dev, { token: serverToken })
  const appOrigin = `http://127.0.0.1:${nextServer.port}`

  registerNextOP(mainWindow, {
    appOrigin,
    serverToken,
    preload: preloadPath,
    icon: iconPath,
    fs:    { mode: "allowed", allowedRoots: [app.getPath("userData")] },
    shell: { mode: "none", allowedCommands: [], requireConsent: true },
  })

  await mainWindow.loadURL(appOrigin)
})
```

### Signature

```ts
function registerNextOP(mainWindow: BrowserWindow | null, options?: NextOPOptions): NextOPHandle
type NextOPHandle = { dispose(): void }
```

It registers every `ipcMain` handler the hooks rely on, and attaches navigation guards to the main
window and to every future `web-contents-created`. Calling it again (e.g. after re-creating the
main window) first disposes the previous registration, so handlers are never registered twice.

### `NextOPOptions`

```ts
type NextOPOptions = {
  appOrigin?: string            // exact origin of the Next server, e.g. "http://127.0.0.1:3000" (strongly recommended)
  serverToken?: string          // sent as `x-nextop-token` on requests to appOrigin (requires appOrigin)
  preload?: string              // preload for internal windows (without it they have no window.desktop)
  icon?: string                 // icon for internal windows + default tray icon
  externalProtocols?: string[]  // default: ['https:', 'http:', 'mailto:']
  fs?: {
    mode?: 'all' | 'allowed' | 'none'   // default: 'allowed'
    allowedRoots?: string[]             // used when mode === 'allowed'
  }
  shell?: {
    mode?: 'all' | 'allowed' | 'none'   // default: 'none'
    allowedCommands?: string[]          // used when mode === 'allowed'
    requireConsent?: boolean            // default: true
  }
}
```

See [§10 Security model](#10-security-model) for the full semantics.

---

## 7. Hooks API

All hooks are imported from the package root: `import { useFs, useWindow, ... } from 'nextop-app'`.
Every hook is safe to call during SSR / on the web — it no-ops or returns `null` when
`window.desktop` is unavailable.

### `useFs()`

Sandboxed file read/write, scoped by the `fs` config in `registerNextOP`.

```ts
const { readFile, writeFile } = useFs()
```

| Member | Type | Notes |
|--------|------|-------|
| `readFile` | `(filePath: string) => Promise<string \| null>` | UTF-8. Returns `null` if desktop API absent. |
| `writeFile` | `(filePath: string, content: string) => Promise<boolean \| null>` | UTF-8. Resolves `true` on success. |

```tsx
const { readFile, writeFile } = useFs()

await writeFile('notes.txt', 'hello from NextOP')
const contents = await readFile('notes.txt')
```

Path resolution & traversal protection are governed by `fs.mode` / `fs.allowedRoots`
(see [§10](#10-security-model)). Relative paths resolve against the first `allowedRoot`.

---

### `useWindow()`

Window controls for the BrowserWindow that hosts the current renderer.

```ts
const { minimize, maximize, close, isMaximized, isAvailable } = useWindow()
```

| Member | Type | Notes |
|--------|------|-------|
| `minimize` | `() => void` | Minimizes the window. |
| `maximize` | `() => void` | Toggles maximize/unmaximize. |
| `close` | `() => void` | Closes the window. |
| `isMaximized` | `boolean` | Current maximized state (initialized on mount). |
| `isAvailable` | `boolean` | `true` when running inside the desktop shell. Use it to hide custom title-bar controls on the web. |

```tsx
const { minimize, maximize, close, isAvailable } = useWindow()

return isAvailable && (
  <div className="titlebar-controls">
    <button onClick={minimize}>—</button>
    <button onClick={maximize}>▢</button>
    <button onClick={close}>✕</button>
  </div>
)
```

---

### `useNotification()`

Native OS notifications.

```ts
const { showNotification } = useNotification()
```

| Member | Type |
|--------|------|
| `showNotification` | `(options: { title: string; body: string }) => void` |

```tsx
const { showNotification } = useNotification()
showNotification({ title: 'Done', body: 'Your export is ready.' })
```

Clicking the notification focuses/restores the main window. No-ops with a console warning if the
desktop API is missing or the OS doesn't support notifications.

---

### `useClipboard()`

Read/write the system clipboard.

```ts
const { readText, writeText } = useClipboard()
```

| Member | Type | Notes |
|--------|------|-------|
| `readText` | `({ type? }: { type?: 'selection' \| 'clipboard' }) => Promise<string>` | `type` defaults to `'clipboard'`. Returns `''` if unavailable. |
| `writeText` | `({ text, type? }: { text: string; type?: 'selection' \| 'clipboard' }) => void` | `type` defaults to `'clipboard'`. |

```tsx
const { readText, writeText } = useClipboard()

writeText({ text: 'copied!' })
const current = await readText({})
```

> `'selection'` is an X11 (Linux) concept; on Windows/macOS use `'clipboard'`.

---

### `useShell()`

Run an OS executable with an explicit argument array. Disabled by default (`shell.mode: 'none'`).

```ts
const { execute } = useShell()
```

| Member | Type |
|--------|------|
| `execute` | `(command: string, args?: string[]) => Promise<ShellResult>` |

```ts
type ShellResult = {
  success: boolean
  stdout: string
  stderr: string
  error: string | null
}
```

```tsx
const { execute } = useShell()
const result = await execute('git', ['--version'])
if (result.success) console.log(result.stdout)
```

**Security:** uses `spawn(command, args, { shell: false })` — arguments are never interpreted by a
shell, so shell injection is impossible. Whether a command runs at all depends on `shell.mode`,
`shell.allowedCommands`, and `shell.requireConsent` (see [§10](#10-security-model)). With
`requireConsent: true` (default), each call shows a native confirmation dialog.

---

### `useSecureStore()`

Encrypted key/value storage for secrets (tokens, etc.), backed by Electron `safeStorage` (OS
keychain). Values are encrypted at rest in `userData/nextop-secure-store.json`; plaintext is never
written.

```ts
const { isAvailable, setItem, getItem, removeItem, hasItem, clear } = useSecureStore()
```

| Member | Type | Notes |
|--------|------|-------|
| `isAvailable` | `() => Promise<boolean>` | Whether OS encryption is available (e.g. false if a Linux keyring is missing). |
| `setItem` | `(key: string, value: string) => Promise<boolean>` | Rejects if encryption is unavailable (won't store plaintext). |
| `getItem` | `(key: string) => Promise<string \| null>` | `null` if the key is absent. |
| `removeItem` | `(key: string) => Promise<boolean>` | |
| `hasItem` | `(key: string) => Promise<boolean>` | |
| `clear` | `() => Promise<boolean>` | Wipes the whole store. |

```tsx
const store = useSecureStore()

if (await store.isAvailable()) {
  await store.setItem('apiToken', 'secret-value')
  const token = await store.getItem('apiToken')
}
```

> This protects per-user/local secrets at rest. It does **not** make it safe to embed shared/central
> DB master credentials in app code — see [§10](#10-security-model).

---

### `useSocket(url, options?)`

A WebSocket client hook with auto-reconnect. It wraps the browser's **native** `WebSocket` API — no
`socket.io-client`, no `ws`, no dependency at all. This works because `contextIsolation`/`sandbox`
only block Node.js APIs in the renderer, not Web APIs; `WebSocket` is available exactly like in any
browser tab. There is **no IPC channel** involved — the renderer connects directly to the target
`ws://`/`wss://` server, bypassing the main process entirely.

```ts
const { status, lastMessage, send, connect, disconnect } = useSocket(url, options)
```

| Param/Member | Type | Notes |
|--------------|------|-------|
| `url` | `string \| null` | Pass `null` to skip connecting (e.g. while an auth token loads). |
| `options.protocols` | `string \| string[]` | Forwarded to the `WebSocket` constructor. |
| `options.reconnect` | `boolean` (default `true`) | Auto-reconnect after an unexpected close. |
| `options.reconnectInterval` | `number` (default `2000`) | Delay in ms between reconnect attempts. |
| `options.maxReconnectAttempts` | `number` (default `Infinity`) | Caps reconnect attempts. |
| `options.onOpen/onClose/onError/onMessage` | callbacks | Raw DOM event/`MessageEvent` access. |
| `status` | `'idle' \| 'connecting' \| 'open' \| 'closed' \| 'error'` | Current connection state. |
| `lastMessage` | `MessageEvent \| null` | Most recent message received. |
| `send` | `(data: string \| Blob \| BufferSource) => boolean` | Sends if open; returns `false` (no-op) otherwise. |
| `connect` | `() => void` | Manually (re)connect. |
| `disconnect` | `(code?, reason?) => void` | Closes and disables auto-reconnect for this instance. |

```tsx
'use client'
import { useSocket } from 'nextop-app'

export default function LiveTicker() {
  const { status, lastMessage, send } = useSocket('wss://example.com/feed')

  return (
    <div>
      <p>Status: {status}</p>
      <button onClick={() => send(JSON.stringify({ type: 'ping' }))}>Ping</button>
      {lastMessage && <p>Last: {lastMessage.data}</p>}
    </div>
  )
}
```

> This connects to an **external** WebSocket server (your own backend, a realtime API, etc.). It is
> not a way to push events from the Electron main process to the renderer — use `ipcRenderer` (via
> the other hooks) for that; there's no socket round-trip needed for same-process communication.

---

### `useMenu()`

Set the native application menu. State-hook style (`[menu, setMenu]`).

```ts
const [menu, setMenu] = useMenu()
```

- `menu: NextopAppMenuItem[]` — current menu template.
- `setMenu: (next: NextopAppMenuItem[] | (prev => NextopAppMenuItem[])) => void` — set/update it.

```ts
type NextopAppMenuItem = {
  label?: string
  type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  click?: () => void
  role?: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'pasteandmatchstyle' | 'selectall'
       | 'delete' | 'minimize' | 'close' | 'quit' | 'reload' | 'forcereload' | 'toggledevtools'
       | 'resetzoom' | 'zoomin' | 'zoomout' | 'togglefullscreen' | 'window' | 'help' | 'about'
       | 'services' | 'hide' | 'hideothers' | 'unhide' | 'showhelp' | 'front'
  accelerator?: string
  submenu?: NextopAppMenuItem[]
  enabled?: boolean
  visible?: boolean
  checked?: boolean
  id?: string
  toolTip?: string
  registerAccelerator?: boolean
  sublabel?: string
  icon?: string
}
```

```tsx
const [, setMenu] = useMenu()

setMenu([
  {
    label: 'File',
    submenu: [
      { label: 'New',  accelerator: 'CmdOrCtrl+N', click: () => {} },
      { type: 'separator' },
      { role: 'quit' },
    ],
  },
])
```

---

### `useDialog()`

Native open/save dialogs (`dialog.showOpenDialog` / `showSaveDialog`). Picked paths are just
strings — reading/writing them still goes through `useFs`'s own security mode (`fs.mode` /
`fs.allowedRoots`), so this hook doesn't need a security mode of its own.

```ts
const { showOpenDialog, showSaveDialog } = useDialog()
```

| Member | Type | Notes |
|--------|------|-------|
| `showOpenDialog` | `(options?: NextopOpenDialogOptions) => Promise<string[] \| null>` | `null` if the user cancels. |
| `showSaveDialog` | `(options?: NextopSaveDialogOptions) => Promise<string \| null>` | `null` if the user cancels. |

```ts
type NextopDialogFilter = { name: string; extensions: string[] }

type NextopOpenDialogOptions = {
  title?: string
  defaultPath?: string
  filters?: NextopDialogFilter[]
  properties?: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles'
    | 'createDirectory' | 'promptToCreate' | 'noResolveAliases'
    | 'treatPackageAsDirectory' | 'dontAddToRecent'>
}

type NextopSaveDialogOptions = { title?: string; defaultPath?: string; filters?: NextopDialogFilter[] }
```

```tsx
const { showOpenDialog } = useDialog()
const { writeFile } = useFs()

const files = await showOpenDialog({ filters: [{ name: 'Images', extensions: ['png', 'jpg'] }] })
if (files) await writeFile(files[0], '...')
```

---

### `useTray(options?)`

A system tray icon + context menu. Electron only meaningfully supports one tray icon per app, so
the hook is a singleton — the first component that mounts it creates the tray; unmounting destroys
it.

```ts
const { setToolTip, setMenu, onClick } = useTray({ tooltip: 'My App', menu: [...] })
```

| Param/Member | Type | Notes |
|--------------|------|-------|
| `options.tooltip` | `string` | Initial tooltip. |
| `options.menu` | `NextopAppMenuItem[]` | Initial context menu (same shape as `useMenu`). |
| `options.icon` | `string` | Overrides the `icon` passed to `registerNextOP`. |
| `setToolTip` | `(tooltip: string) => void` | Update the tooltip after creation. |
| `setMenu` | `(menu: NextopAppMenuItem[]) => void` | Replace the context menu after creation. |
| `onClick` | `(callback: () => void) => () => void` | Subscribes to tray icon clicks; returns an unsubscribe function. |

```tsx
'use client'
import { useTray } from 'nextop-app'

export default function TrayIcon() {
  useTray({ tooltip: 'My App', menu: [{ role: 'quit' }] })
  return null
}
```

> Call `useTray` from exactly **one** component. The "singleton" is enforced on the main-process
> side (a second `tray:create` is a no-op), but `tray:destroy` fires unconditionally on unmount — if
> a second component also mounts/unmounts `useTray`, it will tear down the tray the first component
> is still relying on.

---

### `useGlobalShortcut(accelerator, callback)`

Registers a system-wide keyboard shortcut — fires even when the app isn't focused. Ref-counted in
the main process, so multiple components registering the same accelerator don't unregister it out
from under each other.

```ts
const { isRegistered } = useGlobalShortcut('CmdOrCtrl+Shift+K', () => { /* ... */ })
```

| Param/Member | Type | Notes |
|--------------|------|-------|
| `accelerator` | `string \| null` | Electron accelerator string. Pass `null` to skip registering. |
| `callback` | `() => void` | Called when the shortcut fires. |
| `isRegistered` | `boolean` | `false` if the OS/another app already reserved the accelerator. |

```tsx
useGlobalShortcut('CmdOrCtrl+Shift+K', () => setPaletteOpen(true))
```

---

### `useStore()`

Unencrypted, JSON-persisted key/value storage (electron-store-like) for settings/preferences —
same shape as `useSecureStore`, but never encrypts. Backed by `userData/nextop-store.json`.

```ts
const { getItem, setItem, removeItem, hasItem, clear } = useStore<{ theme: string }>()
```

| Member | Type | Notes |
|--------|------|-------|
| `getItem` | `(key: string) => Promise<T \| null>` | `null` if the key is absent. |
| `setItem` | `(key: string, value: T) => Promise<boolean>` | `T` must be JSON-serializable. |
| `removeItem` | `(key: string) => Promise<boolean>` | |
| `hasItem` | `(key: string) => Promise<boolean>` | |
| `clear` | `() => Promise<boolean>` | Wipes the whole store. |

```tsx
const store = useStore<string>()
await store.setItem('theme', 'dark')
const theme = await store.getItem('theme')
```

> For tokens/secrets, use [`useSecureStore`](#usesecurestore) instead — this hook writes plaintext.

---

## 8. Components

### `<Link>` — `nextop-app/link`

A drop-in wrapper around `next/link` that adds desktop-aware navigation.

```tsx
import Link from 'nextop-app/link'
```

**Props** = all `next/link` props **plus**:

| Prop | Type | Behavior |
|------|------|----------|
| `isExternal` | `boolean` (default `false`) | Opens `href` in the system browser via `window.nextop.openExternal`. |
| `target` | `string` | When `"_blank"`, opens `href` in a new **internal** Electron window via the `open-internal-window` IPC channel. |
| `internalOptions` | `InternalWindowOptions` | Cosmetic options for the internal window (size, position, frame, title, …). |
| `children`, `className`, … | — | Forwarded to `next/link`. |

```tsx
// External — opens in the user's default browser
<Link isExternal href="https://github.com/FlyingTurkman/nextop-app">GitHub</Link>

// Internal new window, sized
<Link href="/settings" target="_blank" internalOptions={{ width: 480, height: 640 }}>
  Settings
</Link>

// Normal in-app navigation (plain next/link behavior)
<Link href="/dashboard">Dashboard</Link>
```

`InternalWindowOptions` is a cosmetic subset of Electron's `BrowserWindowConstructorOptions` (width,
height, x, y, resizable, frame, transparent, backgroundColor, alwaysOnTop, title, …). The main process
re-validates it against an allowlist. **`webPreferences` and `icon` are not accepted from the
renderer**: internal windows always get the secure baseline (`contextIsolation: true`,
`nodeIntegration: false`, `sandbox: true`), the `preload` and `icon` passed to `registerNextOP`, and
may only load URLs on the app's own origin. Relative hrefs (`/settings`) are resolved against the
current page.

---

### `<VirtualList>` — `nextop-app/virtual-list`

Renders long lists without mounting every row. Two modes:

- **Fixed row height (`itemHeight`)** — real windowing: only the visible rows (plus `overscan`) are
  in the DOM. The component itself scrolls, so give it a height.
- **Variable height (no `itemHeight`)** — off-screen rows are swapped for placeholders sized to their
  last measured height (`estimatedItemHeight` before first measurement), so scrolling doesn't jump.

```tsx
import VirtualList from 'nextop-app/virtual-list'
```

| Prop | Type | Default | |
|------|------|---------|-|
| `itemHeight` | `number` | — | Enables fixed-height windowing. |
| `overscan` | `number` | `5` | Extra rows above/below the viewport (fixed mode). |
| `estimatedItemHeight` | `number` | `40` | Placeholder height for unmeasured rows (variable mode). |

Plus all `HTMLDivElement` attributes.

```tsx
// 10,000 rows, ~20 in the DOM
<VirtualList itemHeight={32} style={{ height: 480 }}>
  {items.map((item) => <Row key={item.id} {...item} />)}
</VirtualList>
```

---

## 9. Package subpath exports

| Import | Provides |
|--------|----------|
| `nextop-app` | All renderer hooks (`useFs`, `useWindow`, `useMenu`, `useNotification`, `useShell`, `useClipboard`, `useSecureStore`, `useSocket`, `useDialog`, `useTray`, `useGlobalShortcut`, `useStore`) and their types. |
| `nextop-app/main` | `registerNextOP`, `NextOPOptions`, `FsOptions`, `ShellOptions`, `FsAccessMode`, `ShellAccessMode`. Main-process only. |
| `nextop-app/link` | `<Link>` component + `LinkProps`, `InternalWindowOptions`. |
| `nextop-app/virtual-list` | `<VirtualList>` component. |

`peerDependencies`: `next ^16.1.0`, `react >=18`, `react-dom >=18`.

---

## 10. Security model

Both the filesystem and shell layers are **mode-based** with **security-first defaults**.

### Filesystem — `useFs` (`fs:readFile` / `fs:writeFile`)

| `fs.mode` | Behavior |
|-----------|----------|
| `'all'` | Unrestricted — any path (`path.resolve(filePath)`). Use only in trusted apps. |
| `'allowed'` **(default)** | Every path is confined to `allowedRoots`. `isInsideRoot()` + `path.relative` block traversal (`..`). Relative paths resolve against the first root. Throws if outside all roots. |
| `'none'` | All filesystem access rejected. |

### Shell — `useShell` (`shell-execute`)

| `shell.mode` | Behavior |
|--------------|----------|
| `'all'` | Any executable. Still `spawn(cmd, args, { shell:false })` → no shell injection. |
| `'allowed'` | Only executables listed in `allowedCommands`. |
| `'none'` **(default)** | Shell fully disabled. |

- `requireConsent` (default **true**): every command shows a native Electron confirmation dialog
  before running. Payload is `{ command, args }`.

### Template defaults (secure out of the box)

```ts
registerNextOP(mainWindow, {
  appOrigin,                 // `http://127.0.0.1:${nextServer.port}`
  serverToken,               // random per launch, also passed to startNextServer
  preload: preloadPath,
  icon: iconPath,
  fs:    { mode: 'allowed', allowedRoots: [app.getPath('userData')] },
  shell: { mode: 'none', allowedCommands: [], requireConsent: true },
})
```

### App origin (exact, port included)

`appOrigin` is the single source of trust. A URL is "the app" only if its scheme, host **and port**
equal `appOrigin` — another service on `localhost:<other port>` is not trusted. It is used for:

- **IPC sender validation** — every NextOP channel rejects messages whose `senderFrame` is not on
  `appOrigin` (an iframe or a foreign page can't drive native APIs).
- **Navigation guards** — `will-navigate` / `will-redirect` off the origin are blocked.
- **Internal windows** — `open-internal-window` only opens URLs on the origin.

Without `appOrigin`, NextOP falls back to the old behaviour (any `http://localhost` /
`http://127.0.0.1` port) and logs a warning.

### Internal windows

The renderer can choose only cosmetic options (size, position, frame, title, …). `webPreferences`
coming from the renderer are ignored, so a page can never open a window with `nodeIntegration`,
without `contextIsolation`, or without `sandbox`.

### External URLs

`openExternal`, `<Link isExternal>` and external links caught by the navigation guard only open
schemes in `externalProtocols` (default `https:`, `http:`, `mailto:`). `file:`, `smb:`, `ms-msdt:`
and other OS protocol handlers are refused.

### Navigation guards & sandbox

- `sandbox: true` on the main window (template) and on internally opened windows (library).
- `attachNavigationGuards`: navigation off `appOrigin` is blocked (external http(s) opened in the
  system browser, subject to `externalProtocols`); `setWindowOpenHandler` denies all popups
  (intentional internal windows go through the `open-internal-window` IPC channel). Guards attach to
  the existing `mainWindow.webContents` and to every future `web-contents-created`.
- **CSP is intentionally not auto-applied** — a strict CSP breaks Next.js (HMR `eval`, inline
  styles). Treat it as per-app, opt-in.

### Because the Next.js backend runs on the user's machine

A built NextOP app runs a **live Next.js server** — API routes, Route Handlers, Server Components,
Server Actions, and middleware all execute server-side, in the Electron main process, on the end
user's machine. Therefore:

- The server binds to **`127.0.0.1` only** (not the LAN). Do not change this.
- **Never embed central/shared DB credentials** in app code or `.env` — the package ships readable
  (`asar: false`), so every client would hold the key. Use a remote API with per-user tokens; an
  embedded local DB (SQLite) for local data is fine.
- **Local server protection (template).** `startNextServer(dir, dev, { token })` rejects (403) any
  request without the per-launch `x-nextop-token` header, and any request whose `Host` header isn't
  `127.0.0.1:<port>` / `localhost:<port>`. `registerNextOP({ serverToken })` makes the app's windows
  add the header automatically. This blocks other local processes, CSRF from websites in the user's
  browser, and DNS rebinding. Notes:
  - Server-side code that `fetch`es its own API over HTTP must send the header too (prefer calling
    the function directly).
  - WebSocket upgrades (Next dev HMR) get the Host check, not the token check.
  - The token header uses `session.webRequest.onBeforeSendHeaders` on the main window's session;
    Electron allows one such listener per session, so don't register another one.
  - Still add your own auth to Route Handlers that act on behalf of a user.

### IPC channel allowlist (preload)

`preload.ts` does not forward arbitrary channels. The generic `desktop.ipcRenderer` bridge validates
every `invoke`/`send`/`on` against an allowlist. User-defined channels are allowed under the
**`app:`** prefix convention. `on` returns an unsubscribe function (prevents listener leaks).

---

## 11. IPC channel reference

Framework channels handled by `registerNextOP`. (You normally use the hooks, not these directly.)
User channels should use the `app:` prefix.

| Channel | Kind | Used by | Payload → Result |
|---------|------|---------|------------------|
| `fs:readFile` | invoke | `useFs.readFile` | `(filePath)` → `string` |
| `fs:writeFile` | invoke | `useFs.writeFile` | `(filePath, content)` → `true` |
| `window:minimize` | invoke | `useWindow.minimize` | — |
| `window:maximize` | invoke | `useWindow.maximize` | toggles maximize |
| `window:close` | invoke | `useWindow.close` | — |
| `window:isMaximized` | invoke | `useWindow.isMaximized` | → `boolean` |
| `set-menu` | send | `useMenu.setMenu` | `(template)` |
| `open-external` | send | `Link` / `window.nextop.openExternal` | `(url)` |
| `show-notification` | send | `useNotification` | `({ title, body })` |
| `shell-execute` | invoke | `useShell.execute` | `({ command, args })` → `ShellResult` |
| `read-clipboard` | invoke | `useClipboard.readText` | `(type?)` → `string` |
| `write-clipboard` | send | `useClipboard.writeText` | `({ text, type })` |
| `secure-store:isAvailable` | invoke | `useSecureStore.isAvailable` | → `boolean` |
| `secure-store:set` | invoke | `useSecureStore.setItem` | `(key, value)` → `true` |
| `secure-store:get` | invoke | `useSecureStore.getItem` | `(key)` → `string \| null` |
| `secure-store:remove` | invoke | `useSecureStore.removeItem` | `(key)` → `true` |
| `secure-store:has` | invoke | `useSecureStore.hasItem` | `(key)` → `boolean` |
| `secure-store:clear` | invoke | `useSecureStore.clear` | → `true` |
| `open-internal-window` | send | `Link target="_blank"` | `(url, options?)` |
| `dialog:showOpenDialog` | invoke | `useDialog.showOpenDialog` | `(options?)` → `string[] \| null` |
| `dialog:showSaveDialog` | invoke | `useDialog.showSaveDialog` | `(options?)` → `string \| null` |
| `tray:create` | invoke | `useTray` | `({ tooltip?, menuTemplate?, icon? })` → `true` |
| `tray:destroy` | send | `useTray` (unmount) | — |
| `tray:setToolTip` | send | `useTray.setToolTip` | `(tooltip)` |
| `tray:setMenu` | send | `useTray.setMenu` | `(menuTemplate)` |
| `tray:click` | on (main → renderer) | `useTray.onClick` | — |
| `menu:click` | on (main → renderer) | `useMenu` / `useTray` menu `click` handlers | `(scope: 'app' \| 'tray', clickId)` |
| `global-shortcut:register` | invoke | `useGlobalShortcut` | `(accelerator)` → `boolean` |
| `global-shortcut:unregister` | send | `useGlobalShortcut` (unmount) | `(accelerator)` |
| `global-shortcut:triggered` | on (main → renderer) | `useGlobalShortcut` | `(accelerator)` |
| `store:get` | invoke | `useStore.getItem` | `(key)` → `T \| null` |
| `store:set` | invoke | `useStore.setItem` | `(key, value)` → `true` |
| `store:remove` | invoke | `useStore.removeItem` | `(key)` → `true` |
| `store:has` | invoke | `useStore.hasItem` | `(key)` → `boolean` |
| `store:clear` | invoke | `useStore.clear` | → `true` |

---

## 12. `window.desktop` typing

Importing anything from `nextop-app` (or `nextop-app/link`) brings these global typings into scope
(source: `src/types.ts`, exported as `NextopDesktopApi`, `NextopIpcRenderer`, `NextopBridge`):

```ts
interface Window {
  /** Present only inside a NextOP (Electron) window; undefined on the web. */
  desktop?: {
    fs?: {
      readFile: (filePath: string) => Promise<string>
      writeFile: (filePath: string, content: string) => Promise<boolean>
    }
    window?: {
      minimize(): Promise<void>
      maximize(): Promise<void>
      close(): Promise<void>
      isMaximized(): Promise<boolean>
    }
    menu?: { setMenu: (template: unknown[]) => void }
    ipcRenderer?: {
      send(channel: string, ...args: unknown[]): void
      invoke<T = any>(channel: string, ...args: unknown[]): Promise<T>
      on(channel: string, listener: (...args: any[]) => void): () => void
    }
  }
  nextop?: { openExternal: (url: string) => void }
}
```

`desktop` is optional: always use `window.desktop?.…`. If you add a hook that needs a new channel,
extend the allowlist in `preload.ts` (§10).

---

## 13. FAQ / gotchas

- **Why is the bundle/runtime heavy?** Because a real Next.js server runs in-process — that's the
  feature, not a leak. You trade size for full Next.js fidelity.
- **Can I use API routes / Server Actions?** Yes — they run on the in-process server bound to
  `127.0.0.1`. Add your own auth to anything sensitive.
- **Does `next/image` work?** Yes, with `images.unoptimized: true` (set in the template) because the
  packaged app is read-only.
- **My custom title-bar buttons show on the web build.** Gate them behind `useWindow().isAvailable`.
- **`useShell` does nothing.** It's `mode: 'none'` by default. Set `shell.mode` to `'allowed'` (+
  `allowedCommands`) or `'all'` in `registerNextOP`.
- **`useSecureStore.setItem` throws.** OS encryption isn't available (e.g. no Linux keyring). Check
  `isAvailable()` first.
- **Windows packaging fails on symlink/winCodeSign.** Enable Developer Mode or run the terminal as
  Administrator.
- **`useDialog`'s `showOpenDialog`/`showSaveDialog` resolve `null`.** The user cancelled — this is
  not an error, just check for `null` before using the result.
- **`useGlobalShortcut`'s `isRegistered` stays `false`.** The accelerator is already reserved by the
  OS or another app; `globalShortcut.register` returned `false`. Pick a different accelerator.
- **`useTray` throws "No tray icon".** It uses the `icon` passed to `registerNextOP` (the template
  passes `electron/assets/favicon.ico`); pass `options.icon` with an absolute path to override.
- **`useStore` vs `useSecureStore`.** `useStore` never encrypts (plaintext JSON on disk) — use it for
  settings/preferences, not tokens or secrets.
```
