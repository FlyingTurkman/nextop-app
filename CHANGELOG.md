# Changelog

## 2.1.0 — `nextop-app` / `create-nextop-app`

Packaging and the last links of the security model. See [MIGRATION.md](MIGRATION.md#20--21).

### Packaging
- **Standalone Next server inside `app.asar`.** The template builds with `output: 'standalone'`;
  `nextop build` adds `.next/static` and `public` to `.next/standalone`, and the server process
  serves it in production (falling back to `next({ dir })` for apps without standalone output).
  The template's packaged app went from 700 MB to 355 MB unpacked on Windows; `app.asar` is 30 MB.
- **asar fuses on:** `onlyLoadAppFromAsar` and `enableEmbeddedAsarIntegrityValidation`. A modified
  `app.asar` refuses to start.
- `nextop build` prints the change in size since the last build and the standalone server's size
  next to the `node_modules` it replaces. `nextop doctor` checks for standalone output, asar and
  `proxy.ts`.

### Security
- **Server Actions act with the calling window's capabilities** (`security.serverCallerRole`,
  default `'inherit'`). The main process signs the sending window's role into `x-nextop-role`
  (HMAC, per-launch key); the server verifies it and `nextop-app/server` sends it with every call.
  An internal window can no longer reach a command through a Server Action that it couldn't call
  over IPC. Requests not tied to a window get no capabilities. `getRequestRole()` exposes the role.
- **Content Security Policy** (`nextop-app/proxy`, template `proxy.ts`): per-request nonce,
  `'strict-dynamic'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`. Dev adds
  only `'unsafe-eval'` and the HMR websocket. Extend it with `security.csp`, or `csp: false`.
- Page-supplied copies of the token and role headers are dropped before the real ones are added.

### Dependencies
- Next.js 16.5.1, React 19.3.1 (template and library).

### Docs and tests
- DOCS.md rewritten around the 2.x architecture (one diagram, the three channels between main
  process, server process and renderer); the 1.x setup moved to a "Legacy / 1.x" chapter.
- Code samples live in `docs/examples/` and are type-checked in CI.
- e2e: 26 checks (CSP, nonce, injected markup blocked, Server Action roles). New
  `node e2e/run.mjs --packaged` runs them against the packaged app; CI runs dev and packaged e2e on
  Windows, macOS and Linux (packaged: on pushes, weekly and on demand).
- Unit tests for role signing and the CSP builder (25 in total).
- Demo page: the "Open this page inside the desktop app" hint no longer causes a hydration error.

### Still open (planned for 2.2)
- Named windows with their own capabilities, streaming from server-called commands, SQLite
  migrations, file logging and crash reports.

## 2.0.0 — `nextop-app` / `create-nextop-app`

NextOP takes over the Electron layer. Apps describe themselves in `nextop.config.ts`, and the
framework ships the main process, the preload and the Next server process. See
[MIGRATION.md](MIGRATION.md). The 1.x API (`registerNextOP`) keeps working.

### Architecture
- **`nextop.config.ts` + `createApp(config)`** (`nextop-app/config`, `nextop-app/runtime`). The
  window, preload, server process and security settings are configured, not copied into each project.
- **Next.js runs in an Electron utility process**, not in the main process. Slow renders can't
  freeze the UI shell, and a crashed server is restarted (3× per minute) and windows reload.
  Server logs are prefixed `[next]` in the same terminal.
- **Built-in preload** (`nextop-app/preload`, CommonJS, sandbox-compatible).

### Typed native API
- **`defineCommand`** (`nextop-app/commands`): main-process commands with Standard Schema input
  validation (zod / valibot / arktype…), caller restrictions, custom capabilities and progress events
  (`ctx.emit`).
- **`createCommandClient<typeof commands>()`** (`nextop-app/commands/client`): end-to-end typed
  renderer client with `.stream()`. No code generation.
- **`nextop-app/server`**: Server Actions and Route Handlers reach the main process through the
  utility-process port: `desktop.app/clipboard/notification/dialog/shell/window`,
  `createServerCommandClient`, `parseInput`, and `openDatabase()` (built-in `node:sqlite`, no native
  rebuild).

### Security
- **Capabilities per window role** (`security.capabilities`): every IPC channel belongs to an API
  group. Internal windows get UI-level APIs only by default.
- **Web permissions denied by default** (`setPermissionRequestHandler` / `setPermissionCheckHandler`),
  configurable with `security.permissions`. This also applies to `registerNextOP`.
- **Electron Fuses** in the template (`RunAsNode`, `NODE_OPTIONS` and inspector arguments off,
  cookie encryption on). Requires electron-builder 26.
- `SECURITY.md` with a private reporting process.

### Desktop features
- Single-instance lock, deep links (`protocols` + `useDeepLink`), remembered window state, splash
  window, auto-update via electron-updater (`autoUpdate` + `useUpdater`).
- `<TitleBar>` for frameless windows (`nextop-app/title-bar`).
- Plugins: `definePlugin({ name, commands, requires, setup })`, `nextop add <package>`.

### CLI
- `nextop dev` restarts Electron when `electron/` or `nextop.config.ts` change (`--no-watch` to
  disable).
- `nextop start`: production mode locally, without packaging.
- `nextop doctor`: checks the environment and project.
- `nextop build [--win|--mac|--linux|…]` passes arguments to electron-builder and prints a size report.
- `cpx` is no longer needed.

### Quality
- `nextop-app/testing`: `installMockDesktop()` for testing components without Electron.
- End-to-end test (`e2e/run.mjs`): scaffolds the template, starts the real app and checks 21
  behaviours over the DevTools protocol (commands, Server Action bridge, capabilities, token,
  navigation guards, permissions, …). It runs in CI on Windows and Linux. Unit tests run on Windows,
  macOS and Linux.
- Template: release workflow for Windows/macOS/Linux with signing and notarization secrets.

### Not yet
- `output: 'standalone'` + `asar: true` (and the asar-only fuses). The packaged app stays unpacked.
  Done in 2.1.0.

## 1.2.0 — `nextop-app` / `create-nextop-app`

Security release. Upgrading is strongly recommended. Existing apps keep working, but they only get
the full protection after the `electron/main.ts` changes described under **Upgrading**.

### Security
- **`open-internal-window` can no longer escalate privileges.** Renderer-supplied `webPreferences`
  (and `icon`) are ignored. Internal windows always use `contextIsolation: true`,
  `nodeIntegration: false` and `sandbox: true`, and only cosmetic options from an allowlist are
  accepted. The URL must resolve to the app's own origin. Before this, a single XSS could open an
  attacker page with Node access.
- **Exact-origin trust (`appOrigin`).** Navigation guards, internal windows and **every IPC channel**
  now trust only the exact app origin (scheme + host + port). Before, any `localhost` service on any
  port was trusted. IPC messages from other origins (iframes, foreign pages) are rejected.
- **`openExternal` scheme allowlist.** Only `https:`, `http:` and `mailto:` by default
  (`externalProtocols` option). `file:`, `smb:`, `ms-msdt:` and similar URLs are refused.
- **Local server protection (template).** `startNextServer` checks the `Host` header (DNS rebinding)
  and, with a per-launch `token`, rejects requests without `x-nextop-token`. That blocks other local
  processes and CSRF from websites. `registerNextOP({ serverToken })` makes the app's windows send
  the header automatically.

### Fixes
- Internal windows got a non-existent preload/icon path. They now use the new `preload` / `icon`
  options of `registerNextOP`.
- Menu `click` handlers (`useMenu`, `useTray` menus) work. Functions are replaced by ids and routed
  back over the new `menu:click` channel.
- `'use client'` added to every hook and to `<Link>`. `<Link>` no longer crashes when
  `window.desktop` is missing (web).
- `useStore` / `useSecureStore` writes are serialized and atomic (temp file + rename), so concurrent
  `set` calls no longer lose data.
- Global-shortcut and tray events no longer go to a destroyed window. Shortcuts are ref-counted per
  window and released when the window closes.
- `registerNextOP` can be called again: the previous registration is disposed. It now returns
  `{ dispose }`.
- `<VirtualList>`: real windowing with `itemHeight`. Without it, placeholders keep each row's measured
  height, so scrolling no longer jumps.
- `nextop dev` no longer kills every `electron.exe` on the machine, only this project's previous dev
  instance.
- `useWindow().maximize` reads the real maximized state back instead of guessing.

### Packaging & quality
- `strict: true`. The global `window.desktop` types are shipped (`ipcRenderer` and `nextop`
  included) and `(window as any)` is gone.
- Removed unused dependencies: `concurrently` and `wait-on` (nextop-app); `path`, `inquirer`, and
  runtime `typescript` (create-nextop-app).
- Template: `.next/cache`, `.next/dev` and the sources are excluded from the packaged app;
  Tailwind/PostCSS moved to `devDependencies`.
- Unit tests (`npm test`) and GitHub Actions CI. `prepublishOnly` builds and tests before publishing.

### Upgrading an existing app
1. `npm i nextop-app@^1.2.0`
2. In `electron/main.ts`: start the Next server **before** `registerNextOP`, then pass
   `appOrigin`, `serverToken`, `preload` and `icon` (see the template's `main.ts`).
3. In `electron/startNext.ts`: copy the template's version (it adds the `{ token }` option and the
   Host check). Note that the third parameter is now an options object.
4. In `electron/preload.ts`: add `"menu:click"` to `RECEIVE_CHANNELS`.
5. `<Link internalOptions>` no longer accepts `webPreferences` or `icon`. Remove them.
6. `useTray` without an `icon` now uses the `icon` passed to `registerNextOP`.
