'use client'

import { useCallback } from "react"
import { getIpc } from "./desktop.js"

export type ClipboardType = 'selection' | 'clipboard'

export function useClipboard() {
    const readText = useCallback(async ({ type = 'clipboard' }: { type?: ClipboardType } = {}): Promise<string> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<string>('read-clipboard', type) : ''
    }, [])

    const writeText = useCallback(({ text, type = 'clipboard' }: { text: string, type?: ClipboardType }) => {
        getIpc()?.send('write-clipboard', { text, type })
    }, [])

    return { readText, writeText }
}
