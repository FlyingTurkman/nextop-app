import os from "os"
import { z } from "zod"
import { defineCommand, type CommandContext } from "nextop-app/commands"

/**
 * Commands run in the Electron main process with validated input and end-to-end types.
 *
 * Renderer:       const api = createCommandClient<typeof commands>()   (nextop-app/commands/client)
 *                 await api.greet({ name: "Ada" })
 * Server Action:  const api = createServerCommandClient<typeof commands>()   (nextop-app/server)
 */
export const commands = {
    greet: defineCommand({
        input: z.object({ name: z.string().min(1).max(100) }),
        run: ({ name }) => `Hello, ${name}! (from the Electron main process)`,
    }),

    systemInfo: defineCommand({
        run: () => ({
            platform: process.platform,
            arch: process.arch,
            cpus: os.cpus().length,
            totalMemoryGb: Math.round(os.totalmem() / 1024 ** 3),
            electron: process.versions.electron,
            node: process.versions.node,
        }),
    }),

    // Progress events: ctx.emit(...) → api.countdown.stream(input, (n) => …)
    countdown: defineCommand({
        input: z.object({ from: z.number().int().min(1).max(10) }),
        run: async ({ from }, ctx: CommandContext<number>) => {
            for (let n = from; n > 0; n--) {
                ctx.emit(n)
                await new Promise((resolve) => setTimeout(resolve, 300))
            }
            return "liftoff"
        },
    }),
}
