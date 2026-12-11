'use client'

import { useCallback, useEffect, useState } from "react"
import { getDesktop } from "./desktop.js"

export function useWindow() {
    const [isMaximized, setIsMaximized] = useState<boolean>(false)
    const [isAvailable, setIsAvailable] = useState<boolean>(false)

    useEffect(() => {
        const win = getDesktop()?.window
        if (win) {
            setIsAvailable(true)
            win.isMaximized().then(setIsMaximized)
        }
    }, [])

    const minimize = useCallback(() => {
        getDesktop()?.window?.minimize()
    }, [])

    const maximize = useCallback(async () => {
        const win = getDesktop()?.window
        if (!win) return
        await win.maximize()
        setIsMaximized(await win.isMaximized())
    }, [])

    const close = useCallback(() => {
        getDesktop()?.window?.close()
    }, [])

    return { minimize, maximize, close, isMaximized, isAvailable }
}
