// DOCS.md §7 — typed commands, defined once and called from the renderer and from Server Actions.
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
