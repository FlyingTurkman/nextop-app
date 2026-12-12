'use server'

import { z } from 'zod'
import { createServerCommandClient, desktop, getRequestWindowId, isNextOPServer, openDatabase, parseInput } from 'nextop-app/server'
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

/** Writes to and reads from the "notes" database declared in nextop.config.ts (node:sqlite). */
export async function saveNote(formData: FormData) {
    const { body } = await parseInput(z.object({ body: z.string().min(1).max(500) }), { body: formData.get('body') })
    if (!isNextOPServer()) return { message: 'web build — no database' }

    const db = openDatabase('notes')
    const { lastInsertRowid } = db.prepare('INSERT INTO notes (body, created_at) VALUES (?, ?)').run(body, Date.now())
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM notes').get() as { count: number }
    return { message: `saved note #${lastInsertRowid} · ${count} in notes.db` }
}
