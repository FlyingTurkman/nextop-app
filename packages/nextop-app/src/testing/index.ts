/**
 * Test helpers: a fake `window.desktop` so components using NextOP hooks can be tested in jsdom /
 * happy-dom (Vitest, Jest) without Electron.
 *
 * ```ts
 * const desktop = installMockDesktop({
 *   invoke: { 'store:get': (key) => key === 'theme' ? 'dark' : null },
 *   commands: { readNote: ({ id }) => ({ id, body: 'hi' }) },
 * })
 * // …render + assert…
 * expect(desktop.calls).toContainEqual({ type: 'send', channel: 'show-notification', args: [{ title: 'x', body: 'y' }] })
 * desktop.emit('tray:click')
 * desktop.uninstall()
 * ```
 */
import type { NextopDesktopApi } from "../types.js"

export type MockCall = { type: "send" | "invoke", channel: string, args: unknown[] }

export type MockDesktopOptions = {
    /** Responses for `invoke` channels. Unhandled invokes resolve to `undefined`. */
    invoke?: Record<string, (...args: any[]) => unknown>
    /** Implementations for `nextop:command` by command name. Receive `(input, emit)`. */
    commands?: Record<string, (input: any, emit: (event: unknown) => void) => unknown>
    /** Initial `window:isMaximized` value. */
    isMaximized?: boolean
}

export type MockDesktop = {
    /** Every send/invoke in call order. */
    calls: MockCall[]
    /** Simulates a main → renderer event (e.g. 'tray:click', 'deep-link:open'). */
    emit: (channel: string, ...args: unknown[]) => void
    /** Restores the previous `window.desktop` / `window.nextop`. */
    uninstall: () => void
    api: NextopDesktopApi
}

export function installMockDesktop(options: MockDesktopOptions = {}): MockDesktop {
    const target = (typeof window !== "undefined" ? window : globalThis) as unknown as Record<string, unknown>
    const previousDesktop = target.desktop
    const previousNextop = target.nextop

    const calls: MockCall[] = []
    const listeners = new Map<string, Set<(...args: any[]) => void>>()
    let maximized = options.isMaximized ?? false

    const emit = (channel: string, ...args: unknown[]) => {
        for (const listener of listeners.get(channel) ?? []) listener(...args)
    }

    const invoke = async (channel: string, ...args: unknown[]): Promise<any> => {
        calls.push({ type: "invoke", channel, args })
        if (channel === "nextop:command") {
            const [name, input, callId] = args as [string, unknown, string | null]
            const impl = options.commands?.[name]
            if (!impl) throw new Error(`Mock: no command "${name}"`)
            return impl(input, (event) => { if (callId) emit("nextop:command-event", callId, event) })
        }
        if (channel === "window:maximize") { maximized = !maximized; return }
        if (channel === "window:isMaximized") return maximized
        if (channel === "deep-link:getPending") return options.invoke?.[channel]?.(...args) ?? []
        return options.invoke?.[channel]?.(...args)
    }

    const api: NextopDesktopApi = {
        window: {
            minimize: () => invoke("window:minimize"),
            maximize: () => invoke("window:maximize"),
            close: () => invoke("window:close"),
            isMaximized: () => invoke("window:isMaximized"),
        },
        fs: {
            readFile: (filePath) => invoke("fs:readFile", filePath),
            writeFile: (filePath, content) => invoke("fs:writeFile", filePath, content),
        },
        menu: {
            setMenu: (template) => { calls.push({ type: "send", channel: "set-menu", args: [template] }) },
        },
        ipcRenderer: {
            send: (channel, ...args) => { calls.push({ type: "send", channel, args }) },
            invoke,
            on: (channel, listener) => {
                if (!listeners.has(channel)) listeners.set(channel, new Set())
                listeners.get(channel)!.add(listener)
                return () => { listeners.get(channel)?.delete(listener) }
            },
        },
    }

    target.desktop = api
    target.nextop = { openExternal: (url: string) => { calls.push({ type: "send", channel: "open-external", args: [url] }) } }

    return {
        calls,
        emit,
        api,
        uninstall: () => {
            target.desktop = previousDesktop
            target.nextop = previousNextop
        },
    }
}
