/**
 * Shape of the APIs the NextOP preload exposes on `window`. Importing anything from `nextop-app`
 * brings these global typings into scope.
 */

export type NextopIpcRenderer = {
    send: (channel: string, ...args: unknown[]) => void
    invoke: <T = any>(channel: string, ...args: unknown[]) => Promise<T>
    /** Subscribes to a main → renderer channel; returns an unsubscribe function. */
    on: (channel: string, listener: (...args: any[]) => void) => () => void
}

export type NextopDesktopApi = {
    fs?: {
        readFile: (filePath: string) => Promise<string>
        writeFile: (filePath: string, content: string) => Promise<boolean>
    }
    window?: {
        minimize: () => Promise<void>
        maximize: () => Promise<void>
        close: () => Promise<void>
        isMaximized: () => Promise<boolean>
    }
    menu?: {
        setMenu: (template: unknown[]) => void
    }
    ipcRenderer?: NextopIpcRenderer
}

export type NextopBridge = {
    openExternal: (url: string) => void
}

declare global {
    interface Window {
        /** Present only inside a NextOP (Electron) window; undefined on the web. */
        desktop?: NextopDesktopApi
        nextop?: NextopBridge
    }
}
