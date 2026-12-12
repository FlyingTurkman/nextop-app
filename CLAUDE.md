# CLAUDE.md

This file orients Claude Code (or any AI agent) working in this repository. It also serves as the
source material for the project's documentation.

## What is NextOP?

**NextOP** is a framework that bundles **Next.js + Electron** to build desktop applications for the
React ecosystem. Goal: combine the Next.js development experience with Electron's native
capabilities to make desktop app development easy.

Both packages are at `2.1.0` (see `CHANGELOG.md`; upgrading: `MIGRATION.md`). The 1.x API
(`registerNextOP` + app-owned preload/server) still works; 1.2.x gets security fixes only.

## 2.0 Architecture

- **Config-driven:** the app's `electron/main.ts` is just `createApp(config)` (`nextop-app/runtime`);
  everything lives in `nextop.config.ts` (`defineConfig` from `nextop-app/config`).
- **Next server in a `utilityProcess`** (`src/runtime/serverProcess.ts`), not the main process. It binds
  `127.0.0.1`, guards Host + `x-nextop-token` (`src/runtime/requestGuard.ts`, pure) and is restarted
  on crash (max 3 per 60s, same port, windows reloaded). Exception: `nextop dev` on Windows forks it
  as a plain Node child (`NEXTOP_NODE`, `windowsHide`) so Turbopack's `node` workers inherit a hidden
  console instead of each opening a terminal window; `serverProcess` exposes its port on
  `Symbol.for('nextop.server.parentPort')` for `nextop-app/server`. Production serves `.next/standalone`
  (`output: 'standalone'`, from inside `app.asar`); falls back to `next({ dir })` without it.
- **Window roles on server requests (2.1):** main signs `x-nextop-role: <role>.<windowId>.<hmac>` (per-launch
  `roleKey`) in `onBeforeSendHeaders`; the server verifies it (`resolveRequestRole`), runs the request
  in an `AsyncLocalStorage` (`Symbol.for('nextop.server.requestContext')`), and `nextop-app/server`
  sends role + windowId with every RPC (`getRequestWindowId()`; dialogs parent to that window,
  server commands get `ctx.window`; `.stream()` events come back as `rpc-event`). `serverRpcMethods` checks `SERVER_METHOD_CAPABILITIES` for that role
  (`security.serverCallerRole`, default `'inherit'`; `null` role = outside a request = trusted).
- **CSP (2.1):** `nextop-app/proxy` (`createProxy`, Next 16 proxy) + pure `src/proxy/csp.ts`. Nonce +
  `'strict-dynamic'`; config reaches the server as env `NEXTOP_CSP`. Needs dynamic rendering (template
  root layout calls `await connection()`).
- **Dev indicator (2.1):** `devIndicator` config; the preload draws the badge (closed shadow root,
  after `load`) and talks to `nextop:dev:*` channels registered by `src/runtime/devIndicator.ts`
  only in dev. Its call log comes from `registerNextOP`'s `onIpcCall` and server RPCs. Template has
  `devIndicators: false` in next.config, so e2e reads hydration errors from the console instead.
- **Built-in preload** (`src/preload/index.ts`, compiled to CommonJS by `tsconfig.preload.json`,
  because sandboxed preloads can't be ESM). New framework channels go into its allowlists.
- **Capabilities** (`src/main/capabilities.ts`, pure): each IPC channel maps to a capability
  (`capabilityForChannel`); windows have roles `main` / `internal`; custom `ns:action` capabilities.
- **Typed commands** (`src/commands`): `defineCommand` + Standard Schema validation, `runCommand`
  (own-property lookup, caller/capability checks), client proxy (`commands/client`), streaming via
  `ctx.emit` → `nextop:command-event`.
- **Server bridge** (`src/server`): Server Actions / route handlers call main over
  `process.parentPort` RPC (`desktop.*`, `createServerCommandClient`, `openDatabase` → `node:sqlite`).
- **Runtime extras** (`src/runtime`): single instance, deep links, window state, splash,
  electron-updater (optional dep), plugins (`definePlugin`), web permissions denied by default.
- **Tooling:** `nextop dev` (watch + restart), `start`, `build` (electron-builder ^26 with
  `electronFuses`, size report), `doctor`, `add`. `scripts/build.mjs` builds lib + preload.
- **E2E:** `e2e/run.mjs` packs the lib, scaffolds the template into a temp dir and runs
  `e2e/checks.mjs` (28 CDP checks, Node built-ins only); `--packaged` runs them against
  `nextop build --dir`. CI: dev e2e on Windows/macOS/Linux, packaged e2e on pushes/weekly.
- **Docs samples:** `docs/examples/*` are the code blocks of DOCS.md, type-checked in CI (`docs-examples` job).
- **App menu (2.1):** `menu` config → `src/runtime/appMenu.ts` (pure) replaces Electron's default
  menu (no electronjs.org Help links; Reload/DevTools only in dev unless `menu.devTools`).
- **SQLite (2.1):** `databases` config → `src/db/migrate.ts` (pure: names, pragmas, checksummed
  migrations in `_nextop_migrations`). Migrations run in main before the server forks
  (`migrateDatabases` in `runtime/index.ts`); the server gets the declared files as `NEXTOP_DATABASES`.
- Planned for 2.2: named windows, logging/crash reports.

## Monorepo Layout

Monorepo; each package has its own `package.json` / lockfile (no root `workspaces` field). Two
published packages plus a test/example app:

| Path | Package | Role |
|------|---------|------|
| `packages/create-nextop-app` | `create-nextop-app` (2.0.0) | CLI that scaffolds a project via `npx create-nextop-app` |
| `packages/nextop-app` | `nextop-app` (2.0.0) | Runtime (`createApp`), preload, server bridge, commands, React hooks, `nextop` CLI |
| `test/` | — | Live test/example copy of the scaffolded template (uses a linked `nextop-app`) |
| `e2e/` | — | `run.mjs` (scaffold + launch) and `checks.mjs` (CDP security/feature checks) |

`packages/create-nextop-app/templates/default/` is the project template the CLI copies. Edit there
to change the experience for newly created apps.

## Core Architecture (IMPORTANT)

NextOP does **NOT** statically export Next.js. Instead it runs a **live Next.js HTTP server** in an
Electron `utilityProcess` (1.x: inside the main process):

```
createApp(config) → app.whenReady()
  → utilityProcess.fork(serverProcess.js) → next({ dir, dev }) + http.createServer on 127.0.0.1
    (prefers 3000, falls back to a free port; posts { type: 'ready', port })
  → registerNextOP(mainWindow, { appOrigin, serverToken, capabilities, commands, ... })
  → BrowserWindow.loadURL("http://127.0.0.1:<port>")
```

Result: all Next.js features work — App Router, SSR, Server Components, API Routes, next/image
(this is the differentiator vs. Nextron). Cost: Chromium + Node + a live Next server → the heaviest
runtime profile among comparable frameworks. This weight is inherent to the design, not a bug.

Renderer ↔ main communication:
- The library preload (`nextop-app/preload`) exposes `window.desktop` and `window.nextop` via `contextBridge`.
- Server code (Server Actions, route handlers) reaches main via `nextop-app/server` (parentPort RPC).
- `contextIsolation: true`, `nodeIntegration: false` (correct Electron security baseline).
- `nextop-app/main` → `registerNextOP()` registers `ipcMain` handlers in the main process.

### Key Files
- `packages/nextop-app/src/runtime/index.ts` — `createApp(config)`: windows, server process lifecycle, server RPC, plugins, deep links, updater.
- `packages/nextop-app/src/runtime/serverProcess.ts` — utility-process entry that runs Next; `requestGuard.ts` — Host/token check (pure).
- `packages/nextop-app/src/main/capabilities.ts` — channel → capability map, role checks (pure).
- `packages/nextop-app/src/commands/{index,client}.ts` — `defineCommand`, `runCommand`, renderer client.
- `packages/nextop-app/src/server/index.ts` — server-side `desktop.*`, `createServerCommandClient`, `openDatabase`.
- `packages/nextop-app/src/preload/index.ts` — built-in preload (CommonJS build) with channel allowlists.
- `packages/nextop-app/src/config/index.ts` — `defineConfig` / `definePlugin` and the config types.
- `packages/nextop-app/src/proxy/{index,csp}.ts` — CSP proxy for the app's `proxy.ts` and the pure policy builder.
- `packages/nextop-app/src/main/index.ts` — `registerNextOP`: main-process IPC handlers, navigation guards, server-token header injection, security configuration (`NextOPOptions`).
- `packages/nextop-app/src/main/security.ts` — pure (electron-free, unit-tested) helpers: origin checks, external-URL scheme allowlist, internal-window URL/option sanitizing, fs path resolution, menu template hydration.
- `packages/nextop-app/src/main/jsonStore.ts` — serialized + atomic JSON store used by `useStore` / `useSecureStore`.
- `packages/nextop-app/src/hooks/*` — renderer hooks; `hooks/desktop.ts` has `getDesktop()` / `getIpc()` and the menu click-id registry (`serializeMenu`).
- `packages/nextop-app/src/types.ts` — global `window.desktop` / `window.nextop` typing (shipped; loaded by importing the package).
- `packages/nextop-app/src/link/index.tsx` — `<Link>` component that opens external / internal windows.
- `packages/nextop-app/bin/cli.js` — `nextop dev` / `start` / `build` / `doctor` / `add`.
- `packages/nextop-app/test/*.test.mjs` — `node:test` unit tests against `dist/` (run `npm run build` first).
- `templates/default/{nextop.config.ts,electron/main.ts,electron/commands.ts,app/demo}` — the 2.0 template
  (1.x had `electron/{preload,startNext}.ts`; removed — the library ships both now).

## Commands

```bash
# Root
npm run build          # build all workspaces
npm run build-dev      # build create-nextop-app + nextop-app, npm link, link into test/

# nextop-app package
npm run build          # scripts/build.mjs: tsc (ESM lib) + tsc -p tsconfig.preload.json (CJS preload) → dist/
npm test               # node --test (needs a fresh build)
node e2e/run.mjs       # from the repo root: scaffold + launch Electron + CDP checks
# prepublishOnly runs build + test automatically on `npm publish`

# create-nextop-app package
npm run build          # tsc → dist/

# Inside a scaffolded app (test/ or a new project)
npm run dev            # nextop dev   → compile electron/ + launch; restarts on electron/ or config changes
npm run start          # nextop start → production mode locally (NEXTOP_ENV=production)
npm run build          # nextop build → next build + Electron compile + electron-builder package
npm run doctor         # nextop doctor → environment / project checks
```

### Production build (`nextop build`)
`bin/cli.js build`: compile Electron (`tsc`) → copy assets → `next build` → `prepareStandalone`
(copies `.next/static` + `public` into `.next/standalone`) → `electron-builder` (output in `release/`,
extra args pass through, size report incl. delta vs the last build in `release/nextop-size.json`).
Runtime model: the server process runs Next for both modes — dev (`dev=true`, `dir=cwd`) and
production (`.next/standalone` inside `app.asar`; the utility process's cwd is the resources dir
because an asar path can't be a cwd). electron-builder **^26** is required (`electronFuses`, Windows
asar integrity). Template: `asar: true`, `files` = dist, electron/assets, `.next/standalone`,
package.json, minus Next/React in the top-level node_modules (the standalone dir has its own);
`onlyLoadAppFromAsar` + `enableEmbeddedAsarIntegrityValidation` on. `electron` stays in
`devDependencies`. `next.config.mjs` lives at the **project root** and sets `output: 'standalone'`
and `images.unoptimized`. Verified: packaged template 355 MB (was 700), 26/26 e2e on the packaged
exe, a modified app.asar fails with "ASAR Integrity Violation". On Windows, electron-builder's winCodeSign extraction needs
symlink privilege → enable **Developer Mode** or run the terminal as **Administrator** (not a code
bug).

### Local development linking
Both packages are dev-linked via `npm link` (global). To scaffold a test app that uses the **local**
`nextop-app` (not the registry version), run `create-nextop-app <name> --link` — the `--link` flag
runs `npm link nextop-app` after install (best-effort; silently skips if not globally linked, so it's
safe for published end users). The repo's `test/` app is created this way.

## Security Model

`registerNextOP(mainWindow, options)` takes a security configuration (`NextOPOptions`). Both the
file-system and shell layers are **mode-based**, with security-first defaults.

```ts
type NextOPOptions = {
  appOrigin?: string            // exact Next server origin; the single source of trust
  serverToken?: string          // x-nextop-token header on requests to appOrigin (requires appOrigin)
  roleKey?: string              // signs x-nextop-role (sending window's role) on those requests (2.1)
  preload?: string              // preload for internal windows
  icon?: string                 // internal windows + default tray icon
  externalProtocols?: string[]  // openExternal allowlist; default ['https:', 'http:', 'mailto:']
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

### File system — `useFs` (`fs:readFile` / `fs:writeFile`)
- **`'all'`** → unrestricted; any path allowed (`path.resolve(filePath)`). Use only in trusted apps.
- **`'allowed'`** (default) → every path is confined to `allowedRoots`. `isInsideRoot()` + `path.relative`
  block path traversal (`..`). Relative paths resolve against the first root.
- **`'none'`** → all file-system access is rejected.
- Routing logic lives in `resolveFsPath(filePath, mode, roots)`; both handlers call it.

### Shell — `useShell` (`shell-execute`)
- **`'all'`** → any executable allowed. Still uses `spawn(cmd, args, { shell:false })`, so shell
  injection is impossible — `'all'` runs an explicit executable + args array, not an arbitrary shell
  string. (Original RCE used `exec(string)`; removed.)
- **`'allowed'`** → only executables listed in `allowedCommands`.
- **`'none'`** (default) → shell is fully disabled.
- `requireConsent` defaults to **true** (security priority): every command shows an Electron
  confirmation dialog before running unless explicitly disabled.
- Hook signature: `execute(command, args[])`; IPC payload is `{ command, args }`.

2.0 adds to `NextOPOptions`: `capabilities` (per role), `permissions` (web permissions; default
`clipboard-sanitized-write`, `fullscreen`), `commands`, `getWindowRole`, `extend(api)`. In 2.0 apps
these are filled by `createApp` from `nextop.config.ts` (`security.*`), not written by hand.

### Template defaults (secure out of the box)
`templates/default/nextop.config.ts` → `createApp` starts the server, then calls `registerNextOP` with:
- `appOrigin: http://127.0.0.1:<port>`, `serverToken` (random per launch, also sent to the server process)
- the library preload / `icon` (for internal windows and the tray)
- `fs: { mode: 'allowed', allowedRoots: ['userData'] }` (Electron path names are resolved)
- `shell: { mode: 'none' }`, capabilities `main: '*'`, `internal`: window/clipboard/notification/dialog/external
- `serverCallerRole: 'inherit'`, `csp: {}` (template `proxy.ts` + dynamic root layout)

### Exact origin & IPC sender validation
- With `appOrigin`, a URL is trusted only if scheme + host + **port** match exactly. Without it the
  library falls back to any `http://localhost|127.0.0.1` port and warns — keep `appOrigin` set.
- Every IPC channel is registered through the `handle`/`on` wrappers in `registerNextOP`, which
  reject messages whose `senderFrame.url` is not trusted. Register new channels the same way.
- `registerNextOP` is idempotent: a second call disposes the previous registration (returns `{ dispose }`).

### Internal windows & external URLs
- `open-internal-window`: URL must resolve (relative to the sender) to the app origin; renderer
  options pass through `pickRendererWindowOptions` (cosmetic allowlist). `webPreferences` are always
  NextOP's — **never** spread renderer-supplied `webPreferences` (that was an RCE).
- `openExternal` / navigation-guard external opens go through `isAllowedExternalUrl` (scheme allowlist).

### Navigation guards & sandbox
- `webPreferences.sandbox: true` on both the main window (template) and internally opened windows (library).
- `attachNavigationGuards` (module-level, attached once per webContents, reads the current policy):
  `will-navigate` / `will-redirect` off the app origin are blocked (external http(s) opened in the
  system browser); `setWindowOpenHandler` denies all popups. Guards attach to the existing
  `mainWindow.webContents` and to every future `web-contents-created`.
- CSP comes from the app's `proxy.ts` (`nextop-app/proxy`), not from the main process: the nonce has
  to reach Next's rendering. Dev adds `'unsafe-eval'` + HMR websockets only.

### Next.js backend runs on the user's machine
A built NextOP app runs a **live Next.js server** (API routes, route handlers, Server Components,
Server Actions, middleware all execute server-side, in the server utility process on the end user's
machine). Security implications for app authors:
- The server binds to **`127.0.0.1` only** (`serverProcess.ts`) — not the LAN. `loadURL` uses `127.0.0.1`
  to match (avoids IPv6/IPv4 mismatch). Do not change this to bind all interfaces.
- **Never embed central/shared DB credentials** in app code or `.env` — every user has a copy of the
  package (asar is an archive, not encryption), so every client would hold the key. Talk to a remote API with per-user tokens
  instead; an embedded local DB (SQLite) for local data is fine.
- `requestGuard.ts` rejects requests whose `Host` isn't `127.0.0.1:<port>`/`localhost:<port>`
  (DNS rebinding) and, with `{ token }`, requests without the `x-nextop-token` header (other local
  processes, CSRF). WebSocket upgrades (dev HMR) only get the Host check. App authors should still
  add user-level auth to sensitive route handlers.

### IPC channel allowlist
`src/preload/index.ts` does not forward arbitrary channels. The generic `desktop.ipcRenderer` bridge
validates every `invoke`/`send`/`on` against an allowlist of known NextOP channels; anything else is
rejected. User-defined channels are allowed under the `app:` prefix convention. `on` returns an
unsubscribe function. Keep new framework channels added to the corresponding allowlist array in
`src/preload/index.ts`, and map them in `capabilityForChannel`.

Note on the port: the server process prefers 3000 and falls back to an OS-assigned free port on
`EADDRINUSE` (race-free — the server binds the port itself and returns the actual one via
the `ready` message). After a crash restart it reuses the same port so the origin stays valid.

## Known Code-Quality Bugs

- ✅ FIXED: `window:isMaximized` now returns `isMaximized()` (was `isMaximizable()`).
- ✅ FIXED: template `main.ts` now calls `registerNextOP` after window creation (was passing a null `mainWindow`).
- ✅ FIXED: `preload.ts` `isMaximized` (was the typo `isMiximized`, so `useWindow.isMaximized` never fired).
- ✅ FIXED: `useClipboard` now sends the `type` string to `read-clipboard` (was sending a `{ type }` object the handler couldn't read).
- ✅ FIXED: all window IPC handlers (`minimize`/`maximize`/`close`/`isMaximized`) now live only in `registerNextOP` (library), operating on `BrowserWindow.fromWebContents`. The template's `window.ts` / `registerWindowHandlers` were removed.
- ✅ FIXED (1.2.0): the findings of the external review in `report.md` (internal-window RCE, preload/icon paths, openExternal schemes, port-less origin check, unauthenticated local server, menu click handlers, `'use client'`, store races, shortcut/tray events to closed windows, double registration, VirtualList, `nextop dev` killing all Electron). See `CHANGELOG.md`.
- ✅ FIXED (2.1.0): packaged size — `output: 'standalone'` + `asar: true` + asar fuses (700 MB → 355 MB).

## Conventions

- Platform is Windows; shell is PowerShell. `nextop dev` stops only this project's previous dev Electron (PID file in `node_modules/.cache/nextop/dev.pid`).
- `strict: true` in the library. Access the bridge via `getDesktop()` / `getIpc()` from `hooks/desktop.ts`, never `(window as any)`. Every hook/component file starts with `'use client'`.
- TypeScript ESM (`"type": "module"`); the library compiles to `dist/`, and `dist` is what ships.
- Library source lives in `src/` — **do not edit `dist/` by hand**; edit `src/` and run `npm run build`.
- `npm run build` wipes `dist/` first (clean build) so stale artifacts don't accumulate. Every `dist/`
  file must have a `src/` counterpart; subpath exports in `package.json` (`.`, `./main`, `./runtime`,
  `./config`, `./commands`, `./commands/client`, `./server`, `./proxy`, `./preload`, `./link`, `./title-bar`,
  `./virtual-list`, `./testing`) must point at real compiled output.
- Pure, electron-free logic goes in its own module so `test/*.test.mjs` can cover it.
- Hooks degrade gracefully to `null`/no-op when `window.desktop` is absent (web compatibility) — keep this pattern.
```
