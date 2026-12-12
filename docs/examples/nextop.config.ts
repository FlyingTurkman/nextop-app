// DOCS.md §6 — nextop.config.ts.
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
