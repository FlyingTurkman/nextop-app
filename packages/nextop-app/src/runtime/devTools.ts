/**
 * The dev indicator's Tools tab (main process): processes, windows, store, console, deep links,
 * permissions. Only created under `nextop dev` with the indicator on. Electron-dependent; the
 * channel wiring lives in devIndicator.ts.
 */
import { app, BrowserWindow, webContents, type WebContents } from "electron"
import path from "path"
import { createJsonStore } from "../main/jsonStore.js"
import type { WindowRole } from "../main/capabilities.js"

export type DevDevToolsMode = "detach" | "right" | "bottom"

export type DevProcess = { pid: number | null, kind: string, detail: string, cpu: number, memoryMB: number }
export type DevWindow = {
    id: number
    title: string
    url: string
    role: string
    main: boolean
    focused: boolean
    visible: boolean
    devtools: boolean
}
export type DevConsoleEntry = {
    at: number
    level: "error" | "warning"
    /** Window title, or "Next server". */
    source: string
    windowId: number | null
    message: string
    location?: string
}
export type DevPermissionEntry = { at: number, permission: string, origin: string, granted: boolean, source: string }

function ring<T>(limit: number) {
    const items: T[] = []
    return {
        push(item: T) {
            items.push(item)
            if (items.length > limit) items.splice(0, items.length - limit)
        },
        /** Newest first. */
        list: () => [...items].reverse(),
        clear: () => { items.length = 0 },
        count: (predicate: (item: T) => boolean) => items.filter(predicate).length,
    }
}

const STORE_KEY_ERROR = "Store keys must be non-empty strings."
const assertKey = (key: unknown): string => {
    if (typeof key !== "string" || key.length === 0 || key === "__proto__") throw new Error(STORE_KEY_ERROR)
    return key
}

export type DevToolsOptions = {
    userData: string
    protocols: string[]
    /** Delivers a URL as if the OS had opened it (deep-link queue → useDeepLink). */
    openDeepLink: (url: string) => void
    mainWindow: () => BrowserWindow | null
    roleOf: () => ((contents: WebContents) => WindowRole) | null
    /** CPU / memory reported by the Next server process itself. */
    serverStats: () => Promise<{ pid: number, rssKB: number, cpu: number } | null>
    /** The server's utility-process service name (its own row comes from serverStats instead). */
    serverServiceName: string
}

export function createDevTools(options: DevToolsOptions) {
    const consoleLog = ring<DevConsoleEntry>(300)
    const permissionLog = ring<DevPermissionEntry>(100)
    let consoleErrorsTotal = 0

    const describe = (contents: WebContents) => {
        const window = BrowserWindow.fromWebContents(contents)
        return window && !window.isDestroyed() ? window.getTitle() || contents.getURL() : contents.getURL()
    }

    // ── Console: warnings and errors of every window, plus the server's stderr ────────────────
    const watched = new WeakSet<WebContents>()
    const watch = (contents: WebContents) => {
        if (watched.has(contents)) return
        watched.add(contents)
        // One declared parameter: Electron ≥ 35 passes the legacy positional arguments (and prints a
        // deprecation warning) only to listeners that declare more. Older versions still pass them,
        // so they are read from `arguments`.
        contents.on("console-message", function (event: any) {
            const [, legacyLevel, legacyMessage, legacyLine, legacySource] = arguments as unknown as [unknown, number?, string?, number?, string?]
            const level = event?.level ?? ["verbose", "info", "warning", "error"][legacyLevel ?? 1]
            if (level !== "warning" && level !== "error") return
            const url = contents.getURL()
            if (url.startsWith("devtools://")) return
            const message = String(event?.message ?? legacyMessage ?? "")
            const line = event?.lineNumber ?? legacyLine
            const sourceId = event?.sourceId ?? legacySource
            if (level === "error") consoleErrorsTotal++
            consoleLog.push({
                at: Date.now(), level, source: describe(contents), windowId: contents.id,
                message: message.slice(0, 4000),
                ...(sourceId ? { location: `${sourceId}${line ? `:${line}` : ""}` } : {}),
            })
        })
    }
    for (const contents of webContents.getAllWebContents()) watch(contents)
    app.on("web-contents-created", (_event, contents) => watch(contents))

    /**
     * A line the Next server wrote to stderr. Next also uses stderr for notices, and one message
     * spans several lines (a warning's explanation, a stack trace): lines arriving right after an
     * entry are appended to it. Only lines that look like errors count as errors (badge).
     */
    let lastServerEntry: DevConsoleEntry | null = null
    let lastServerLineAt = 0
    const serverLine = (line: string) => {
        const raw = line.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
        const text = raw.trim()
        const now = Date.now()
        if (!text) return
        // Progress / success notices (✓ Compiled, ○ …, ▲ Next.js) aren't problems.
        if (/^[✓○▲●ƒ]/.test(text)) { lastServerEntry = null; return }
        const continuation = lastServerEntry && now - lastServerLineAt < 150 && !/^(⚠|⨯|✖)/.test(text)
        lastServerLineAt = now
        if (continuation && lastServerEntry) {
            if (lastServerEntry.message.length < 4000) lastServerEntry.message = `${lastServerEntry.message}\n${raw.trimEnd()}`.slice(0, 4000)
            return
        }
        const isError = /^(⨯|✖)/.test(text) || /\b[A-Z]?\w*Error\b[:\]]|^error\b/i.test(text)
        const level = isError ? "error" : "warning"
        if (isError) consoleErrorsTotal++
        lastServerEntry = { at: now, level, source: "Next server", windowId: null, message: text.slice(0, 4000) }
        consoleLog.push(lastServerEntry)
    }

    // ── Processes ─────────────────────────────────────────────────────────────────────────────
    const processes = async (): Promise<DevProcess[]> => {
        const byPid = new Map<number, WebContents[]>()
        for (const contents of webContents.getAllWebContents()) {
            if (contents.isDestroyed()) continue
            const pid = contents.getOSProcessId()
            byPid.set(pid, [...(byPid.get(pid) ?? []), contents])
        }
        const rows: DevProcess[] = []
        for (const metric of app.getAppMetrics()) {
            if (metric.serviceName === options.serverServiceName) continue
            const contents = byPid.get(metric.pid) ?? []
            const kind = metric.type === "Browser" ? "Main" : metric.type === "Tab" ? (contents.some((c) => c.getURL().startsWith("devtools://")) ? "DevTools" : "Window") : metric.type
            const detail = metric.type === "Tab"
                ? contents.map((c) => c.getURL().startsWith("devtools://") ? "DevTools" : describe(c)).join(", ")
                : metric.serviceName ?? metric.name ?? ""
            rows.push({ pid: metric.pid, kind, detail, cpu: Math.round(metric.cpu.percentCPUUsage * 10) / 10, memoryMB: Math.round(metric.memory.workingSetSize / 102.4) / 10 })
        }
        const server = await options.serverStats().catch(() => null)
        if (server) rows.push({ pid: server.pid, kind: "Next server", detail: "Next.js (without its Turbopack workers)", cpu: server.cpu, memoryMB: Math.round(server.rssKB / 102.4) / 10 })
        return rows
    }

    // ── Windows ───────────────────────────────────────────────────────────────────────────────
    const windows = (): DevWindow[] => {
        const main = options.mainWindow()
        const roleOf = options.roleOf()
        return BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => {
            const url = w.webContents.getURL()
            return {
                id: w.webContents.id,
                title: w.getTitle(),
                url,
                role: url.startsWith("data:") ? "splash" : roleOf ? roleOf(w.webContents) : w === main ? "main" : "internal",
                main: w === main,
                focused: w.isFocused(),
                visible: w.isVisible(),
                devtools: w.webContents.isDevToolsOpened(),
            }
        })
    }

    const windowAction = (id: unknown, action: unknown, devtoolsMode: DevDevToolsMode) => {
        const contents = typeof id === "number" ? webContents.fromId(id) : undefined
        const window = contents && !contents.isDestroyed() ? BrowserWindow.fromWebContents(contents) : null
        if (!contents || !window || window.isDestroyed()) throw new Error("That window is gone.")
        switch (action) {
            case "focus":
                if (window.isMinimized()) window.restore()
                window.show()
                window.focus()
                return
            case "reload":
                contents.reload()
                return
            case "devtools":
                toggleDevTools(contents, devtoolsMode)
                return
            case "close":
                if (window === options.mainWindow()) throw new Error("The main window can't be closed from here (that quits the app).")
                window.close()
                return
            default:
                throw new Error(`Unknown window action "${String(action)}".`)
        }
    }

    // ── Store (useStore / useSecureStore files in userData) ───────────────────────────────────
    const plainStore = createJsonStore(path.join(options.userData, "nextop-store.json"))
    const secureStore = createJsonStore<string>(path.join(options.userData, "nextop-secure-store.json"))

    const store = {
        async list() {
            const [plain, secure] = await Promise.all([plainStore.all(), secureStore.all()])
            return {
                file: path.join(options.userData, "nextop-store.json"),
                entries: Object.entries(plain).map(([key, value]) => ({ key, value: JSON.stringify(value, null, 2) ?? "null" })),
                // Encrypted values stay hidden: keys only.
                secureKeys: Object.keys(secure),
            }
        },
        async set(key: unknown, json: unknown) {
            if (typeof json !== "string") throw new Error("The value must be JSON text.")
            let value: unknown
            try { value = JSON.parse(json) } catch (error) { throw new Error(`Invalid JSON: ${(error as Error).message}`) }
            await plainStore.set(assertKey(key), value)
        },
        async remove(kind: unknown, key: unknown) {
            await (kind === "secure" ? secureStore : plainStore).remove(assertKey(key))
        },
        async clear(kind: unknown) {
            await (kind === "secure" ? secureStore : plainStore).clear()
        },
    }

    // ── Deep links ────────────────────────────────────────────────────────────────────────────
    const openDeepLink = (url: unknown) => {
        if (typeof url !== "string") throw new Error("Enter a URL.")
        let scheme: string
        try { scheme = new URL(url).protocol.replace(/:$/, "") } catch { throw new Error("Not a valid URL.") }
        if (!options.protocols.includes(scheme)) {
            throw new Error(options.protocols.length
                ? `"${scheme}://" isn't one of the app's protocols (${options.protocols.map((p) => `${p}://`).join(", ")}).`
                : "The app has no protocols. Add e.g. protocols: [\"myapp\"] to nextop.config.ts.")
        }
        options.openDeepLink(url)
    }

    return {
        processes,
        windows,
        windowAction,
        store,
        console: {
            list: () => consoleLog.list(),
            clear: () => consoleLog.clear(),
            /** Errors seen since launch (the badge counts the new ones). */
            errorsTotal: () => consoleErrorsTotal,
        },
        serverLine,
        permissions: {
            record: (request: { permission: string, origin: string, granted: boolean, sender: WebContents }) =>
                permissionLog.push({ at: Date.now(), permission: request.permission, origin: request.origin, granted: request.granted, source: describe(request.sender) }),
            list: () => permissionLog.list(),
            clear: () => permissionLog.clear(),
        },
        protocols: () => [...options.protocols],
        openDeepLink,
    }
}
export type DevTools = ReturnType<typeof createDevTools>

/** Opens (or closes, if open) DevTools for `contents` in the chosen dock mode. */
export function toggleDevTools(contents: WebContents, mode: DevDevToolsMode) {
    if (contents.isDevToolsOpened()) contents.closeDevTools()
    else contents.openDevTools({ mode })
}
