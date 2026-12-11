'use client'

import { useCallback } from "react"
import { getIpc } from "./desktop.js"

export type NextopDialogFilter = { name: string; extensions: string[] }

export type NextopOpenDialogProperty =
    | 'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles'
    | 'createDirectory' | 'promptToCreate' | 'noResolveAliases'
    | 'treatPackageAsDirectory' | 'dontAddToRecent'

export type NextopOpenDialogOptions = {
    title?: string
    defaultPath?: string
    filters?: NextopDialogFilter[]
    properties?: NextopOpenDialogProperty[]
}

export type NextopSaveDialogOptions = {
    title?: string
    defaultPath?: string
    filters?: NextopDialogFilter[]
}

/** Native open/save dialogs. Picked paths still go through useFs's own security mode when read/written. */
export function useDialog() {
    const showOpenDialog = useCallback(async (options?: NextopOpenDialogOptions): Promise<string[] | null> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<string[] | null>('dialog:showOpenDialog', options) : null
    }, [])

    const showSaveDialog = useCallback(async (options?: NextopSaveDialogOptions): Promise<string | null> => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<string | null>('dialog:showSaveDialog', options) : null
    }, [])

    return { showOpenDialog, showSaveDialog }
}
