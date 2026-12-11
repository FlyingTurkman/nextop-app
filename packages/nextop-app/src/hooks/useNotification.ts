'use client'

import { useCallback } from "react"
import { getIpc } from "./desktop.js"

export type NextopNotificationOptions = {
    title: string
    body: string
}

export function useNotification() {
    const showNotification = useCallback((options: NextopNotificationOptions) => {
        const ipc = getIpc()
        if (ipc) {
            ipc.send('show-notification', options)
        } else {
            console.warn('NextOP: Desktop API not found.')
        }
    }, [])

    return { showNotification }
}
