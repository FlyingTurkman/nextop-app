'use client'

import { useEffect, useRef, useState } from "react"
import { getIpc } from "./desktop.js"

/**
 * Registers a system-wide keyboard shortcut (works even when the app isn't focused).
 * Pass `null` as `accelerator` to skip registering (e.g. while a setting loads).
 */
export function useGlobalShortcut(accelerator: string | null, callback: () => void) {
    const [isRegistered, setIsRegistered] = useState(false)
    const callbackRef = useRef(callback)
    callbackRef.current = callback

    useEffect(() => {
        const ipc = getIpc()
        if (!ipc || !accelerator) return

        let cancelled = false

        ipc.invoke<boolean>('global-shortcut:register', accelerator)
            .then((ok) => { if (!cancelled) setIsRegistered(ok) })
            .catch(() => { if (!cancelled) setIsRegistered(false) })

        const unsubscribe = ipc.on('global-shortcut:triggered', (fired: string) => {
            if (fired === accelerator) callbackRef.current()
        })

        return () => {
            cancelled = true
            unsubscribe()
            ipc.send('global-shortcut:unregister', accelerator)
            setIsRegistered(false)
        }
    }, [accelerator])

    return { isRegistered }
}
