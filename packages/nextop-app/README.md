<div align="center">

# NextOP

**The fullstack React framework for the desktop.**
Real Next.js on the inside, a native Electron shell on the outside.

### 🌐 [nextopapp.vercel.app](https://nextopapp.vercel.app)

[![npm](https://img.shields.io/npm/v/nextop-app?label=nextop-app)](https://www.npmjs.com/package/nextop-app)
[![npm](https://img.shields.io/npm/v/create-nextop-app?label=create-nextop-app)](https://www.npmjs.com/package/create-nextop-app)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

**NextOP** builds desktop apps with **Next.js + Electron**. Every Next.js feature works (App Router,
SSR, Server Components, Server Actions, Route Handlers, middleware, `next/image`) because NextOP runs
a real Next server, not a static export. On top of it you get typed, validated native commands, a
capability-based security model, and the desktop essentials (auto-update, deep links, single
instance, window state, splash screen, tray, shortcuts, SQLite).

> **Upgrading from 1.x?** 1.x apps keep working on 2.0, see
> [MIGRATION.md](https://github.com/FlyingTurkman/nextop-app/blob/main/MIGRATION.md).

## Quick start

```bash
npx create-nextop-app@latest my-app
cd my-app
npm run dev      # Next HMR + Electron restarts when electron/ or nextop.config.ts change
npm run start    # production mode locally, without packaging
npm run build    # installers in release/ (pass --win / --mac / --linux)
npx nextop doctor
```

## One config file

The Electron layer (window, preload, Next server process, security) lives inside the framework.
Your project describes the app in `nextop.config.ts`:

```ts
import { defineConfig } from 'nextop-app/config'
import { commands } from './electron/commands'

export default defineConfig({
  appName: 'Notes',
  icon: 'electron/assets/icon.ico',
  window: { width: 1200, height: 800, rememberState: true },
  protocols: ['notes'],                       // notes://… deep links
  security: {
    fs: { mode: 'allowed', allowedRoots: ['userData', 'documents'] },
    shell: { mode: 'none' },
    capabilities: { main: '*', internal: ['window', 'clipboard'] },
    permissions: ['clipboard-sanitized-write'],
  },
  commands,
  autoUpdate: { checkOnStartup: true },
})
```

`electron/main.ts` is just `createApp(config)`. Custom main-process logic goes in `onReady` or a
plugin.

## Typed native commands

Define a command once. It runs in the Electron main process with validated input (zod, valibot,
arktype or any [Standard Schema](https://standardschema.dev) library) and is typed end to end.
No code generation.

```ts
// electron/commands.ts
import { z } from 'zod'
import { defineCommand, type CommandContext } from 'nextop-app/commands'

export const commands = {
  saveNote: defineCommand({
    input: z.object({ title: z.string().min(1), body: z.string() }),
    capability: 'notes:write',                       // optional extra gate
    run: async ({ title, body }) => ({ id: await db.insert(title, body) }),
  }),
  exportAll: defineCommand({
    run: async (_input, ctx: CommandContext<number>) => {
      for (let p = 0; p <= 100; p += 10) ctx.emit(p)   // progress events
      return 'done'
    },
  }),
}
```

```tsx
// In a client component:
import { createCommandClient } from 'nextop-app/commands/client'
import type { commands } from '@/electron/commands'

const api = createCommandClient<typeof commands>()
const { id } = await api.saveNote({ title: 'Hi', body: '…' })   // typed, validated
await api.exportAll.stream(undefined, (percent) => setProgress(percent))
```

```ts
// In a Server Action or Route Handler:
'use server'
import { createServerCommandClient, desktop, openDatabase } from 'nextop-app/server'
import type { commands } from '@/electron/commands'

const api = createServerCommandClient<typeof commands>()
export async function save(form: FormData) {
  const db = openDatabase('notes.db')                 // node:sqlite, no native rebuild
  await desktop.notification.show({ title: 'Saved', body: String(form.get('title')) })
  return api.saveNote({ title: String(form.get('title')), body: '' })
}
```

Server Actions act with the capabilities of the window that called them: an internal window that
can't call `saveNote` directly can't reach it through a Server Action either.

**Where does code run?**

| Work | Where | How |
|---|---|---|
| Data, files, SQLite, HTTP to your backend | Next server (utility process) | Server Actions / Route Handlers, plain Node APIs, `openDatabase()` |
| Dialogs, clipboard, notifications from server code | Main process | `desktop.*` from `nextop-app/server` |
| Your own native logic (OS APIs, windows, native modules) | Main process | `defineCommand` → `createCommandClient` / `createServerCommandClient` |
| Window controls, menus, tray, shortcuts | Renderer → main | Hooks (`useWindow`, `useMenu`, `useTray`, …) |

## Architecture

```
Electron main process (nextop-app/runtime)
 ├─ single-instance lock · deep links · splash · window state · auto-update · plugins
 ├─ registerNextOP: IPC handlers, exact-origin + capability checks, commands, web permissions
 ├─ BrowserWindow(s) ── preload (nextop-app/preload, sandboxed) ── window.desktop
 └─ utilityProcess ── Next.js server on 127.0.0.1:<port>
       · per-launch token + HMAC-signed window role on every request, Host check
       · Content Security Policy with a per-request nonce (proxy.ts)
       · restarted automatically if it crashes
       · RPC back to main: desktop.* and commands, checked against the calling window's role
```

Packaged apps ship Next's standalone server inside `app.asar`, with the asar integrity fuses on.

A slow render or Server Action can't freeze menus or window management, because the server runs in
its own process.

## Hooks

`import { … } from 'nextop-app'`. Every hook is safe during SSR and on the web (it no-ops).

| Hook | Purpose |
|------|---------|
| `useFs()` | `readFile` / `writeFile`, scoped by `security.fs`. |
| `useWindow()` | `minimize` / `maximize` / `close` / `isMaximized` / `isAvailable`. |
| `useMenu()` | Native app menu. `click` handlers work. |
| `useTray(options?)` | Tray icon + context menu. |
| `useGlobalShortcut(accelerator, cb)` | System-wide shortcuts. |
| `useNotification()` / `useClipboard()` / `useDialog()` | Notifications, clipboard, open/save dialogs. |
| `useStore()` / `useSecureStore()` | JSON settings / `safeStorage`-encrypted secrets (atomic writes). |
| `useShell()` | Run an allowlisted executable (disabled by default). |
| `useDeepLink(cb)` | `myapp://…` links, including the launch URL. |
| `useUpdater()` | Auto-update status, `check()`, `install()`. |
| `useSocket(url)` | WebSocket client with reconnect. |

## Components

- **`<TitleBar>`** (`nextop-app/title-bar`): draggable title bar with window buttons for
  `window: { frame: false }`.
- **`<Link>`** (`nextop-app/link`): `isExternal` opens the system browser. `target="_blank"` opens a
  secure internal window on the app origin.
- **`<VirtualList>`** (`nextop-app/virtual-list`): real windowing with `itemHeight`.

## Security model

- **Exact app origin.** Only pages on `http://127.0.0.1:<port>` (port included) can call native APIs
  or be navigated to. Every IPC message's sender frame is checked.
- **Capabilities.** API groups per window role (`main`, `internal`), plus custom capabilities for
  commands. Internal windows get UI-level APIs only by default.
- **Hardened windows.** `sandbox`, `contextIsolation`, no `nodeIntegration`. The renderer can never
  set `webPreferences`. Popups are denied, and foreign navigation opens in the system browser
  (`https:`, `http:` and `mailto:` only).
- **Web permissions** (camera, microphone, geolocation…) are denied unless listed.
- **Content Security Policy.** `proxy.ts` (`nextop-app/proxy`) sends a nonce-based CSP with
  `'strict-dynamic'` on every page; injected markup can't run script. Extend it with `security.csp`.
- **Local server.** Bound to `127.0.0.1`. Every request needs the per-launch token and a valid
  `Host` header, which blocks other local processes, CSRF and DNS rebinding.
- **Server Actions and window roles.** Each request carries the sending window's role, signed by
  the main process. Desktop calls from Server Actions use that window's capabilities.
- **fs / shell.** `fs` is confined to `allowedRoots` with traversal protection. `shell` is off by
  default and runs `spawn` without a shell, with a consent dialog.
- **Packaging.** Standalone Next server inside `app.asar` (about half the size of shipping
  `node_modules`). Electron Fuses: no `RunAsNode`, no `NODE_OPTIONS`, no inspector arguments,
  encrypted cookies, app loaded only from `app.asar`, asar integrity validated at startup.

Report vulnerabilities privately, see
[SECURITY.md](https://github.com/FlyingTurkman/nextop-app/blob/main/SECURITY.md).

## Testing your app

```ts
import { installMockDesktop } from 'nextop-app/testing'

const desktop = installMockDesktop({ commands: { saveNote: () => ({ id: 1 }) } })
// render components that use hooks / createCommandClient, then:
expect(desktop.calls).toContainEqual(expect.objectContaining({ channel: 'nextop:command' }))
desktop.emit('deep-link:open', 'notes://open/1')
desktop.uninstall()
```

## Plugins

```ts
import { definePlugin } from 'nextop-app/config'
import { defineCommand } from 'nextop-app/commands'

export default function sqlitePlugin() {
  return definePlugin({
    name: 'sqlite',
    commands: { 'sqlite:query': defineCommand({ capability: 'sqlite:read', run: () => [] }) },
    requires: { main: ['sqlite:read'] },     // the app must grant it; NextOP warns if not
    setup: (ctx) => { /* main-process init */ },
  })
}
```

`nextop add <package>` installs a plugin and prints how to register it.

## Documentation

Full docs: **[nextopapp.vercel.app](https://nextopapp.vercel.app)** · [DOCS.md](https://github.com/FlyingTurkman/nextop-app/blob/main/DOCS.md) ·
[CHANGELOG](https://github.com/FlyingTurkman/nextop-app/blob/main/CHANGELOG.md)

## License

MIT
