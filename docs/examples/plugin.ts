// DOCS.md §10.2 — a plugin: commands + the capabilities they need + a setup hook.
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
