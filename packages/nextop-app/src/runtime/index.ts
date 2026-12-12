/**
 * NextOP runtime: the whole Electron layer, driven by `nextop.config.ts`.
 *
 * ```ts
 * // electron/main.ts
 * import { createApp } from 'nextop-app/runtime'
 * import config from '../nextop.config'
 * createApp(config)
 * ```
 *
 * Responsibilities: single-instance lock, deep links, splash, main window (with remembered
 * state), the Next server in a utility process (restarted on crash), the per-launch server token,
 * registerNextOP with the configured security, commands, plugins, auto-update.
 */
import {
    app, BrowserWindow, Notification, clipboard, dialog, screen, utilityProcess,
    type BrowserWindowConstructorOptions, type UtilityProcess,
} from "electron"
import { randomBytes } from "crypto"
import path from "path"
import { fileURLToPath } from "url"
import { registerNextOP, type NextOPExtensionApi, type NextOPHandle } from "../main/index.js"
import { isCapabilityAllowed, type Capability, type CapabilityConfig, type WindowRole } from "../main/capabilities.js"
import { mergeCommandRegistries, runCommand, type CommandRegistry } from "../commands/index.js"
import type { NextOPConfig, AutoUpdateConfig } from "../config/index.js"
import type { RuntimeContext } from "./types.js"
import { readWindowState, trackWindowState } from "./windowState.js"
import { createSplashWindow } from "./splash.js"
import { createUpdater } from "./updater.js"
import { createDeepLinkQueue, extractDeepLinks } from "./deepLink.js"

export type { RuntimeContext } from "./types.js"
export type { NextOPConfig } from "../config/index.js"

const here = path.dirname(fileURLToPath(import.meta.url))
/** The framework's own preload (compiled to CommonJS). */
export const NEXTOP_PRELOAD_PATH = path.join(here, "..", "preload", "index.js")
const SERVER_PROCESS_PATH = path.join(here, "serverProcess.js")

const ELECTRON_PATH_NAMES = new Set([
    "home", "appData", "userData", "sessionData", "temp", "desktop", "documents", "downloads",
    "music", "pictures", "videos", "logs",
])

/** "userData" → app.getPath("userData"); anything else is resolved as a path. */
function resolveRoot(root: string, projectDir: string): string {
    return ELECTRON_PATH_NAMES.has(root) ? app.getPath(root as any) : path.resolve(projectDir, root)
}

function log(message: string) {
    console.log(`\x1b[36m[nextop]\x1b[0m ${message}`)
}

/** Prefixes every line of a child stream so main and server logs are distinguishable in one terminal. */
function pipeWithPrefix(stream: NodeJS.ReadableStream | null, prefix: string, target: NodeJS.WriteStream) {
    if (!stream) return
    let buffer = ""
    stream.on("data", (chunk: Buffer) => {
        buffer += chunk.toString()
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ""
        for (const line of lines) target.write(`${prefix} ${line}\n`)
    })
    stream.on("end", () => { if (buffer) target.write(`${prefix} ${buffer}\n`) })
}

type ServerHandle = { process: UtilityProcess, port: number, standalone: boolean }

/** Capability each server RPC method needs when it runs on behalf of a window (serverCallerRole: 'inherit'). */
const SERVER_METHOD_CAPABILITIES: Record<string, Capability | null> = {
    "app.getVersion": null,
    "app.getPath": null,
    "clipboard.readText": "clipboard",
    "clipboard.writeText": "clipboard",
    "notification.show": "notification",
    "dialog.showOpenDialog": "dialog",
    "dialog.showSaveDialog": "dialog",
    "dialog.showMessageBox": "dialog",
    "shell.openExternal": "external",
    "window.focusMain": "window",
    "command": "commands",
}


export function createApp(config: NextOPConfig): void {
    const dev = !app.isPackaged && process.env.NEXTOP_ENV !== "production"
    const projectDir = app.isPackaged ? app.getAppPath() : process.cwd()
    const appName = config.appName ?? app.getName()
    const protocols = config.protocols ?? []
    const icon = config.icon ? path.resolve(projectDir, config.icon) : undefined
    const serverToken = randomBytes(32).toString("hex")
    // Signs the x-nextop-role header so the server knows which window sent a request.
    const roleKey = randomBytes(32).toString("hex")
    const serverCallerRole = config.security?.serverCallerRole ?? "inherit"

    // ── Single instance ────────────────────────────────────────────────────────────────────────
    if ((config.singleInstance ?? true) && !app.requestSingleInstanceLock()) {
        app.quit()
        return
    }

    // ── Commands & plugins ─────────────────────────────────────────────────────────────────────
    const plugins = config.plugins ?? []
    const commands: CommandRegistry = mergeCommandRegistries(config.commands, ...plugins.map((p) => p.commands))
    const capabilityConfig: CapabilityConfig = config.security?.capabilities ?? {}

    for (const plugin of plugins) {
        for (const [role, required] of Object.entries(plugin.requires ?? {}) as Array<[WindowRole, string[]]>) {
            const missing = required.filter((cap) => !isCapabilityAllowed(capabilityConfig, role, cap as any))
            if (missing.length) {
                console.warn(`NextOP: Plugin "${plugin.name}" needs ${missing.map((m) => `"${m}"`).join(", ")} for the ${role} window. ` +
                    `Grant it in security.capabilities.${role} or the related commands will be rejected.`)
            }
        }
    }

    // ── Deep links ─────────────────────────────────────────────────────────────────────────────
    let mainWindow: BrowserWindow | null = null
    const deepLinks = createDeepLinkQueue((url) => {
        if (!mainWindow || mainWindow.isDestroyed()) return false
        mainWindow.webContents.send("deep-link:open", url)
        return true
    })
    const focusMain = () => {
        if (!mainWindow || mainWindow.isDestroyed()) return
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
    }

    for (const protocol of protocols) {
        // In dev the app is launched as `electron .`, so the path to the app must be registered too.
        const ok = process.defaultApp && process.argv[1]
            ? app.setAsDefaultProtocolClient(protocol, process.execPath, [path.resolve(process.argv[1])])
            : app.setAsDefaultProtocolClient(protocol)
        if (!ok) console.warn(`NextOP: Could not register the "${protocol}://" protocol handler.`)
    }
    for (const url of extractDeepLinks(process.argv, protocols)) deepLinks.push(url)

    app.on("second-instance", (_event, argv) => {
        focusMain()
        for (const url of extractDeepLinks(argv, protocols)) deepLinks.push(url)
    })
    app.on("open-url", (event, url) => {
        event.preventDefault()
        deepLinks.push(url)
        focusMain()
    })

    // ── Auto update ────────────────────────────────────────────────────────────────────────────
    const autoUpdateConfig: AutoUpdateConfig | null =
        config.autoUpdate === true ? {} : config.autoUpdate ? config.autoUpdate : null

    // ── Lifecycle ──────────────────────────────────────────────────────────────────────────────
    let quitting = false
    let server: ServerHandle | null = null
    let registration: NextOPHandle | null = null
    let appOrigin = ""
    const ipcExtensions: Array<(api: NextOPExtensionApi) => void> = []

    app.on("before-quit", () => {
        quitting = true
        server?.process.kill()
    })
    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") app.quit()
    })

    app.whenReady().then(async () => {
        const updater = createUpdater(autoUpdateConfig)
        const userData = app.getPath("userData")

        const splashSetting = config.splash ?? !dev
        const splash = splashSetting
            ? createSplashWindow(typeof splashSetting === "object" ? splashSetting : {}, appName, config.window?.backgroundColor, icon)
            : null

        // Main window: created hidden right away so its renderer boots while the server prepares.
        const windowConfig = config.window ?? {}
        const rememberState = windowConfig.rememberState ?? true
        const saved = rememberState ? readWindowState(userData, screen.getAllDisplays().map((d) => d.workArea)) : null

        const win = new BrowserWindow({
            width: saved?.width ?? windowConfig.width ?? 1200,
            height: saved?.height ?? windowConfig.height ?? 800,
            ...(saved ? { x: saved.x, y: saved.y } : {}),
            ...(windowConfig.minWidth ? { minWidth: windowConfig.minWidth } : {}),
            ...(windowConfig.minHeight ? { minHeight: windowConfig.minHeight } : {}),
            title: windowConfig.title ?? appName,
            backgroundColor: windowConfig.backgroundColor ?? "#0a0a0a",
            ...(windowConfig.frame === false ? { frame: false } : {}),
            ...(windowConfig.titleBarStyle ? { titleBarStyle: windowConfig.titleBarStyle } : {}),
            ...(windowConfig.autoHideMenuBar !== undefined ? { autoHideMenuBar: windowConfig.autoHideMenuBar } : {}),
            ...(icon ? { icon } : {}),
            show: false,
            webPreferences: {
                preload: NEXTOP_PRELOAD_PATH,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webviewTag: false,
            },
        })
        mainWindow = win
        if (saved?.isMaximized) win.maximize()
        if (rememberState) trackWindowState(win, userData)
        win.webContents.on("did-start-navigation", (details) => {
            if (details.isMainFrame && !details.isSameDocument) deepLinks.reset()
        })

        let shown = false
        const showMain = () => {
            if (shown || win.isDestroyed()) return
            shown = true
            splash?.destroy()
            win.show()
        }
        win.once("ready-to-show", showMain)

        // Security + IPC; re-run whenever the server (and possibly its port) changes.
        const register = () => {
            registration = registerNextOP(win, {
                appOrigin,
                serverToken,
                roleKey,
                preload: NEXTOP_PRELOAD_PATH,
                ...(icon ? { icon } : {}),
                ...(config.security?.externalProtocols ? { externalProtocols: config.security.externalProtocols } : {}),
                ...(config.security?.permissions ? { permissions: config.security.permissions } : {}),
                capabilities: capabilityConfig,
                commands,
                fs: {
                    mode: config.security?.fs?.mode ?? "allowed",
                    allowedRoots: (config.security?.fs?.allowedRoots ?? ["userData"]).map((r) => resolveRoot(r, projectDir)),
                },
                shell: {
                    mode: config.security?.shell?.mode ?? "none",
                    allowedCommands: config.security?.shell?.allowedCommands ?? [],
                    requireConsent: config.security?.shell?.requireConsent ?? true,
                },
                extend: (api) => {
                    api.handle("deep-link:getPending", () => deepLinks.takePending())
                    updater.register(api)
                    externalOpen = api.openExternal
                    for (const extension of ipcExtensions) extension(api)
                },
            })
        }
        let externalOpen: (url: unknown) => void = () => {}

        // ── Next server in a utility process ───────────────────────────────────────────────────
        const restartTimes: number[] = []

        const startServer = (preferredPort: number) => new Promise<ServerHandle>((resolve, reject) => {
            const child = utilityProcess.fork(SERVER_PROCESS_PATH, [], {
                // A packaged app lives in app.asar, which can't be a working directory.
                cwd: app.isPackaged ? path.dirname(app.getAppPath()) : projectDir,
                serviceName: `${appName} Next.js server`,
                stdio: "pipe",
                env: {
                    ...process.env,
                    NODE_ENV: dev ? "development" : "production",
                    NEXTOP_SERVER: "1",
                    NEXTOP_USER_DATA: userData,
                    // Read by nextop-app/proxy (security.csp).
                    NEXTOP_CSP: config.security?.csp === false ? "false" : JSON.stringify(config.security?.csp ?? {}),
                },
            })
            pipeWithPrefix(child.stdout, "\x1b[35m[next]\x1b[0m", process.stdout)
            pipeWithPrefix(child.stderr, "\x1b[35m[next]\x1b[0m", process.stderr)

            let settled = false
            child.on("message", (message: any) => {
                if (message?.type === "ready" && !settled) {
                    settled = true
                    resolve({ process: child, port: message.port, standalone: message.standalone === true })
                } else if (message?.type === "error" && !settled) {
                    settled = true
                    reject(new Error(message.message))
                } else if (message?.type === "rpc") {
                    handleServerRpc(child, message)
                }
            })
            child.on("exit", (code) => {
                if (!settled) {
                    settled = true
                    reject(new Error(`Next server process exited during startup (code ${code}).`))
                    return
                }
                if (!quitting && server?.process === child) onServerCrash(code)
            })
            child.postMessage({ type: "start", dir: projectDir, dev, token: serverToken, roleKey, preferredPort })
        })

        const onServerCrash = async (code: number | null) => {
            server = null
            const now = Date.now()
            while (restartTimes.length && now - restartTimes[0] > 60_000) restartTimes.shift()
            if ((config.next?.restartOnCrash ?? true) && restartTimes.length < 3) {
                restartTimes.push(now)
                log(`Next server exited (code ${code}). Restarting…`)
                try {
                    const previous = appOrigin
                    // Try the same port first so open windows keep their origin.
                    server = await startServer(Number(new URL(previous).port))
                    appOrigin = `http://127.0.0.1:${server.port}`
                    register()
                    for (const w of BrowserWindow.getAllWindows()) {
                        if (w.isDestroyed()) continue
                        const current = w.webContents.getURL()
                        const pathPart = current.startsWith(previous) ? current.slice(previous.length) : "/"
                        w.loadURL(appOrigin + (pathPart || "/"))
                    }
                } catch (error) {
                    showFatal(error)
                }
            } else {
                showFatal(new Error(`The Next server stopped (code ${code}) and was restarted too often.`))
            }
        }

        const showFatal = (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error)
            console.error(`NextOP: ${message}`)
            splash?.destroy()
            dialog.showErrorBox(`${appName} could not start`, message)
            app.quit()
        }

        // RPC from the Next server (nextop-app/server). The server is the app's own code and only
        // reachable with the per-launch token; during a request it acts for the window that sent it.
        const handleServerRpc = async (child: UtilityProcess, message: { id: number, method: string, args: unknown[], role?: unknown }) => {
            const reply = (payload: { ok: boolean, value?: unknown, error?: string }) =>
                child.postMessage({ type: "rpc-result", id: message.id, ...payload })
            try {
                const args = Array.isArray(message.args) ? message.args : []
                const value = await serverRpcMethods(message.method, args, typeof message.role === "string" ? message.role : null)
                reply({ ok: true, value })
            } catch (error) {
                reply({ ok: false, error: error instanceof Error ? error.message : String(error) })
            }
        }

        /**
         * Capability check for a server call made during a request from `role`. null = no request
         * (startup code, instrumentation) → trusted. Unknown roles get nothing.
         */
        const serverCallAllowed = (role: string | null, capability: Capability) => {
            if (serverCallerRole === "trusted" || role === null) return true
            if (role !== "main" && role !== "internal") return false
            return isCapabilityAllowed(capabilityConfig, role, capability)
        }

        const serverRpcMethods = async (method: string, args: unknown[], role: string | null): Promise<unknown> => {
            const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
            const required = SERVER_METHOD_CAPABILITIES[method]
            if (required === undefined) throw new Error(`Unknown NextOP server method "${method}".`)
            if (required && !serverCallAllowed(role, required)) {
                throw new Error(`NextOP: Rejected "${method}" from a Server Action — the ${role} window lacks the "${required}" capability.`)
            }
            switch (method) {
                case "app.getVersion": return app.getVersion()
                case "app.getPath": {
                    if (typeof args[0] !== "string" || !ELECTRON_PATH_NAMES.has(args[0])) throw new Error("Invalid path name.")
                    return app.getPath(args[0] as any)
                }
                case "clipboard.readText": return clipboard.readText()
                case "clipboard.writeText": clipboard.writeText(String(args[0] ?? "")); return
                case "notification.show": {
                    const opts = (args[0] ?? {}) as { title?: unknown, body?: unknown }
                    if (Notification.isSupported()) new Notification({ title: String(opts.title ?? ""), body: String(opts.body ?? "") }).show()
                    return
                }
                case "dialog.showOpenDialog": {
                    const result = parent ? await dialog.showOpenDialog(parent, (args[0] ?? {}) as any) : await dialog.showOpenDialog((args[0] ?? {}) as any)
                    return result.canceled ? null : result.filePaths
                }
                case "dialog.showSaveDialog": {
                    const result = parent ? await dialog.showSaveDialog(parent, (args[0] ?? {}) as any) : await dialog.showSaveDialog((args[0] ?? {}) as any)
                    return result.canceled ? null : (result.filePath ?? null)
                }
                case "dialog.showMessageBox": {
                    const result = parent ? await dialog.showMessageBox(parent, args[0] as any) : await dialog.showMessageBox(args[0] as any)
                    return { response: result.response }
                }
                case "shell.openExternal": externalOpen(args[0]); return
                case "window.focusMain": focusMain(); return
                case "command":
                    return runCommand(commands, args[0], args[1], {
                        caller: "server",
                        window: null,
                        emit: () => {},
                        // The command's own capability is checked for the requesting window too.
                        isAllowed: (capability) => serverCallAllowed(role, capability),
                    })
                default: throw new Error(`Unknown NextOP server method "${method}".`)
            }
        }

        // ── Boot ───────────────────────────────────────────────────────────────────────────────
        try {
            server = await startServer(config.next?.preferredPort ?? 3000)
        } catch (error) {
            showFatal(error)
            return
        }
        appOrigin = `http://127.0.0.1:${server.port}`
        log(`Next server ready on ${appOrigin} (${dev ? "dev" : server.standalone ? "production, standalone" : "production"}, utility process).`)
        register()

        try {
            await win.loadURL(appOrigin)
        } catch (error) {
            // A failed first load (e.g. dev compile error) should still show the window.
            console.error("NextOP: Initial load failed:", error)
        }
        showMain()

        const ctx: RuntimeContext = {
            config,
            get appOrigin() { return appOrigin },
            get mainWindow() { return win },
            dev,
            openWindow: (pathname, options = {}) => {
                const child = new BrowserWindow({
                    width: 800,
                    height: 600,
                    autoHideMenuBar: true,
                    ...(icon ? { icon } : {}),
                    ...(options as BrowserWindowConstructorOptions),
                    webPreferences: {
                        preload: NEXTOP_PRELOAD_PATH, contextIsolation: true, nodeIntegration: false,
                        sandbox: true, webviewTag: false,
                    },
                })
                const target = new URL(pathname, appOrigin)
                if (target.origin !== new URL(appOrigin).origin) throw new Error("NextOP: openWindow only opens app paths.")
                child.loadURL(target.toString())
                return child
            },
            extendIpc: (extension) => {
                ipcExtensions.push(extension)
                register()
            },
        }

        updater.checkOnStartup()
        for (const plugin of plugins) {
            try {
                await plugin.setup?.(ctx)
            } catch (error) {
                console.error(`NextOP: Plugin "${plugin.name}" setup failed:`, error)
            }
        }
        await config.onReady?.(ctx)
    })
}
