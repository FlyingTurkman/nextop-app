'use client'

import { useCallback, useEffect, useRef } from "react"
import { getIpc, serializeMenu } from "./desktop.js"
import type { NextopAppMenuItem } from "./useMenu.js"

export type UseTrayOptions = {
    tooltip?: string
    /** Context menu. `click` handlers work (they are routed back over IPC by id). */
    menu?: NextopAppMenuItem[]
    /** Tray icon path. Defaults to the `icon` passed to registerNextOP. */
    icon?: string
}

/** System tray icon + context menu. Electron only supports one tray icon per app. */
export function useTray(options: UseTrayOptions = {}) {
    const createdRef = useRef(false)

    useEffect(() => {
        const ipc = getIpc()
        if (!ipc || createdRef.current) return
        createdRef.current = true

        ipc.invoke('tray:create', {
            tooltip: options.tooltip,
            menuTemplate: serializeMenu(options.menu, 'tray'),
            icon: options.icon,
        }).catch((error) => console.error(error))

        return () => {
            ipc.send('tray:destroy')
            createdRef.current = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const setToolTip = useCallback((tooltip: string) => {
        getIpc()?.send('tray:setToolTip', tooltip)
    }, [])

    const setMenu = useCallback((menu: NextopAppMenuItem[]) => {
        getIpc()?.send('tray:setMenu', serializeMenu(menu, 'tray'))
    }, [])

    const onClick = useCallback((callback: () => void): (() => void) => {
        const ipc = getIpc()
        return ipc ? ipc.on('tray:click', callback) : () => {}
    }, [])

    return { setToolTip, setMenu, onClick }
}
