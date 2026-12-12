// DOCS.md §7 — calling commands from a client component.
'use client'
import { useState } from 'react'
import { createCommandClient, hasDesktopCommands } from 'nextop-app/commands/client'
import type { commands } from '../commands.js'

const api = createCommandClient<typeof commands>()

export function Countdown() {
    const [log, setLog] = useState<string[]>([])
    if (!hasDesktopCommands()) return null
    const start = async () => {
        const greeting: string = await api.greet({ name: 'Ada' })
        const result = await api.countdown.stream({ from: 3 }, (n: number) => setLog((l) => [...l, String(n)]))
        setLog((l) => [...l, greeting, result])
    }
    return <button onClick={start}>{log.join(' ') || 'Start'}</button>
}
