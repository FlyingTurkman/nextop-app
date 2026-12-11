'use client'

import type { NextopDesktopApi, NextopIpcRenderer } from "../types.js"

/** `window.desktop`, or undefined during SSR / on the web. */
export function getDesktop(): NextopDesktopApi | undefined {
    return typeof window === "undefined" ? undefined : window.desktop
}

/** `window.desktop.ipcRenderer`, or undefined during SSR / on the web. */
export function getIpc(): NextopIpcRenderer | undefined {
    return getDesktop()?.ipcRenderer
}


// ── Menu click callbacks ───────────────────────────────────────────────────────────────────────
// Functions can't be sent over IPC. Before a menu template is sent to the main process, every
// `click` is replaced with a `clickId`; the main process sends `menu:click` (scope, clickId) back
// and the callback is looked up here. Each scope ('app' menu, 'tray' menu) keeps only the
// callbacks of the template that was sent last.

type MenuScope = "app" | "tray"
type ClickableItem = { click?: () => void, submenu?: ClickableItem[], [key: string]: unknown }

const callbacks: Record<MenuScope, Map<string, () => void>> = { app: new Map(), tray: new Map() }
let nextClickId = 0
let unsubscribeMenuClicks: (() => void) | null = null

function ensureMenuClickListener() {
    const ipc = getIpc()
    if (!ipc || unsubscribeMenuClicks) return
    unsubscribeMenuClicks = ipc.on("menu:click", (scope: MenuScope, clickId: string) => {
        callbacks[scope]?.get(clickId)?.()
    })
}

function strip(items: ClickableItem[], scope: MenuScope): Record<string, unknown>[] {
    return items.map(({ click, submenu, ...rest }) => {
        const out: Record<string, unknown> = { ...rest }
        if (typeof click === "function") {
            const clickId = `${scope}:${++nextClickId}`
            callbacks[scope].set(clickId, click)
            out.clickId = clickId
        }
        if (Array.isArray(submenu)) out.submenu = strip(submenu, scope)
        return out
    })
}

/** Returns an IPC-safe copy of `items` and registers its click callbacks for `scope`. */
export function serializeMenu(items: ClickableItem[] | undefined, scope: MenuScope): Record<string, unknown>[] | undefined {
    if (!items) return undefined
    callbacks[scope].clear()
    ensureMenuClickListener()
    return strip(items, scope)
}
