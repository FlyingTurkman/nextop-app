# NextOP — Documentation

> The fullstack React framework for the desktop. Real Next.js on the inside, a native Electron shell on the outside.

This document is the single source of truth for the NextOP API. It is written to be
self-contained — everything needed to build a documentation website (concepts, install flow,
CLI, configuration, commands, every hook/component, the security model, and the IPC surface)
lives here.

- **Repository:** https://github.com/FlyingTurkman/nextop-app
- **Packages:** `create-nextop-app` (scaffolder), `nextop-app` (framework runtime, React hooks, `nextop` CLI)
- **Status:** `2.1.x` current · `1.2.x` security fixes only. The 1.x setup is described in
  [§19 Legacy / 1.x](#19-legacy--1x-manual-setup-with-registernextop); upgrading: [MIGRATION.md](MIGRATION.md).
- **Platforms:** Windows, macOS, Linux. CI runs the end-to-end suite on all three, in dev mode and
  against the packaged app.
- **Code samples** marked *(docs/examples/…)* are real files that CI type-checks against the current
  library, so they can't drift from the API.

---

## 1. What is NextOP?

**NextOP** bundles **Next.js + Electron** to build desktop applications for the React ecosystem.
The goal is to combine the Next.js developer experience (App Router, SSR, Server Components, Server
Actions, Route Handlers, `next/image`) with Electron's native capabilities (filesystem, dialogs,
notifications, clipboard, secure storage, menus, tray, multi-window, auto-update).

### The key idea: a live Next.js server, not a static export

NextOP does **not** statically export Next.js. It runs a **live Next.js server** in an Electron
**utility process** next to the main process, and the app's windows load it from
`http://127.0.0.1:<port>`.

**Consequence:** every Next.js feature works — App Router, SSR, Server Components, Route Handlers,
Server Actions, proxy (middleware), `next/image`. This is the differentiator versus
static-export-based desktop wrappers.

**Cost:** Chromium + Node + a live Next server is the heaviest runtime profile among comparable
frameworks. Packaged apps ship only Next's traced server (`output: 'standalone'`) inside `app.asar`,
which keeps it to roughly half of what shipping the full `node_modules` would take.

### The app describes itself; the framework owns the Electron layer

An app has no Electron boilerplate. `electron/main.ts` is one line (`createApp(config)`), and
everything else — window, preload, server process, security, commands, plugins — is configured in
`nextop.config.ts`.

---

## 2. Architecture

```
┌──────────────────────────── Electron main process ─────────────────────────────┐
│ createApp(config)                                                               │
│  ├─ windows (main + internal), splash, single instance, deep links, updater     │
│  ├─ registerNextOP: IPC handlers, capability checks, navigation guards,         │
│  │                  web permissions, token + signed role header on requests     │
│  └─ commands (defineCommand) — run here, for the renderer and for the server    │
└──────▲──────────────────────────────▲──────────────────────────────▲───────────┘
       │ ① IPC                         │ ② HTTP                         │ ③ RPC port
       │ (preload: window.desktop)     │ x-nextop-token                 │ (parentPort messages)
       │ sender origin + capability    │ x-nextop-role (HMAC-signed)    │ carries the request's role
┌──────┴───────────────────┐     ┌────┴───────────────────────────────┴──────────────────┐
│ Renderer (your pages)     │ ──▶ │ Next.js server — Electron utility process             │
│ hooks, <Link>, commands   │     │ 127.0.0.1 only · Host + token check · CSP via proxy.ts │
│ client, sandboxed, no Node│     │ Server Actions / Route Handlers → nextop-app/server    │
└───────────────────────────┘     └───────────────────────────────────────────────────────┘
```

The three channels between the parts:

1. **IPC (renderer → main).** The built-in preload exposes `window.desktop` / `window.nextop`.
   Every message is checked in the main process: the sending frame must be on the app origin
   (scheme + host + port), and the window's role must have the channel's capability (§9).
2. **HTTP (renderer → server).** The app's session adds two headers to every request to the app
   origin: the per-launch token (`x-nextop-token`) and the sending window's role
   (`x-nextop-role`, HMAC-signed with a per-launch key). The server answers 403 without the token
   or with a foreign `Host`, and replaces the role header with the verified role.
3. **RPC (server → main).** `nextop-app/server` reaches Electron APIs and commands over the utility
   process's message port. Each call carries the role of the request it runs in, so Server Actions
   act with the capabilities of the window that called them (§8).

### Dev and production

| | Dev (`nextop dev`) | Production (packaged / `nextop start`) |
|---|---|---|
| Next server | `next({ dir: cwd, dev: true })`, HMR | `.next/standalone` (traced server + its own `node_modules`) |
| App files | project folder | `app.asar` (integrity-checked by the asar fuses) |
| CSP | nonce + `'unsafe-eval'` and HMR websockets | nonce + `'strict-dynamic'` only |

The server binds to **`127.0.0.1` only** (never the LAN). Port preference is `3000`, falling back to
an OS-assigned free port on `EADDRINUSE`. If the server process exits it is restarted on the same
port and every window reloads (at most 3 times a minute).

### Renderer baseline

`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webviewTag: false` on every
window. Hooks **degrade gracefully to `null` / no-op when `window.desktop` is absent** (rendered on
the web / during SSR). Keep this pattern when extending.

---

## 3. Project layout

```
nextop.config.ts        ← the app's description (window, security, commands, plugins, …)
proxy.ts                ← Content Security Policy (nextop-app/proxy)
next.config.mjs         ← output: 'standalone', images.unoptimized
electron/main.ts        ← createApp(config) — nothing else
electron/commands.ts    ← your typed native commands (optional)
electron/assets/        ← icons
app/                    ← Next.js App Router (the root layout renders dynamically, see §14.1)
.github/workflows/      ← release.yml: installers for Windows, macOS and Linux on a v* tag
```

```ts
// electron/main.ts
import { createApp } from 'nextop-app/runtime'
import config from '../nextop.config'

createApp(config)
```

**Stack of a freshly scaffolded app:** Next.js 16.5, React 19.3, Tailwind CSS v4, Electron 39,
TypeScript 5, electron-builder 26, zod 3.25.

### This repository

Each package has its own `package.json` / lockfile.

| Path | Package | Role |
|------|---------|------|
| `packages/create-nextop-app` | `create-nextop-app` | CLI that scaffolds a project via `npx create-nextop-app` |
| `packages/nextop-app` | `nextop-app` | Framework runtime, preload, server bridge, commands, hooks, `nextop` CLI |
| `test/` | — | Live example copy of the template (uses a linked `nextop-app`) |
| `e2e/` | — | `run.mjs` (scaffold + launch, `--packaged`) and `checks.mjs` (DevTools-protocol checks) |
| `docs/examples/` | — | The code samples of this document, type-checked in CI |

---

## 4. Getting started

### Scaffold a project

```bash
npx create-nextop-app@latest my-app
# or with a name prompt:
npx create-nextop-app@latest
```

The CLI copies the default template into `./my-app`, sets the `package.json` name, and runs
`npm install`.

| Flag | Description |
|------|-------------|
| `[project-directory]` | Target directory (prompted if omitted). |
| `--link` | Runs `npm link nextop-app` after install to use a locally linked build of the library. Best-effort — continues with the registry version if no global link exists. For NextOP development. |

### Run it

```bash
cd my-app
npm run dev      # Next HMR; Electron recompiles/restarts when electron/ or nextop.config.ts change
npm run start    # production mode locally, without packaging
npm run build    # installers in release/ (npm run build -- --win --mac --linux)
npm run doctor   # environment / project checks
```

---

## 5. CLI (`nextop`)

Provided by the `nextop-app` package (`bin/cli.js`), exposed as the `nextop` binary.

| Command | |
|---|---|
| `nextop dev [--no-watch]` | Compiles the Electron layer (`tsc -p electron/tsconfig.json`, assets copied), starts Electron. Next runs in dev mode (HMR). Changes to `electron/` or `nextop.config.*` recompile and restart Electron. Stops only the Electron instance a previous `nextop dev` of **this project** left running (PID in `node_modules/.cache/nextop/dev.pid`). |
| `nextop start` | `next build`, assembles `.next/standalone`, runs the app in production mode without packaging. |
| `nextop build [args]` | Electron compile → `next build` → assembles `.next/standalone` (adds `.next/static` and `public`) → `electron-builder` with your args (`--win --mac --linux`, `--dir`, `--publish always`). Prints the size of every artifact, the change since the last build, and the standalone server's size versus a full `node_modules`. |
| `nextop doctor` | Node, packages, Electron binary, config, `main` entry, `output: 'standalone'`, `build.asar`, `proxy.ts`, Windows Developer Mode. |
| `nextop add <pkg>` | Installs a plugin and prints the registration snippet. |

On Windows, electron-builder's code-sign tooling extraction needs symlink privilege → enable
**Developer Mode** or run the terminal as **Administrator**.

---

## 6. `nextop.config.ts` reference (`nextop-app/config`)

```ts
// docs/examples/nextop.config.ts
import { defineConfig } from 'nextop-app/config'
import { commands } from './commands.js'
import { notesPlugin } from './plugin.js'

export default defineConfig({
    appName: 'Notes',
    icon: 'electron/assets/icon.ico',
    window: { width: 1200, height: 800, rememberState: true },
    splash: true,
    protocols: ['notes'],
    security: {
        fs: { mode: 'allowed', allowedRoots: ['userData', 'documents'] },
        shell: { mode: 'none' },
        capabilities: {
            main: '*',
            internal: ['window', 'clipboard', 'notification', 'dialog', 'external'],
        },
        permissions: ['clipboard-sanitized-write', 'fullscreen'],
        serverCallerRole: 'inherit',
        csp: { connectSrc: ['https://api.example.com'] },
    },
    commands,
    plugins: [notesPlugin],
    autoUpdate: { checkOnStartup: true },
    next: { preferredPort: 3000, restartOnCrash: true },
    onReady: (ctx) => {
        if (ctx.dev) console.log('ready on', ctx.appOrigin)
    },
})
```

| Key | Type | Default | |
|---|---|---|---|
| `appName` | `string` | Electron app name | Splash text, default window title. |
| `icon` | `string` | — | Path relative to the project root. |
| `window` | `{ width, height, minWidth, minHeight, title, backgroundColor, frame, titleBarStyle, autoHideMenuBar, rememberState }` | 1200×800, `rememberState: true` | Main window. |
| `splash` | `boolean \| { html, width, height }` | on in production | Shown while the Next server starts. §6.1 |
| `devIndicator` | `boolean \| { position, build, buildTarget, devtoolsMode }` | `true` (dev only) | NextOP's badge under `nextop dev`. §6.2 |
| `menu` | `boolean \| { help, devTools }` | `true` | The application menu. §6.3 |
| `singleInstance` | `boolean` | `true` | A second launch focuses the running app (and forwards deep links). |
| `protocols` | `string[]` | `[]` | Deep-link schemes → `useDeepLink`. |
| `security.fs` | `{ mode, allowedRoots }` | `allowed`, `['userData']` | Roots: Electron path names (`userData`, `documents`, …) or paths. §14.4 |
| `security.shell` | `{ mode, allowedCommands, requireConsent }` | `none` | §14.5 |
| `security.capabilities` | `{ main?, internal? }` | `main: '*'`, `internal: [window, clipboard, notification, dialog, external]` | API groups per window role. §9 |
| `security.serverCallerRole` | `'inherit' \| 'trusted'` | `'inherit'` | Server Actions act with the calling window's capabilities. §8.2 |
| `security.csp` | `CspConfig \| false` | `{}` | Extra sources per directive (`scriptSrc`, `styleSrc`, `imgSrc`, `fontSrc`, `connectSrc`, `mediaSrc`, `frameSrc`, `workerSrc`); `false` turns the CSP off. §14.1 |
| `security.permissions` | `string[]` | `['clipboard-sanitized-write', 'fullscreen']` | Chromium permissions granted to the app origin; everything else denied. |
| `security.externalProtocols` | `string[]` | `['https:', 'http:', 'mailto:']` | Schemes `openExternal` may open. |
| `databases` | `Record<string, { migrations }>` | `{}` | SQLite databases and their migrations, opened with `openDatabase(name)`. §8.3 |
| `commands` | `CommandRegistry` | `{}` | §7 |
| `plugins` | `NextOPPlugin[]` | `[]` | §10.2 |
| `autoUpdate` | `boolean \| { checkOnStartup, autoDownload, channel }` | off | Needs `electron-updater` + a `publish` target. Packaged builds only. |
| `next` | `{ preferredPort, restartOnCrash }` | `3000`, `true` | |
| `onReady` | `(ctx) => void` | — | `ctx: { config, appOrigin, mainWindow, dev, openWindow(path, opts), extendIpc(fn) }` |

### 6.1 Splash screen

The splash is a small frameless window shown until the Next server is ready and the main window
has loaded. The default design shows `appName` and a spinner on `window.backgroundColor`. To use
your own design, pass a complete HTML document:

```ts
import { defineConfig } from "nextop-app/config"

export default defineConfig({
    appName: "My App",
    splash: {
        width: 420,
        height: 260,
        html: `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #0b1020; color: #fff;
               font-family: system-ui, sans-serif; -webkit-app-region: drag; }
  body { display: grid; place-items: center; }
  .logo { width: 64px; height: 64px; animation: pulse 1.2s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: .4 } }
</style></head>
<body>
  <svg class="logo" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2">
    <rect x="3" y="3" width="18" height="18" rx="4" />
  </svg>
</body></html>`,
    },
})
```

The splash page is loaded from a `data:` URL in a sandboxed window **with JavaScript disabled**, before
the Next server exists:

- Use CSS for animation, not scripts.
- Inline everything. Relative URLs, `/public` files and Next routes don't resolve. Embed images
  as `data:` URIs or inline SVG.
- Set `-webkit-app-region: drag` if users should be able to move the frameless window.
- For a long design, keep the markup in its own module (e.g. `electron/splash.ts` exporting a
  string) and import it into the config.

`splash: false` turns it off. Without a `splash` key it is shown in production only; the template sets
`splash: true`, so new apps also show it under `nextop dev`.

### 6.2 Dev indicator

Under `nextop dev` every window shows a small **N** badge in a corner, like Next's own dev
indicator, with the desktop side Next can't see. Click it for a panel with:

- **Routes:** every App Router route under `app/` (or `src/app/`), read from the folders each time
  the panel is open, so new pages appear right away. The current route is highlighted. Click a
  static route to open it; a dynamic one (`[id]`, `[...path]`, `[[...opt]]`) asks for its params
  first. Route groups are resolved, `api` marks route handlers. There is also a free path field and
  a Back button. Navigation is a full page load in the same window.
- **Next server:** origin, process (utility process, or Node process in dev on Windows), uptime,
  restarts.
- **This window:** its role (`main` / `internal`) and the capabilities it has.
- **Recent calls:** the window's IPC calls and the server's `desktop.*` / command calls, newest
  first, with the error for anything rejected. Rejected or failed calls show up as a red count on
  the badge. "Why doesn't this work?" is usually answered here (a missing capability, a path
  outside `allowedRoots`).
- **Versions** of NextOP, Next, React, Electron, Chromium and Node.
- **Calls** can be cleared per window (Clear).
- **Tools:** desktop-side views that Chrome DevTools doesn't have:
  - **Processes:** CPU and memory of the main process, every window, GPU, utility processes and
    the Next server (refreshed every 2 s; Turbopack's worker processes aren't counted).
  - **Windows:** every open window with its role and URL: focus, reload, DevTools, close.
  - **Store:** view, edit (as JSON), add and delete `useStore` keys; `useSecureStore` shows keys
    only (values stay encrypted) and can delete them.
  - **Console:** warnings and errors from all windows and the Next server's stderr in one list.
    New errors are counted on the badge.
  - **Deep links:** send `myapp://…` to the app as if the OS had opened it (`useDeepLink`).
  - **Permissions:** web permission requests (camera, geolocation, …), granted or denied.
- **Build:** runs `nextop build` from the panel. Pick **Folder (fast)** (`--dir`, an unpacked app
  to try out) or **Installer** (the full package). The output streams into the panel, a running
  build can be cancelled, and **Open output folder** opens `release/` (or
  `build.directories.output`). One build at a time for the whole app; the badge pulses orange
  while it runs. The dev server keeps running (Next 16 keeps dev output in `.next/dev`).
- **Settings:** badge corner, default build target, and where the DevTools button opens DevTools
  (docked bottom by default, docked right, or its own window). Saved per app in
  `<userData>/nextop-dev-indicator.json`, over the config values; **Reset to config** drops them.
- **Actions:** reload the window, open DevTools, restart the Next server.

It is turned on and off in the config only. Nothing is added to your pages or components:

```ts
export default defineConfig({
    devIndicator: true,                           // default
    // devIndicator: false,                       // hide it
    // devIndicator: {
    //     position: "bottom-right",              // or "bottom-left" (default) / "top-left" / "top-right"
    //     build: false,                          // no Build tab
    //     buildTarget: "installer",              // preselected build; default "dir"
    //     devtoolsMode: "detach",                // "bottom" (default) / "right" / "detach" (own window)
    // },
})
```

It is never shown in a production build or under `nextop start`. The built-in preload draws it in
its isolated world, inside a closed shadow root, so page scripts and styles can't see or change it,
and pages can't call its `nextop:dev:*` channels.

The template turns Next's own badge off in `next.config.mjs` (`devIndicators: false`) so the two
don't overlap in the same corner. Build and runtime errors still open Next's error overlay.

### 6.3 Application menu

NextOP sets its own application menu instead of Electron's default, whose Help menu links to
electronjs.org and whose View menu keeps Reload and DevTools in packaged apps:

| Menu | Items |
|---|---|
| *App name* (macOS) | About, Services, Hide, Hide Others, Show All, Quit |
| File | Quit (Windows/Linux) · Close Window (macOS) |
| Edit | Undo, Redo, Cut, Copy, Paste, Delete, Select All |
| View | Reload, Force Reload, Toggle DevTools (dev only) · zoom · full screen |
| Window | Minimize, Close (Windows/Linux) · Minimize, Zoom, Bring All to Front (macOS) |
| Help | Your `help` links; under `nextop dev` also NextOP Documentation / GitHub / Report an Issue (never in packaged apps) |

```ts
export default defineConfig({
    menu: {
        help: [
            { label: "Documentation", url: "https://example.com/docs" },
            { label: "Report an issue", url: "https://github.com/me/app/issues" },
        ],
        // devTools: true,     // Reload / DevTools in production too (default: dev only)
    },
    // menu: false,          // no menu bar (macOS keeps the app and Edit menus for Cmd+Q and copy/paste)
})
```

- Help links open in the system browser and must use a scheme from `security.externalProtocols`;
  others are dropped.
- With `devTools` off, the Reload / DevTools shortcuts (Ctrl+R, Ctrl+Shift+I) don't work either.
  The dev indicator's DevTools button is unaffected.
- Pages can still replace the menu at runtime with `useMenu().setMenu()` (capability `menu`).

---

## 7. Commands (`nextop-app/commands`)

Commands are the typed way to run native code: defined once in the main process, called from the
renderer and from the server, with input validated by any [Standard Schema](https://standardschema.dev)
library (zod ≥ 3.24, valibot, arktype, …). Types flow to the clients without code generation.

```ts
// docs/examples/commands.ts
import os from 'node:os'
import { z } from 'zod'
import { defineCommand, type CommandContext } from 'nextop-app/commands'

export const commands = {
    greet: defineCommand({
        input: z.object({ name: z.string().min(1) }),
        run: ({ name }) => `Hello, ${name}!`,
    }),

    systemInfo: defineCommand({
        run: () => ({ platform: process.platform, cpus: os.cpus().length }),
    }),

    // Progress events: annotate the context with the event type.
    countdown: defineCommand({
        input: z.object({ from: z.number().int().min(1).max(10) }),
        run: async ({ from }, ctx: CommandContext<number>) => {
            for (let n = from; n > 0; n--) ctx.emit(n)
            return 'liftoff'
        },
    }),

    // Gated by a custom capability, granted per window role in nextop.config.ts.
    deleteNote: defineCommand({
        input: z.object({ id: z.number() }),
        capability: 'notes:write',
        callers: ['main', 'server'],
        run: ({ id }) => ({ deleted: id }),
    }),
}
```

| Option | |
|---|---|
| `input` | Standard Schema; validated in the main process before `run`. |
| `capability` | Extra capability required (in addition to `commands`), e.g. `'notes:write'`. |
| `callers` | `('main' \| 'internal' \| 'server')[]` — default: everyone with the `commands` capability. |
| `run(input, ctx)` | `ctx: { caller, window, emit(event) }`. |

Unknown command names (including prototype names like `constructor`), a wrong caller, a missing
capability and invalid input all reject with a `CommandError` (`code: 'not-found' | 'forbidden' |
'invalid-input'`).

**Renderer** — `createCommandClient<typeof commands>()` from `nextop-app/commands/client`.
`api.name(input)` returns `Promise<Result>`; `api.name.stream(input, onEvent)` also delivers every
`ctx.emit`. `hasDesktopCommands()` is false on the web.

```tsx
// docs/examples/app/client-component.tsx
'use client'
import { useState } from 'react'
import { createCommandClient, hasDesktopCommands } from 'nextop-app/commands/client'
import type { commands } from '../commands.js'

const api = createCommandClient<typeof commands>()

export function Countdown() {
    const [log, setLog] = useState<string[]>([])
    if (!hasDesktopCommands()) return null
    const start = async () => {
        const greeting: string = await api.greet({ name: 'Ada' })
        const result = await api.countdown.stream({ from: 3 }, (n: number) => setLog((l) => [...l, String(n)]))
        setLog((l) => [...l, greeting, result])
    }
    return <button onClick={start}>{log.join(' ') || 'Start'}</button>
}
```

**Server** — `createServerCommandClient<typeof commands>()` from `nextop-app/server` (caller
`'server'`, `ctx.window` = the window that sent the request, `.stream(input, onEvent)` works the
same as in the renderer), see §8.

---

## 8. Server-side native access (`nextop-app/server`)

The Next server runs in an Electron utility process. Node APIs (`fs`, `child_process`,
`node:sqlite`, …) work there directly. Electron APIs and commands go to the main process over the
RPC port.

| API | |
|---|---|
| `isNextOPServer()` | `true` inside the NextOP server process (false in plain `next dev` / on the web). |
| `getRequestRole()` | Role of the window whose request is being handled: `'main'`, `'internal'`, `'unknown'` (not tied to a window), or `null` outside a request. |
| `getRequestWindowId()` | webContents id of that window (signed like the role, so it can't be forged), or `null`. Also in the `x-nextop-window` request header. |
| `desktop.app.getVersion()`, `desktop.app.getPath(name)` | |
| `desktop.clipboard.readText()` / `.writeText(text)` | capability `clipboard` |
| `desktop.notification.show({ title, body })` | capability `notification` |
| `desktop.dialog.showOpenDialog / showSaveDialog / showMessageBox` | capability `dialog`; attached to the window that sent the request (the main window outside one) |
| `desktop.shell.openExternal(url)` | capability `external`; subject to `externalProtocols` |
| `desktop.window.focusMain()` | capability `window` |
| `createServerCommandClient<typeof commands>()` | capability `commands` (+ the command's own); `ctx.window` is the calling window; `.stream()` receives `ctx.emit` events |
| `openDatabase(name = 'app')` | `node:sqlite` `DatabaseSync` for a database declared in `nextop.config` `databases` (§8.3), in `userData` (no native module). `node:sqlite` is still flagged experimental in Node; NextOP drops that one warning so it doesn't show up as an error in dev. |
| `parseInput(schema, value)` | Standard Schema validation for Server Action input. |

### 8.1 Example

```ts
// docs/examples/app/actions.ts
'use server'
import { z } from 'zod'
import { createServerCommandClient, desktop, getRequestRole, isNextOPServer, openDatabase, parseInput } from 'nextop-app/server'
import type { commands } from '../commands.js'

const api = createServerCommandClient<typeof commands>()

export async function saveNote(formData: FormData) {
    const { body } = await parseInput(z.object({ body: z.string().min(1) }), { body: formData.get('body') })
    if (!isNextOPServer()) return { ok: false as const, error: 'desktop only' }

    const db = openDatabase('notes.db')
    db.exec('CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT)')
    db.prepare('INSERT INTO notes (body) VALUES (?)').run(body)

    try {
        // Rejected when the calling window (getRequestRole()) lacks "commands" / "notes:write".
        const greeting = await api.greet({ name: 'notes' })
        const version = await desktop.app.getVersion()
        return { ok: true as const, greeting, version, role: getRequestRole() }
    } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
    }
}
```

Return errors as values from Server Actions: production builds of Next replace thrown error
messages with a generic one.

### 8.2 Server Actions run with the calling window's capabilities

Server Actions are HTTP endpoints, callable from any window of the app. With
`security.serverCallerRole: 'inherit'` (the default) a desktop call made during a request is
checked against the capabilities of the window that sent it:

- The main process adds `x-nextop-role: <role>.<windowId>.<hmac>` to every request to the app
  origin: the window's role and its webContents id, signed with a per-launch key. A page can't set
  or change it (the header is always replaced), so it can neither pick a role nor pose as another
  window.
- The server verifies the signature, replaces the header with the plain verified role (or
  `'unknown'`) plus `x-nextop-window: <id>`, and runs the request inside an `AsyncLocalStorage`
  context.
- `nextop-app/server` sends the role and window id with every RPC call. The main process applies
  the role's capabilities and finds the window: dialogs open on it, commands get it as
  `ctx.window`. A call whose window has since been closed runs without one; a window whose role
  no longer matches the signed one is rejected. `'unknown'` (service workers, unsigned requests)
  gets no capabilities.
- Code running outside any request (startup code, instrumentation) is trusted.

Don't call `desktop.*` or server commands inside cached code (`'use cache'`, `unstable_cache`):
a cached result is shared by every window, while the call was made for the one that filled the
cache.

So an internal window that can't call a command over IPC can't reach it through a Server Action
either. `serverCallerRole: 'trusted'` restores the 2.0 behaviour (every server call trusted).

### 8.3 SQLite databases (`databases` + `openDatabase`)

Declare each database and its tables in `nextop.config.ts`, then open it by name from server code
(Server Components, Server Actions, Route Handlers):

```ts
// nextop.config.ts
export default defineConfig({
    databases: {
        notes: {
            migrations: [
                "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
                ["ALTER TABLE notes ADD COLUMN created_at INTEGER", "CREATE INDEX notes_created ON notes(created_at)"],
            ],
        },
        cache: { migrations: ["CREATE TABLE entries (key TEXT PRIMARY KEY, value TEXT)"] },
    },
})
```
```ts
// app/notes/actions.ts
"use server"
import { openDatabase } from "nextop-app/server"

export async function addNote(body: string) {
    openDatabase("notes").prepare("INSERT INTO notes (body) VALUES (?)").run(body)
}
```

- **Files:** `"notes"` is `<userData>/notes.db`; a name with an extension (`"notes.db"`) is used as
  is, so 2.0 code keeps working. Names: letters, digits, `_`, `-`, `.`.
- **Migrations run in the main process at launch, before the Next server starts**, so no request
  sees an old schema. Each step (an SQL string, or a list of statements) runs once, in its own
  transaction; a failing step is rolled back and the app shows "could not start" with the error.
- **Only append.** Applied steps are recorded with a checksum in `_nextop_migrations`. Editing or
  removing an applied step stops the app with an error instead of running on an unknown schema.
  Under `nextop dev`, saving the config re-runs the migrations.
- **Connections:** WAL journal, `foreign_keys = ON`, 5 s `busy_timeout`; one connection per file,
  shared by all server code.
- An undeclared name still opens (no migrations); `nextop dev` warns once.
- **Rows have a null prototype** (that's how `node:sqlite` returns them). Spread them before
  passing them to a Client Component, or React refuses them ("Only plain objects … can be passed
  to Client Components"): `rows.map((row) => ({ ...row }))`.
- The data is reachable only from server code. Pages call Server Actions or commands; there is no
  renderer API for raw SQL.
- `node:sqlite` has no encryption. Keep secrets in `useSecureStore`.

---

## 9. Capabilities and window roles

Every IPC channel belongs to one capability group: `fs`, `shell`, `clipboard`, `notification`,
`dialog`, `window`, `menu`, `tray`, `shortcut`, `store`, `secure-store`, `external`,
`internal-window`, `commands`, `updater`, `deep-link`.

Window roles: **`main`** (the main window) and **`internal`** (windows opened by
`<Link target="_blank">` / `ctx.openWindow`). A message from a role without the channel's group is
rejected in the main process, and so is a server call made on that window's behalf (§8.2). Custom
capabilities (`'notes:write'`) gate commands that declare them.

| Role | Default |
|---|---|
| `main` | `'*'` (everything) |
| `internal` | `window`, `clipboard`, `notification`, `dialog`, `external` |

---

## 10. Runtime

### 10.1 Behaviour

- **Boot:** single-instance lock → deep-link registration → splash → hidden main window (state
  restored if visible on a current display) → Next server in a utility process → `registerNextOP`
  → load → show.
- **Server process:** see §2. Logs: main-process lines are prefixed `[nextop]`, server lines `[next]`.
- **Deep links:** `protocols` are registered; launch URLs and URLs from a second instance /
  `open-url` reach `useDeepLink` exactly once.
- **Window state:** size, position and maximized state are saved on close and restored when still
  visible on a connected display.
- **Auto-update:** `electron-updater` (installed in the app), packaged builds only; `useUpdater()`
  exposes the state.

### 10.2 Plugins

```ts
// docs/examples/plugin.ts
import { definePlugin } from 'nextop-app/config'
import { defineCommand } from 'nextop-app/commands'

export const notesPlugin = definePlugin({
    name: 'notes-sync',
    commands: {
        'notes-sync:run': defineCommand({ capability: 'notes-sync:run', run: () => ({ synced: 0 }) }),
    },
    // Warned at startup if the app didn't grant it in security.capabilities.
    requires: { main: ['notes-sync:run'] },
    setup: async (ctx) => {
        ctx.extendIpc((api) => {
            api.handle('app:notes-sync:status', () => 'idle')
        })
    },
})
```

Plugins can't grant themselves capabilities. Plugin command names share one namespace with the
app's commands (duplicates throw at startup). React hooks for a plugin ship in the plugin's own
package (typically wrapping `createCommandClient<typeof plugin.commands>()`).

### 10.3 Testing (`nextop-app/testing`)

`installMockDesktop({ invoke, commands, isMaximized })` installs a fake `window.desktop` /
`window.nextop` for component tests and returns `{ calls, emit(channel, ...args), uninstall(), api }`.

---

## 11. Hooks API

All hooks are imported from the package root: `import { useFs, useWindow, ... } from 'nextop-app'`.
Every hook is safe to call during SSR / on the web — it no-ops or returns `null` when
`window.desktop` is unavailable.

### `useFs()`

Sandboxed file read/write, scoped by `security.fs` in `nextop.config.ts` (§14.4).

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
(see [§14](#14-security-model)). Relative paths resolve against the first `allowedRoot`.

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
`shell.allowedCommands`, and `shell.requireConsent` (see [§14](#14-security-model)). With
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
> DB master credentials in app code — see [§14](#14-security-model).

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
| `options.icon` | `string` | Overrides the app icon (`icon` in `nextop.config.ts`). |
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

### `useDeepLink(callback)`

Calls `callback(url)` once for every deep link of the app's `protocols` — including the URL the
app was launched with and URLs forwarded from a second instance.

```tsx
useDeepLink((url) => router.push(new URL(url).pathname))
```

### `useUpdater()`

`{ status, version, percent, error, check(), install() }` for `autoUpdate` (packaged builds with
`electron-updater`). `status`: `'disabled' | 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'`.

---

## 12. Components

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
`nodeIntegration: false`, `sandbox: true`), NextOP's preload and the app icon, and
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

### `<TitleBar>` — `nextop-app/title-bar`

A drag region with minimize / maximize / close buttons for frameless windows
(`window: { frame: false }`). Props: `title`, `children` (extra content between the title and the
buttons), `hideControls`, `height` (default 36), `className`, `style`. Interactive children should
set `-webkit-app-region: no-drag`. On the web it renders the title without window buttons.

---


## 13. Package subpath exports

| Import | Provides | Where |
|--------|----------|-------|
| `nextop-app` | Renderer hooks (`useFs`, `useWindow`, `useMenu`, `useNotification`, `useShell`, `useClipboard`, `useSecureStore`, `useSocket`, `useDialog`, `useTray`, `useGlobalShortcut`, `useStore`, `useDeepLink`, `useUpdater`) and their types. | renderer |
| `nextop-app/config` | `defineConfig`, `definePlugin`, config types. | anywhere |
| `nextop-app/runtime` | `createApp(config)`. | main process |
| `nextop-app/commands` | `defineCommand`, `CommandContext`, `CommandError`, command types. | anywhere |
| `nextop-app/commands/client` | `createCommandClient`, `hasDesktopCommands`. | renderer |
| `nextop-app/server` | `desktop`, `createServerCommandClient`, `getRequestRole`, `getRequestWindowId`, `isNextOPServer`, `openDatabase`, `parseInput`, `validate`. | Next server |
| `nextop-app/proxy` | `createProxy`, `buildContentSecurityPolicy`, `CspConfig`. | `proxy.ts` |
| `nextop-app/main` | `registerNextOP` (1.x / custom main processes), option types, capability constants. | main process |
| `nextop-app/preload` | The built-in preload (CommonJS). Used by `createApp`. | — |
| `nextop-app/link` | `<Link>` + `LinkProps`, `InternalWindowOptions`. | renderer |
| `nextop-app/title-bar` | `<TitleBar>`. | renderer |
| `nextop-app/virtual-list` | `<VirtualList>`. | renderer |
| `nextop-app/testing` | `installMockDesktop`. | tests |

`peerDependencies`: `next ^16.1.0`, `react >=18`, `react-dom >=18`, `electron >=30`.

---

## 14. Security model

Inside a NextOP app, running script in a page is the way to every native API — IPC, commands,
Server Actions. The layers below make sure a page can only use what its window was granted, and
that script injection is hard in the first place.

### 14.1 Content Security Policy (`nextop-app/proxy`)

The template's `proxy.ts` (Next 16's middleware) adds a nonce-based CSP to every page:

```ts
// docs/examples/proxy.ts
import { createProxy } from 'nextop-app/proxy'

export const proxy = createProxy()

export const config = {
    matcher: [
        {
            source: '/((?!_next/static|_next/image|favicon.ico).*)',
            missing: [
                { type: 'header', key: 'next-router-prefetch' },
                { type: 'header', key: 'purpose', value: 'prefetch' },
            ],
        },
    ],
}
```

Policy (production):

```
default-src 'self'; script-src 'self' 'nonce-<per request>' 'strict-dynamic';
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;
connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

- Dev adds `'unsafe-eval'` (React's dev call stacks) and `ws://127.0.0.1:*` / `ws://localhost:*` (HMR).
- Next puts the nonce on its own scripts. Nonces only reach **dynamically rendered** pages, so the
  template's root layout calls `await connection()`. A statically prerendered page would have its
  scripts blocked. Read the nonce in your code with `(await headers()).get('x-nonce')`.
- `'strict-dynamic'` trusts scripts that already-running trusted scripts create (Next's chunk
  loading). What it stops is markup injection: inline event handlers, `<script>` in injected HTML,
  scripts from other origins.
- Extend per directive in `nextop.config.ts`: `security: { csp: { connectSrc: ['https://api.example.com'] } }`.
  `csp: false` turns it off. Sources containing `;`, `,` or line breaks are refused.

### 14.2 App origin, IPC sender validation, capabilities

`appOrigin` (`http://127.0.0.1:<port>`) is the single source of trust: a URL is "the app" only if
scheme, host **and port** match. Every IPC channel rejects messages whose sending frame isn't on the
origin (an iframe or a foreign page can't drive native APIs), and messages from a window role that
lacks the channel's capability (§9).

### 14.3 The local server

- Binds **`127.0.0.1` only** (not the LAN).
- 403 for requests without the per-launch `x-nextop-token` header (other local processes, CSRF
  from websites in the user's browser) and for a `Host` other than `127.0.0.1:<port>` /
  `localhost:<port>` (DNS rebinding). Opening the app's URL in a browser therefore gets a 403
  page saying the server belongs to a desktop app.
- WebSocket upgrades (dev HMR) carry no token; they get the Host check and must send an `Origin`
  of `http://127.0.0.1:<port>` or `http://localhost:<port>`, so a website open in the user's
  browser can't connect to the dev server's socket.
- The token and role headers are added with `session.webRequest.onBeforeSendHeaders` on the app's
  session (Electron allows one such listener per session — don't register another). Page-supplied
  copies of either header are dropped first.
- Server Actions act with the calling window's capabilities (§8.2).
- Server-side code that `fetch`es its own routes over HTTP must send the token too — prefer calling
  the function directly. Still add user-level auth to Route Handlers that act on behalf of a user.

### 14.4 Filesystem — `useFs` (`fs:readFile` / `fs:writeFile`)

| `security.fs.mode` | Behavior |
|-----------|----------|
| `'all'` | Unrestricted — any path. Use only in trusted apps. |
| `'allowed'` **(default)** | Every path is confined to `allowedRoots`; traversal (`..`) is blocked. Relative paths resolve against the first root. |
| `'none'` | All filesystem access rejected. |

### 14.5 Shell — `useShell` (`shell-execute`)

| `security.shell.mode` | Behavior |
|--------------|----------|
| `'all'` | Any executable. Still `spawn(cmd, args, { shell: false })` → no shell injection. |
| `'allowed'` | Only executables listed in `allowedCommands`. |
| `'none'` **(default)** | Shell fully disabled. |

`requireConsent` (default **true**): every command shows a native confirmation dialog first.

### 14.6 Windows, navigation, external URLs, web permissions

- **Internal windows:** the renderer can choose only cosmetic options (size, position, frame,
  title, …). `webPreferences` from the renderer are ignored, so a page can never open a window with
  `nodeIntegration`, without `contextIsolation`, or without `sandbox`. URLs must be on the app origin.
- **Navigation guards:** navigation off the app origin is blocked (external http(s) links open in
  the system browser); every popup is denied. Guards attach to every `webContents`.
- **External URLs:** `openExternal`, `<Link isExternal>` and links caught by the guard only open
  schemes in `externalProtocols` (default `https:`, `http:`, `mailto:`). `file:`, `smb:`,
  `ms-msdt:` and other OS protocol handlers are refused.
- **Web permissions:** camera, microphone, geolocation, … are denied unless listed in
  `security.permissions`, and only granted to the app origin.
- **Preload allowlist:** the bridge only forwards known NextOP channels, plus user channels under
  the **`app:`** prefix.

### 14.7 The packaged app

- `output: 'standalone'` + `asar: true`: app code and the traced Next server live in `app.asar`.
- Electron fuses (template `build.electronFuses`): `runAsNode` off, `enableNodeOptionsEnvironmentVariable`
  off, `enableNodeCliInspectArguments` off, `grantFileProtocolExtraPrivileges` off,
  `enableCookieEncryption` on, **`onlyLoadAppFromAsar` on**, **`enableEmbeddedAsarIntegrityValidation`
  on** — a modified `app.asar` refuses to start ("ASAR Integrity Violation"). Requires
  electron-builder ≥ 26.
- **Never embed central/shared credentials** (database passwords, API master keys) in app code or
  `.env`: every user has a copy of the package. Talk to a remote API with per-user tokens; an
  embedded local database (SQLite) for local data is fine.

---

## 15. IPC channel reference

Framework channels (you normally use the hooks, not these directly). User channels use the `app:`
prefix. The capability column is the group a window role needs (§9).

| Channel | Kind | Capability | Used by | Payload → Result |
|---------|------|------------|---------|------------------|
| `fs:readFile` | invoke | `fs` | `useFs.readFile` | `(filePath)` → `string` |
| `fs:writeFile` | invoke | `fs` | `useFs.writeFile` | `(filePath, content)` → `true` |
| `window:minimize` | invoke | `window` | `useWindow.minimize` | — |
| `window:maximize` | invoke | `window` | `useWindow.maximize` | toggles maximize |
| `window:close` | invoke | `window` | `useWindow.close` | — |
| `window:isMaximized` | invoke | `window` | `useWindow.isMaximized` | → `boolean` |
| `set-menu` | send | `menu` | `useMenu.setMenu` | `(template)` |
| `open-external` | send | `external` | `Link` / `window.nextop.openExternal` | `(url)` |
| `show-notification` | send | `notification` | `useNotification` | `({ title, body })` |
| `shell-execute` | invoke | `shell` | `useShell.execute` | `({ command, args })` → `ShellResult` |
| `read-clipboard` | invoke | `clipboard` | `useClipboard.readText` | `(type?)` → `string` |
| `write-clipboard` | send | `clipboard` | `useClipboard.writeText` | `({ text, type })` |
| `secure-store:*` | invoke | `secure-store` | `useSecureStore` | `isAvailable`, `set(key, value)`, `get(key)`, `remove(key)`, `has(key)`, `clear()` |
| `store:*` | invoke | `store` | `useStore` | `get(key)`, `set(key, value)`, `remove(key)`, `has(key)`, `clear()` |
| `open-internal-window` | send | `internal-window` | `Link target="_blank"` | `(url, options?)` |
| `dialog:showOpenDialog` | invoke | `dialog` | `useDialog.showOpenDialog` | `(options?)` → `string[] \| null` |
| `dialog:showSaveDialog` | invoke | `dialog` | `useDialog.showSaveDialog` | `(options?)` → `string \| null` |
| `tray:create` | invoke | `tray` | `useTray` | `({ tooltip?, menuTemplate?, icon? })` → `true` |
| `tray:destroy` / `tray:setToolTip` / `tray:setMenu` | send | `tray` | `useTray` | — / `(tooltip)` / `(menuTemplate)` |
| `global-shortcut:register` | invoke | `shortcut` | `useGlobalShortcut` | `(accelerator)` → `boolean` |
| `global-shortcut:unregister` | send | `shortcut` | `useGlobalShortcut` (unmount) | `(accelerator)` |
| `nextop:command` | invoke | `commands` | command client | `(name, input, callId \| null)` → result |
| `deep-link:getPending` | invoke | `deep-link` | `useDeepLink` | → `string[]` |
| `updater:getState` / `updater:check` / `updater:install` | invoke | `updater` | `useUpdater` | → state / — / — |

Main → renderer events: `menu:click` `(scope, clickId)`, `tray:click`, `global-shortcut:triggered`
`(accelerator)`, `nextop:command-event` `(callId, event)`, `deep-link:open` `(url)`,
`updater:event` `(state)`.

---

## 16. `window.desktop` typing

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

`desktop` is optional: always use `window.desktop?.…`. A framework feature that needs a new channel
adds it to the allowlists in `packages/nextop-app/src/preload/index.ts` and maps it in
`capabilityForChannel` (`src/main/capabilities.ts`).

---

## 17. Distribution

- **`next.config.mjs`:** `output: 'standalone'` (the packaged app ships `.next/standalone`) and
  `images.unoptimized: true` (the packaged app is read-only, no image cache).
- **`package.json → build`** (electron-builder ≥ 26): `asar: true`; `files` = `dist/**`,
  `electron/assets/**`, `.next/standalone/**`, `package.json`, and excludes Next/React from the
  top-level `node_modules` (the standalone server has its own traced copy); the fuses of §14.7;
  Windows (NSIS), macOS (dmg + zip, hardened runtime) and Linux (AppImage) targets; a GitHub
  `publish` target for auto-update.
- **Size:** the template packages to about 355 MB unpacked on Windows (Electron itself is most of
  it); `app.asar` is ~30 MB. `nextop build` prints the numbers and the change since the last build.
- **Release workflow:** `.github/workflows/release.yml` (in the template) builds all three
  platforms on a `v*` tag and signs / notarizes when the `CSC_*` / `APPLE_*` secrets are set.
- Apps that keep `asar: false` and no standalone output still work (the server falls back to
  `next({ dir })` from the app's `node_modules`), but can't use the asar fuses.

---

## 18. FAQ / gotchas

- **Why is the runtime heavy?** A real Next.js server runs next to Chromium — that's the feature,
  not a leak. You trade size for full Next.js fidelity. Standalone output keeps the package lean.
- **A page's scripts are blocked by the CSP.** The page was prerendered statically, so it has no
  nonce. Keep `await connection()` in the root layout (template default) or render that route
  dynamically.
- **A third-party script / API is blocked.** Add its origin to `security.csp` (`scriptSrc`,
  `connectSrc`, …).
- **A Server Action fails with "lacks the … capability".** It ran on behalf of a window without
  that capability (§8.2). Grant it in `security.capabilities`, call it from the main window, or set
  `serverCallerRole: 'trusted'`.
- **Does `next/image` work?** Yes, with `images.unoptimized: true` (template default).
- **My custom title-bar buttons show on the web build.** Gate them behind `useWindow().isAvailable`.
- **`useShell` does nothing.** It's `mode: 'none'` by default. Set `security.shell.mode` to
  `'allowed'` (+ `allowedCommands`) or `'all'`.
- **`useSecureStore.setItem` throws.** OS encryption isn't available (e.g. no Linux keyring). Check
  `isAvailable()` first.
- **Windows packaging fails on symlink/winCodeSign.** Enable Developer Mode or run the terminal as
  Administrator.
- **`useDialog` resolves `null`.** The user cancelled — check for `null`.
- **`useGlobalShortcut`'s `isRegistered` stays `false`.** The accelerator is reserved by the OS or
  another app. Pick a different one.
- **`useTray` throws "No tray icon".** It uses the config's `icon`; pass `options.icon` with an
  absolute path to override.
- **`useStore` vs `useSecureStore`.** `useStore` never encrypts (plaintext JSON) — settings, not secrets.

---

## 19. Legacy / 1.x: manual setup with `registerNextOP`

1.x apps own their Electron layer: `electron/main.ts` creates the window, starts the Next server
in the main process (the template's old `electron/startNext.ts`), and calls `registerNextOP` from
`nextop-app/main`. This still works in 2.x (and is the way to embed NextOP in a custom main
process), but the app then has to provide what `createApp` does: its own preload, server process,
token, roles, splash, updater. New apps should use `nextop.config.ts`; see [MIGRATION.md](MIGRATION.md).

```ts
// electron/main.ts (1.x layout)
import { app, BrowserWindow } from "electron"
import path from "path"
import { randomBytes } from "crypto"
import { startNextServer } from "./startNext"   // the 1.x template's server starter
import { registerNextOP } from "nextop-app/main"

const preloadPath = path.join(__dirname, "preload.js")
const iconPath = path.join(__dirname, "assets", "favicon.ico")
const serverToken = randomBytes(32).toString("hex")

app.whenReady().then(async () => {
  const mainWindow = new BrowserWindow({
    width: 1200, height: 800, show: false, icon: iconPath,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  mainWindow.once("ready-to-show", () => mainWindow.show())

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

```ts
function registerNextOP(mainWindow: BrowserWindow | null, options?: NextOPOptions): NextOPHandle
type NextOPHandle = { dispose(): void }

type NextOPOptions = {
  appOrigin?: string            // exact origin of the Next server (strongly recommended)
  serverToken?: string          // sent as x-nextop-token on requests to appOrigin (requires appOrigin)
  roleKey?: string              // signs x-nextop-role on requests (requires serverToken) — 2.1
  preload?: string              // preload for internal windows (without it they have no window.desktop)
  icon?: string                 // icon for internal windows + default tray icon
  externalProtocols?: string[]  // default: ['https:', 'http:', 'mailto:']
  fs?: { mode?: 'all' | 'allowed' | 'none', allowedRoots?: string[] }   // default 'allowed'
  shell?: { mode?: 'all' | 'allowed' | 'none', allowedCommands?: string[], requireConsent?: boolean }  // default 'none', consent true
  capabilities?: CapabilityConfig   // omit to allow everything (1.x behaviour)
  permissions?: string[]            // default ['clipboard-sanitized-write', 'fullscreen']
  commands?: CommandRegistry
  getWindowRole?: (contents: WebContents) => WindowRole
  extend?: (api: NextOPExtensionApi) => void
  onIpcCall?: (call: IpcCallRecord) => void         // every IPC message on a NextOP channel, allowed or rejected — 2.1
  onPermissionRequest?: (request: { permission, origin, granted, sender }) => void   // web permission decisions — 2.1
}
```

`registerNextOP` registers every `ipcMain` handler the hooks rely on and attaches navigation
guards to the main window and every future `web-contents-created`. Calling it again first disposes
the previous registration, so handlers are never registered twice. Without `appOrigin` it falls
back to trusting any `http://localhost` / `http://127.0.0.1` port and logs a warning.

In the 1.x layout the Next server runs **in the main process**: a slow render blocks window
management and IPC, and a server crash takes the app down. Server Actions there are trusted code
with no window roles.
