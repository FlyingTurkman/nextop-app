/**
 * NextOP's built-in preload (used by createApp for every window). Compiled separately to CommonJS
 * (tsconfig.preload.json) because sandboxed preloads cannot be ES modules.
 *
 * Exposes `window.desktop` and `window.nextop`. The generic IPC bridge only forwards allowlisted
 * framework channels and user channels prefixed with "app:". The main process re-checks every
 * message (origin + capability), so this allowlist is defence in depth, not the only gate.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"

const INVOKE_CHANNELS = [
    "window:minimize", "window:maximize", "window:close", "window:isMaximized",
    "fs:readFile", "fs:writeFile",
    "shell-execute",
    "read-clipboard",
    "secure-store:isAvailable", "secure-store:set", "secure-store:get", "secure-store:remove",
    "secure-store:has", "secure-store:clear",
    "dialog:showOpenDialog", "dialog:showSaveDialog",
    "tray:create",
    "global-shortcut:register",
    "store:get", "store:set", "store:remove", "store:has", "store:clear",
    "nextop:command",
    "deep-link:getPending",
    "updater:check", "updater:install", "updater:getState",
]

const SEND_CHANNELS = [
    "set-menu", "open-external", "show-notification", "write-clipboard", "open-internal-window",
    "tray:destroy", "tray:setToolTip", "tray:setMenu",
    "global-shortcut:unregister",
]

const RECEIVE_CHANNELS = [
    "menu:click", "tray:click", "global-shortcut:triggered",
    "nextop:command-event", "deep-link:open", "updater:event",
]

const USER_CHANNEL_PREFIX = "app:"

function isAllowed(channel: unknown, allowlist: string[]): channel is string {
    return typeof channel === "string" && (allowlist.includes(channel) || channel.startsWith(USER_CHANNEL_PREFIX))
}

contextBridge.exposeInMainWorld("desktop", {
    window: {
        minimize: () => ipcRenderer.invoke("window:minimize"),
        maximize: () => ipcRenderer.invoke("window:maximize"),
        close: () => ipcRenderer.invoke("window:close"),
        isMaximized: () => ipcRenderer.invoke("window:isMaximized"),
    },
    fs: {
        readFile: (filePath: string) => ipcRenderer.invoke("fs:readFile", filePath),
        writeFile: (filePath: string, content: string) => ipcRenderer.invoke("fs:writeFile", filePath, content),
    },
    menu: {
        setMenu: (template: unknown[]) => ipcRenderer.send("set-menu", template),
    },
    ipcRenderer: {
        send: (channel: string, ...data: unknown[]) => {
            if (!isAllowed(channel, SEND_CHANNELS)) {
                console.error(`NextOP: "${String(channel)}" is not an allowed send channel.`)
                return
            }
            ipcRenderer.send(channel, ...data)
        },
        on: (channel: string, func: (...args: unknown[]) => void) => {
            if (!isAllowed(channel, RECEIVE_CHANNELS)) {
                console.error(`NextOP: "${String(channel)}" is not an allowed listen (on) channel.`)
                return () => {}
            }
            const listener = (_event: IpcRendererEvent, ...args: unknown[]) => func(...args)
            ipcRenderer.on(channel, listener)
            return () => { ipcRenderer.removeListener(channel, listener) }
        },
        invoke: (channel: string, ...args: unknown[]) => {
            if (!isAllowed(channel, INVOKE_CHANNELS)) {
                return Promise.reject(new Error(`NextOP: "${String(channel)}" is not an allowed invoke channel.`))
            }
            return ipcRenderer.invoke(channel, ...args)
        },
    },
})

contextBridge.exposeInMainWorld("nextop", {
    openExternal: (url: string) => ipcRenderer.send("open-external", url),
})
