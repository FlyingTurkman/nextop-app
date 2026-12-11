'use client'

import { useCallback } from "react"
import { getIpc } from "./desktop.js"

export type ShellResult = {
    success: boolean
    stdout: string
    stderr: string
    error: string | null
}

export function useShell() {
    const execute = useCallback(async (command: string, args: string[] = []): Promise<ShellResult> => {
        const ipc = getIpc()
        if (ipc) {
            return await ipc.invoke<ShellResult>('shell-execute', { command, args })
        }
        return { success: false, stdout: '', stderr: '', error: 'NextOP: Desktop API not found.' }
    }, [])

    return { execute }
}
