'use client'

import { useEffect, useState, useTransition } from 'react'
import { createCommandClient, hasDesktopCommands } from 'nextop-app/commands/client'
import type { commands } from '@/electron/commands'
import { saveNote, serverGreet } from './actions'

const api = createCommandClient<typeof commands>()

export default function DemoPage() {
    const [output, setOutput] = useState<string[]>([])
    const [pending, startTransition] = useTransition()
    // Checked after mount: the server render has no window.desktop, so reading it during render
    // would make the server and client HTML differ (hydration error).
    const [inDesktop, setInDesktop] = useState(true)
    useEffect(() => setInDesktop(hasDesktopCommands()), [])
    const print = (line: string) => setOutput((prev) => [...prev, line])

    const run = (label: string, task: () => Promise<unknown>) => () =>
        startTransition(async () => {
            try {
                const result = await task()
                print(`${label} → ${typeof result === 'string' ? result : JSON.stringify(result)}`)
            } catch (error) {
                print(`${label} ✖ ${error instanceof Error ? error.message : String(error)}`)
            }
        })

    return (
        <main className="mx-auto flex max-w-2xl flex-col gap-4 p-8 font-mono text-sm text-white">
            <h1 className="text-xl font-bold">NextOP commands demo</h1>
            {!inDesktop && <p className="text-amber-400">Open this page inside the desktop app.</p>}

            <div className="flex flex-wrap gap-2">
                <button className="rounded bg-white/10 px-3 py-1.5" onClick={run('greet', () => api.greet({ name: 'Ada' }))}>
                    greet (renderer)
                </button>
                <button className="rounded bg-white/10 px-3 py-1.5" onClick={run('systemInfo', () => api.systemInfo())}>
                    systemInfo
                </button>
                <button
                    className="rounded bg-white/10 px-3 py-1.5"
                    onClick={run('countdown', () => api.countdown.stream({ from: 3 }, (n) => print(`  countdown: ${n}`)))}
                >
                    countdown (stream)
                </button>
                <button
                    className="rounded bg-white/10 px-3 py-1.5"
                    // Invalid on purpose: the schema rejects it in the main process.
                    onClick={run('greet invalid', () => api.greet({ name: '' }))}
                >
                    greet (invalid input)
                </button>
            </div>

            <form
                className="flex gap-2"
                action={(formData) => startTransition(async () => print(`serverGreet → ${(await serverGreet(formData)).message}`))}
            >
                <input name="name" defaultValue="Grace" className="rounded bg-white/10 px-3 py-1.5" />
                <button className="rounded bg-white/10 px-3 py-1.5">greet (Server Action)</button>
            </form>

            <form
                data-testid="note-form"
                className="flex gap-2"
                action={(formData) => startTransition(async () => print(`saveNote → ${(await saveNote(formData)).message}`))}
            >
                <input name="body" defaultValue="Remember the milk" className="rounded bg-white/10 px-3 py-1.5" />
                <button className="rounded bg-white/10 px-3 py-1.5">save note (SQLite)</button>
            </form>

            <pre data-testid="output" className="min-h-40 whitespace-pre-wrap rounded bg-black/40 p-3">
                {output.join('\n')}
                {pending ? '\n…' : ''}
            </pre>
        </main>
    )
}
