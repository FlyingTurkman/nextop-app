# NextOP app

A desktop app built with [NextOP](https://nextopapp.vercel.app): Next.js inside an Electron shell.

## Scripts

| | |
|---|---|
| `npm run dev` | Development: Next.js HMR, Electron restarts when `electron/` or `nextop.config.ts` change |
| `npm run start` | Production mode locally (no installer) |
| `npm run build` | Installers in `release/` (`npm run build -- --win`, `--mac`, `--linux`) |
| `npm run doctor` | Environment / project check |

## Where things live

| File | |
|---|---|
| `nextop.config.ts` | Window, security (fs, shell, capabilities, permissions), deep links, auto-update, commands |
| `electron/commands.ts` | Typed native commands (run in the Electron main process) |
| `electron/main.ts` | `createApp(config)`, usually left untouched |
| `proxy.ts` | Content Security Policy with a per-request nonce (extend it with `security.csp`) |
| `app/` | Next.js App Router. `app/demo` shows commands, streaming and the Server Action bridge |

## Calling native code

```tsx
// client component
import { createCommandClient } from 'nextop-app/commands/client'
import type { commands } from '@/electron/commands'
const api = createCommandClient<typeof commands>()
await api.greet({ name: 'Ada' })
```

```ts
// Server Action
'use server'
import { createServerCommandClient, desktop, openDatabase } from 'nextop-app/server'
```

## Releasing

Push a tag (`git tag v1.0.0 && git push --tags`). `.github/workflows/release.yml` builds Windows,
macOS and Linux installers and attaches them to a draft GitHub Release. Add the signing secrets
listed in that file to get signed and notarized builds.
