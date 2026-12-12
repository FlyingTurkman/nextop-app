// DOCS.md §8 — Server Action using the desktop bridge. Runs with the calling window's capabilities.
'use server'
import { z } from 'zod'
import { createServerCommandClient, desktop, getRequestRole, isNextOPServer, openDatabase, parseInput } from 'nextop-app/server'
import type { commands } from '../commands.js'

const api = createServerCommandClient<typeof commands>()

export async function saveNote(formData: FormData) {
    const { body } = await parseInput(z.object({ body: z.string().min(1) }), { body: formData.get('body') })
    if (!isNextOPServer()) return { ok: false as const, error: 'desktop only' }

    const db = openDatabase('notes.db')
    db.exec('CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT)')
    db.prepare('INSERT INTO notes (body) VALUES (?)').run(body)

    try {
        // Rejected when the calling window (getRequestRole()) lacks "commands" / "notes:write".
        const greeting = await api.greet({ name: 'notes' })
        const version = await desktop.app.getVersion()
        return { ok: true as const, greeting, version, role: getRequestRole() }
    } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
    }
}
