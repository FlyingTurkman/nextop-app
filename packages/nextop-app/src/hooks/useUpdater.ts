'use client'

import { useCallback, useEffect, useState } from "react"
import { getIpc } from "./desktop.js"

export type UpdaterStatus = "idle" | "disabled" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error"

export type UpdaterState = {
    status: UpdaterStatus
    version?: string
    percent?: number
    error?: string
}

/** Auto-update state (needs `autoUpdate` in nextop.config.ts and electron-updater installed). */
export function useUpdater() {
    const [state, setState] = useState<UpdaterState>({ status: "disabled" })

    useEffect(() => {
        const ipc = getIpc()
        if (!ipc) return
        ipc.invoke<UpdaterState>("updater:getState").then(setState).catch(() => {})
        return ipc.on("updater:event", (next: UpdaterState) => setState(next))
    }, [])

    const check = useCallback(async () => {
        const ipc = getIpc()
        if (ipc) setState(await ipc.invoke<UpdaterState>("updater:check"))
    }, [])

    /** Quits and installs a downloaded update. Returns false if none is ready. */
    const install = useCallback(async () => {
        const ipc = getIpc()
        return ipc ? await ipc.invoke<boolean>("updater:install") : false
    }, [])

    return { ...state, check, install }
}
