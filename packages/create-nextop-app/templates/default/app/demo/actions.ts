'use server'

import { z } from 'zod'
import { createServerCommandClient, desktop, isNextOPServer, parseInput } from 'nextop-app/server'
import type { commands } from '@/electron/commands'

const api = createServerCommandClient<typeof commands>()

/** A Server Action calling a main-process command and an Electron API through NextOP's bridge. */
export async function serverGreet(formData: FormData) {
    const { name } = await parseInput(z.object({ name: z.string().min(1) }), { name: formData.get('name') })
    if (!isNextOPServer()) return { message: `Hello, ${name}! (web build — no desktop bridge)` }

    try {
        const message = await api.greet({ name })
        const version = await desktop.app.getVersion()
        return { message: `${message} · via Server Action · app v${version}` }
    } catch (error) {
        // e.g. called from an internal window, which lacks the "commands" capability.
        return { message: `✖ ${error instanceof Error ? error.message : String(error)}` }
    }
}
