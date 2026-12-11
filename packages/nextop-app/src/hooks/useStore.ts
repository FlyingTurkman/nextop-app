'use client'

import { useCallback } from "react"
import { getIpc } from "./desktop.js"

/**
 * Unencrypted, JSON-persisted key/value storage (electron-store-like) for settings/preferences.
 * Writes are serialized and atomic in the main process. For secrets, use useSecureStore instead.
 */
export function useStore<T = unknown>() {
    const getItem = useCallback(async (key: string): Promise<T | null> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<T | null>('store:get', key) : null
    }, [])

    const setItem = useCallback(async (key: string, value: T): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('store:set', key, value) : false
    }, [])

    const removeItem = useCallback(async (key: string): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('store:remove', key) : false
    }, [])

    const hasItem = useCallback(async (key: string): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('store:has', key) : false
    }, [])

    const clear = useCallback(async (): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('store:clear') : false
    }, [])

    return { getItem, setItem, removeItem, hasItem, clear }
}
