/**
 * Auto-update through electron-updater (an optional dependency of the app). Only active in
 * packaged builds. Renderer side: useUpdater() (channels updater:*).
 */
import { app, BrowserWindow } from "electron"
import { createRequire } from "module"
import path from "path"
import type { AutoUpdateConfig } from "../config/index.js"
import type { NextOPExtensionApi } from "../main/index.js"

export type UpdaterStatus = "idle" | "disabled" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error"

export type UpdaterState = {
    status: UpdaterStatus
    version?: string
    percent?: number
    error?: string
}

export function createUpdater(config: AutoUpdateConfig | null) {
    let state: UpdaterState = { status: config ? "idle" : "disabled" }
    let autoUpdater: any = null

    const broadcast = () => {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send("updater:event", state)
        }
    }
    const setState = (next: UpdaterState) => { state = next; broadcast() }

    if (config && app.isPackaged) {
        try {
            // Resolve from the app (electron-updater is the app's dependency, not the framework's).
            const requireFromApp = createRequire(path.join(app.getAppPath(), "package.json"))
            autoUpdater = requireFromApp("electron-updater").autoUpdater
        } catch {
            console.warn('NextOP: autoUpdate is enabled but "electron-updater" is not installed (npm i electron-updater).')
            state = { status: "disabled" }
        }
    } else if (config) {
        state = { status: "disabled", error: "Auto-update only runs in packaged builds." }
    }

    if (autoUpdater) {
        autoUpdater.autoDownload = config?.autoDownload ?? true
        if (config?.channel) autoUpdater.channel = config.channel
        autoUpdater.on("checking-for-update", () => setState({ status: "checking" }))
        autoUpdater.on("update-available", (info: any) => setState({ status: "available", version: info?.version }))
        autoUpdater.on("update-not-available", () => setState({ status: "not-available" }))
        autoUpdater.on("download-progress", (p: any) => setState({ status: "downloading", version: state.version, percent: p?.percent }))
        autoUpdater.on("update-downloaded", (info: any) => setState({ status: "downloaded", version: info?.version }))
        autoUpdater.on("error", (error: Error) => setState({ status: "error", error: error?.message ?? String(error) }))
    }

    return {
        register(api: NextOPExtensionApi) {
            api.handle("updater:getState", () => state)
            api.handle("updater:check", async () => {
                if (!autoUpdater) return state
                await autoUpdater.checkForUpdates()
                return state
            })
            api.handle("updater:install", () => {
                if (autoUpdater && state.status === "downloaded") {
                    setImmediate(() => autoUpdater.quitAndInstall())
                    return true
                }
                return false
            })
        },
        checkOnStartup() {
            if (autoUpdater && (config?.checkOnStartup ?? true)) {
                setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 5000)
            }
        },
    }
}
