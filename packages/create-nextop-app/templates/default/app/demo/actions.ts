'use server'

import { z } from 'zod'
import { createServerCommandClient, desktop, getRequestWindowId, isNextOPServer, parseInput } from 'nextop-app/server'
import type { commands } from '@/electron/commands'

const api = createServerCommandClient<typeof commands>()

/**
 * A Server Action calling main-process commands and an Electron API through NextOP's bridge. It
 * knows which window sent it, and receives the countdown command's progress events.
 */
export async function serverGreet(formData: FormData) {
    const { name } = await parseInput(z.object({ name: z.string().min(1) }), { name: formData.get('name') })
    if (!isNextOPServer()) return { message: `Hello, ${name}! (web build — no desktop bridge)` }

    try {
        const message = await api.greet({ name })
        const version = await desktop.app.getVersion()
        const ticks: number[] = []
        const result = await api.countdown.stream({ from: 2 }, (n) => ticks.push(n))
        return {
            message: `${message} · via Server Action from window #${getRequestWindowId()} · app v${version} · countdown ${ticks.join(",")} → ${result}`,
        }
    } catch (error) {
        // e.g. called from an internal window, which lacks the "commands" capability.
        return { message: `✖ ${error instanceof Error ? error.message : String(error)}` }
    }
}
