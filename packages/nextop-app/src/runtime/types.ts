import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron"
import type { NextOPExtensionApi } from "../main/index.js"
import type { NextOPConfig } from "../config/index.js"

/** Handed to `onReady` and plugin `setup`. */
export type RuntimeContext = {
    config: NextOPConfig
    /** The app's current origin, e.g. http://127.0.0.1:3000 (changes if the server restarts on another port). */
    readonly appOrigin: string
    readonly mainWindow: BrowserWindow
    /** true while running from `nextop dev`. */
    dev: boolean
    /** Opens a path of the app (e.g. "/settings") in a new secure internal window. */
    openWindow: (path: string, options?: Omit<BrowserWindowConstructorOptions, "webPreferences">) => BrowserWindow
    /**
     * Registers extra IPC channels with NextOP's origin + capability checks. Use the "app:" prefix.
     * Re-applied automatically when the runtime re-registers (e.g. after a server restart).
     */
    extendIpc: (register: (api: NextOPExtensionApi) => void) => void
}
