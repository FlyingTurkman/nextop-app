# Migrating NextOP apps

- [2.0 → 2.1](#20--21): standalone + asar packaging, Content Security Policy, Server Action roles
- [1.x → 2.0](#1x--20): the Electron layer moves into the framework

## 2.0 → 2.1

Nothing breaks if you only upgrade the package: an app without the steps below keeps its 2.0
packaging and runs without a CSP. One behaviour change applies right away:

- **Server Actions act with the calling window's capabilities** (`security.serverCallerRole:
  'inherit'`, the default). If an internal window (`<Link target="_blank">`) submits a Server
  Action that calls a command or a `desktop.*` API it has no capability for, the call is now
  rejected. Grant the capability in `security.capabilities.internal`, or set
  `serverCallerRole: 'trusted'` to keep the 2.0 behaviour.

### Steps

1. **Upgrade**

   ```bash
   npm i nextop-app@^2.1.0 next@^16.5.1 react@^19.3.1 react-dom@^19.3.1
   ```

2. **Standalone output** — `next.config.mjs`:

   ```js
   const nextConfig = {
       images: { unoptimized: true },
       allowedDevOrigins: ['127.0.0.1'],
       output: 'standalone',
   }
   ```

3. **asar + fuses** — in `package.json → build`:

   ```json
   "asar": true,
   "files": [
     "dist/**/*",
     "electron/assets/**/*",
     ".next/standalone/**/*",
     "package.json",
     "!node_modules/{next,@next,react,react-dom,scheduler,sharp,@img,@swc,styled-jsx,caniuse-lite,@emnapi,client-only}{,/**/*}"
   ],
   "electronFuses": {
     "runAsNode": false,
     "enableCookieEncryption": true,
     "enableNodeOptionsEnvironmentVariable": false,
     "enableNodeCliInspectArguments": false,
     "grantFileProtocolExtraPrivileges": false,
     "onlyLoadAppFromAsar": true,
     "enableEmbeddedAsarIntegrityValidation": true
   }
   ```

   If your main-process code (`electron/`, commands, plugins) imports one of the excluded
   packages, remove it from the exclusion. `nextop build` now assembles `.next/standalone` and
   prints its size next to the full `node_modules` it replaces.

   **Dev indicator:** 2.1 shows NextOP's own badge in the bottom-left corner under `nextop dev`
   (`devIndicator` in `nextop.config.ts`, DOCS §6.2). Next's badge sits in the same corner; add
   `devIndicators: false` to `next.config.mjs`, or move ours with
   `devIndicator: { position: "bottom-right" }`.

4. **Content Security Policy** — add `proxy.ts` at the project root:

   ```ts
   import { createProxy } from 'nextop-app/proxy'

   export const proxy = createProxy()

   export const config = {
       matcher: [{
           source: '/((?!_next/static|_next/image|favicon.ico).*)',
           missing: [
               { type: 'header', key: 'next-router-prefetch' },
               { type: 'header', key: 'purpose', value: 'prefetch' },
           ],
       }],
   }
   ```

   and render the root layout dynamically, so every page gets the nonce:

   ```tsx
   import { connection } from 'next/server'

   export default async function RootLayout({ children }: { children: React.ReactNode }) {
       await connection()
       return <html lang="en"><body>{children}</body></html>
   }
   ```

   Third-party origins go into `security.csp` (`connectSrc`, `scriptSrc`, `imgSrc`, …).

5. **Return errors from Server Actions** instead of throwing them (production Next hides thrown
   messages), e.g. `catch (error) { return { ok: false, error: String(error) } }`.

6. Run `npx nextop doctor`: it checks `output: 'standalone'`, `build.asar` and `proxy.ts`.

---

## 1.x → 2.0

2.0 moves the Electron layer into the framework. Your project keeps one config file
(`nextop.config.ts`) and an optional `electron/commands.ts`. `electron/preload.ts` and
`electron/startNext.ts` go away, and security fixes now arrive with `npm update`.

**You don't have to migrate right away.** `registerNextOP` from `nextop-app/main` still works in 2.0,
so a 1.x project runs as-is after upgrading the package. Two behaviour changes apply to 1.x-style
apps too:

- Web permission requests (camera, microphone, geolocation, notifications via the Web API, …) are
  now **denied** unless listed in `registerNextOP({ permissions: [...] })`. The default list is
  `['clipboard-sanitized-write', 'fullscreen']`.
- `<Link internalOptions>` no longer accepts `webPreferences` or `icon` (this was already the case
  in 1.2).

### Steps

1. **Upgrade the packages**

   ```bash
   npm i nextop-app@^2.0.0 zod
   npm i -D electron-builder@^26
   npm uninstall cpx
   ```

2. **Create `nextop.config.ts`** at the project root. Move your `registerNextOP` options into
   `security`:

   ```ts
   import { defineConfig } from 'nextop-app/config'

   export default defineConfig({
     appName: 'My App',
     icon: 'electron/assets/favicon.ico',
     window: { width: 1200, height: 800, backgroundColor: '#0a0a0a' },
     security: {
       fs: { mode: 'allowed', allowedRoots: ['userData'] },   // Electron path names or absolute paths
       shell: { mode: 'none' },
     },
   })
   ```

3. **Replace `electron/main.ts`** with:

   ```ts
   import { createApp } from 'nextop-app/runtime'
   import config from '../nextop.config'
   createApp(config)
   ```

   Anything custom you did after window creation goes into `onReady(ctx)` in the config.
   `ctx.mainWindow`, `ctx.openWindow(path)` and `ctx.extendIpc(...)` are available there.

4. **Delete** `electron/preload.ts`, `electron/startNext.ts` and `electron/types.d.ts`. If you
   added your own `app:` channels to the preload, register their handlers with
   `ctx.extendIpc(({ handle }) => handle('app:my-channel', …))`. The built-in preload already
   forwards every `app:` channel. Better still, convert them to commands (`defineCommand`).

5. **Update `electron/tsconfig.json`** so it also compiles the config:

   ```json
   {
     "compilerOptions": {
       "target": "ES2022", "module": "nodenext", "moduleResolution": "nodenext",
       "rootDir": "..", "outDir": "../dist", "strict": true, "esModuleInterop": true,
       "sourceMap": true, "types": ["node"], "skipLibCheck": true
     },
     "include": ["**/*.ts", "../nextop.config.ts"]
   }
   ```

   `package.json` `"main"` stays `dist/electron/main.js`. In the root `tsconfig.json`, add
   `"nextop.config.ts"` to `exclude`.

6. **Update `package.json` → `build`** (see the template): add `"electron/assets/**/*"` to `files`,
   add the `electronFuses` block, and `"publish": [{ "provider": "github" }]` if you use
   auto-update.

7. Run `npx nextop doctor`, then `npm run dev`.

### API changes at a glance

| 1.x | 2.0 |
|---|---|
| `electron/main.ts` with `BrowserWindow` + `startNextServer` + `registerNextOP` | `createApp(config)` |
| `electron/preload.ts` (copied into every project) | Built in (`nextop-app/preload`) |
| Next server inside the main process | Next server in an Electron utility process (restarted on crash) |
| `app:` channels with no types or validation | `defineCommand` + `createCommandClient` / `createServerCommandClient` |
| — | `nextop-app/server`: `desktop.*`, `openDatabase()`, `parseInput()` |
| One fs/shell setting for all windows | `security.capabilities` per window role |
| — | `useDeepLink`, `useUpdater`, `<TitleBar>`, `installMockDesktop` |
| `nextop dev` / `nextop build` | + Electron restart on change, `nextop start`, `nextop doctor`, `nextop add`, `nextop build --win --mac --linux` |

asar packaging and standalone output arrived in 2.1 — see [2.0 → 2.1](#20--21).
