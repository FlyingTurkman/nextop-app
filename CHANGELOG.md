# Changelog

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
