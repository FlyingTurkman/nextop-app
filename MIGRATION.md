# Migrating from NextOP 1.x to 2.0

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

## Steps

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

## API changes at a glance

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

## Why not `asar` / `output: 'standalone'` yet?

Next.js reads its build output with plain `fs` calls, and the server now runs in a utility process.
Both work unpacked today, which is what 2.0 ships (`asar: false`). Standalone output plus asar is
planned once it is validated on all three platforms. Fuses that require asar
(`onlyLoadAppFromAsar`, asar integrity) are therefore left off.
