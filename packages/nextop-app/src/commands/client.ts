'use client'

import { getIpc } from "../hooks/desktop.js"
import type { CommandClient, CommandRegistry } from "./index.js"

export type { CommandClient, CommandCall } from "./index.js"

let callCounter = 0

function newCallId(): string {
    const random = typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2)
    return `${random}-${++callCounter}`
}

function requireIpc() {
    const ipc = getIpc()
    if (!ipc) throw new Error("NextOP: Commands are only available inside a NextOP desktop window.")
    return ipc
}

/**
 * Typed client for the commands registered in `nextop.config.ts`.
 *
 * ```ts
 * import type { commands } from '@/electron/commands'
 * const api = createCommandClient<typeof commands>()
 * const note = await api.readNote({ id: 1 })                    // typed input + result
 * await api.exportAll.stream(undefined, (p) => setProgress(p))  // typed progress events
 * ```
 */
export function createCommandClient<R extends CommandRegistry>(): CommandClient<R> {
    const cache = new Map<string, unknown>()

    return new Proxy({} as CommandClient<R>, {
        get(_target, name) {
            if (typeof name !== "string" || name === "then") return undefined
            if (cache.has(name)) return cache.get(name)

            // async: a missing desktop bridge must reject, not throw synchronously.
            const call = async (input?: unknown) => requireIpc().invoke("nextop:command", name, input, null)

            call.stream = async (input: unknown, onEvent: (event: unknown) => void) => {
                const ipc = requireIpc()
                const callId = newCallId()
                const unsubscribe = ipc.on("nextop:command-event", (id: string, event: unknown) => {
                    if (id === callId) onEvent(event)
                })
                try {
                    return await ipc.invoke("nextop:command", name, input, callId)
                } finally {
                    unsubscribe()
                }
            }

            cache.set(name, call)
            return call
        },
    })
}

/** True inside a NextOP desktop window (commands available), false on the web / during SSR. */
export function hasDesktopCommands(): boolean {
    return !!getIpc()
}
