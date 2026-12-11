'use client'

import { useEffect, useRef } from "react"
import { getIpc } from "./desktop.js"

/**
 * Receives deep links (`myapp://…`, see `protocols` in nextop.config.ts), including the one the
 * app was launched with. Each URL is delivered once.
 */
export function useDeepLink(callback: (url: string) => void) {
    const callbackRef = useRef(callback)
    callbackRef.current = callback

    useEffect(() => {
        const ipc = getIpc()
        if (!ipc) return

        const unsubscribe = ipc.on("deep-link:open", (url: string) => callbackRef.current(url))
        ipc.invoke<string[]>("deep-link:getPending")
            .then((urls) => { for (const url of urls ?? []) callbackRef.current(url) })
            .catch(() => {})
        return unsubscribe
    }, [])
}
