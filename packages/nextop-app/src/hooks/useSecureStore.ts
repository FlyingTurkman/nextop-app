'use client'

import { useCallback } from "react"
import { getIpc } from "./desktop.js"

/**
 * Stores sensitive values like tokens/secrets encrypted with Electron's safeStorage (OS keychain).
 * - Never writes plaintext; if encryption is unavailable, `setItem` rejects.
 * - Does not solve "embedding a central DB master credential" (unsolvable in general); it protects
 *   per-user tokens / local secrets at rest on disk.
 * - Gracefully no-ops when window.desktop is absent (web).
 */
export function useSecureStore() {
    const isAvailable = useCallback(async (): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('secure-store:isAvailable') : false
    }, [])

    const setItem = useCallback(async (key: string, value: string): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('secure-store:set', key, value) : false
    }, [])

    const getItem = useCallback(async (key: string): Promise<string | null> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<string | null>('secure-store:get', key) : null
    }, [])

    const removeItem = useCallback(async (key: string): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('secure-store:remove', key) : false
    }, [])

    const hasItem = useCallback(async (key: string): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('secure-store:has', key) : false
    }, [])

    const clear = useCallback(async (): Promise<boolean> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>('secure-store:clear') : false
    }, [])

    return { isAvailable, setItem, getItem, removeItem, hasItem, clear }
}
