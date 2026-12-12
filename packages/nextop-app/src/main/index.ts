import { spawn } from "child_process"
import {
    app, ipcMain, BrowserWindow, Menu, shell, Notification, clipboard, dialog, safeStorage, Tray,
    globalShortcut, session as electronSession,
    type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents,
    type OpenDialogOptions, type SaveDialogOptions, type Session,
} from "electron"
import fs from "fs/promises"
import path from "path"
import { createJsonStore } from "./jsonStore.js"
import {
    capabilityForChannel, isCapabilityAllowed, DEFAULT_WEB_PERMISSIONS,
    type Capability, type CapabilityConfig, type WindowRole,
} from "./capabilities.js"
import { runCommand, type CommandRegistry } from "../commands/index.js"
import { NEXTOP_ROLE_HEADER, NEXTOP_WINDOW_HEADER, UNKNOWN_ROLE, signCaller } from "../runtime/requestGuard.js"
import {
    DEFAULT_EXTERNAL_PROTOCOLS, hydrateMenuTemplate, isAllowedExternalUrl, isAppUrl,
    isLoopbackHttpUrl, pickRendererWindowOptions, resolveFsPath, resolveInternalWindowUrl, toOrigin,
    type FsAccessMode,
} from "./security.js"

export type { FsAccessMode } from "./security.js"
export { NEXTOP_ROLE_HEADER, NEXTOP_WINDOW_HEADER, UNKNOWN_ROLE } from "../runtime/requestGuard.js"
export type { Capability, BuiltinCapability, CapabilityConfig, WindowRole } from "./capabilities.js"
export { BUILTIN_CAPABILITIES, DEFAULT_CAPABILITIES, DEFAULT_INTERNAL_CAPABILITIES } from "./capabilities.js"


/**
 * `useShell` access mode:
 * - 'all'     → any executable is allowed. (Still uses spawn + shell:false, so shell injection is
 *               impossible; but there is a risk of running arbitrary programs.)
 * - 'allowed' → only the executables in `allowedCommands` may run.
 * - 'none'    → shell is fully disabled.
 */
export type ShellAccessMode = 'all' | 'allowed' | 'none'

/** `useShell` (shell-execute) security configuration. */
export type ShellOptions = {
    /** Access mode. Default: 'none' (secure default). */
    mode?: ShellAccessMode
    /** Executable names allowed to run when mode === 'allowed' (e.g. ['git', 'node']). */
    allowedCommands?: string[]
    /** Show a user confirmation dialog before each command. Default: true (security priority). */
    requireConsent?: boolean
}

/** `useFs` (fs:readFile / fs:writeFile) security configuration. */
export type FsOptions = {
    /** Access mode. Default: 'allowed'. */
    mode?: FsAccessMode
    /** Absolute root directories access is allowed within when mode === 'allowed'. */
    allowedRoots?: string[]
}

export type NextOPOptions = {
    /**
     * The exact origin of the app's Next server, e.g. `http://127.0.0.1:3000`. Only pages on this
     * origin (scheme + host + port) are treated as the app: they may call NextOP IPC channels, be
     * navigated to, and be opened as internal windows. Strongly recommended — without it NextOP
     * falls back to trusting any `http://localhost` / `http://127.0.0.1` port and logs a warning.
     */
    appOrigin?: string
    /**
     * Secret shared with the local Next server. When set (together with `appOrigin`), every request
     * the app's windows make to `appOrigin` carries an `x-nextop-token` header, so the server can
     * reject requests from other local processes and from websites (CSRF / DNS rebinding).
     * Uses `session.webRequest.onBeforeSendHeaders` on the main window's session.
     */
    serverToken?: string
    /**
     * Per-launch key for the `x-nextop-role` header (requires `serverToken`). Every request to the
     * app origin then carries the sending window's role and webContents id, HMAC-signed with this
     * key, so the server can run Server Actions with that window's capabilities and the main process
     * knows which window a server call is for. Requests without a window get "unknown".
     */
    roleKey?: string
    /** Preload script for internal windows (`open-internal-window`). Without it they get no `window.desktop`. */
    preload?: string
    /** Icon for internal windows and the default tray icon. */
    icon?: string
    /** URL schemes `openExternal` / external links may open. Default: ['https:', 'http:', 'mailto:']. */
    externalProtocols?: string[]
    shell?: ShellOptions
    fs?: FsOptions
    /**
     * Which window role may use which API group. Omit to allow everything (1.x behaviour).
     * Roles missing from the object fall back to: main → '*', internal → window, clipboard,
     * notification, dialog, external.
     */
    capabilities?: CapabilityConfig
    /**
     * Web permissions (Chromium permission requests: 'media', 'geolocation', 'notifications', …)
     * granted to the app origin. Everything else is denied.
     * Default: ['clipboard-sanitized-write', 'fullscreen'].
     */
    permissions?: string[]
    /** Commands callable through `nextop:command` (see defineCommand). */
    commands?: CommandRegistry
    /** Role of a webContents. Default: the main window's webContents is 'main', everything else 'internal'. */
    getWindowRole?: (contents: WebContents) => WindowRole
    /** Registers extra channels through the same origin + capability checks (used by the runtime and plugins). */
    extend?: (api: NextOPExtensionApi) => void
    /** Called after every IPC message on a NextOP channel, allowed or rejected (the dev indicator's log). */
    onIpcCall?: (call: IpcCallRecord) => void
    /** Called for every web permission request with the decision (the dev indicator's log). */
    onPermissionRequest?: (request: { permission: string, origin: string, granted: boolean, sender: WebContents }) => void
}

/** One IPC message as seen by registerNextOP's channel wrappers. */
export type IpcCallRecord = {
    channel: string
    sender: WebContents
    /** What the call was about, where the channel alone doesn't say (the command name). */
    detail?: string
    ok: boolean
    /** Rejection or handler error message. */
    error?: string
    durationMs: number
}

/** Channel registration helpers handed to `extend`. */
export type NextOPExtensionApi = {
    handle: (channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => void
    on: (channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void) => void
    isTrustedUrl: (url: string) => boolean
    roleOf: (contents: WebContents) => WindowRole
    isAllowed: (role: WindowRole, capability: Capability) => boolean
    /** Runs on dispose (re-registration or shutdown). */
    onDispose: (dispose: () => void) => void
    openExternal: (url: unknown) => void
}

/** Handle returned by registerNextOP. */
export type NextOPHandle = {
    /** Removes every IPC handler/listener registered by this call. */
    dispose: () => void
}

/** Header carrying `serverToken` on requests to the app's own server. */
export const NEXTOP_TOKEN_HEADER = 'x-nextop-token'

let activeRegistration: NextOPHandle | null = null

/** Policy the navigation guards consult; replaced on every registerNextOP call. */
let navigationPolicy: { isTrustedUrl: (url: string) => boolean, openExternalSafely: (url: unknown) => void } | null = null

/** Guards are attached once per webContents and always read the current navigationPolicy. */
const guardedContents = new WeakSet<WebContents>()

/**
 * Navigation guards: block navigation away from the app origin (external http(s) links go to the
 * system browser) and deny every popup (intentional internal windows use `open-internal-window`).
 */
function attachNavigationGuards(contents: WebContents) {
    if (guardedContents.has(contents)) return
    guardedContents.add(contents)

    // No policy (disposed) → nothing is trusted.
    const isTrusted = (url: string) => navigationPolicy?.isTrustedUrl(url) ?? false
    const openExternal = (url: string) => {
        if (/^https?:/i.test(url)) navigationPolicy?.openExternalSafely(url)
    }

    contents.on('will-navigate', (event, url) => {
        if (!isTrusted(url)) {
            event.preventDefault()
            openExternal(url)
        }
    })
    contents.on('will-redirect', (event, url) => {
        if (!isTrusted(url)) event.preventDefault()
    })
    contents.setWindowOpenHandler(({ url }) => {
        if (!isTrusted(url)) openExternal(url)
        return { action: 'deny' }
    })
}


/**
 * Registers NextOP's main-process IPC handlers and security guards.
 * Safe to call again (e.g. after re-creating the main window): the previous registration is
 * disposed first, so handlers are never registered twice.
 */
export function registerNextOP(mainWindow: BrowserWindow | null, options: NextOPOptions = {}): NextOPHandle {
    activeRegistration?.dispose()

    const disposers: Array<() => void> = []

    const appOrigin = options.appOrigin ? toOrigin(options.appOrigin) : null
    if (options.appOrigin && !appOrigin) {
        throw new Error(`NextOP: Invalid appOrigin "${options.appOrigin}".`)
    }
    if (!appOrigin) {
        console.warn('NextOP: registerNextOP was called without `appOrigin`. Falling back to trusting every ' +
            'http://localhost / http://127.0.0.1 port. Pass `appOrigin: "http://127.0.0.1:<port>"`.')
    }

    /** Is `url` the app itself? Exact origin when known; legacy loopback check otherwise. */
    const isTrustedUrl = (url: string) => appOrigin ? isAppUrl(url, appOrigin) : isLoopbackHttpUrl(url)

    const externalProtocols = options.externalProtocols ?? DEFAULT_EXTERNAL_PROTOCOLS
    const openExternalSafely = (url: unknown) => {
        if (isAllowedExternalUrl(url, externalProtocols)) {
            shell.openExternal(url as string)
        } else {
            console.warn(`NextOP: Refused to open external URL with a disallowed scheme: ${String(url)}`)
        }
    }

    const fsMode: FsAccessMode = options.fs?.mode ?? 'allowed'
    const allowedRoots = (options.fs?.allowedRoots ?? []).map((root) => path.resolve(root))
    const shellMode: ShellAccessMode = options.shell?.mode ?? 'none'
    const allowedCommands = options.shell?.allowedCommands ?? []
    const requireConsent = options.shell?.requireConsent ?? true

    const isLive = (contents: WebContents | null | undefined): contents is WebContents =>
        !!contents && !contents.isDestroyed()


    // ── IPC registration helpers ───────────────────────────────────────────────────────────────
    // Every channel checks that the message comes from a frame on the app's origin. A page that
    // somehow ends up in a window (or an iframe) can't drive NextOP's native APIs.

    const capabilityConfig: CapabilityConfig | null = options.capabilities ?? null
    const roleOf = options.getWindowRole ?? ((contents: WebContents): WindowRole =>
        mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents ? 'main' : 'internal')
    const isAllowed = (role: WindowRole, capability: Capability) => isCapabilityAllowed(capabilityConfig, role, capability)

    const assertTrustedSender = (event: IpcMainEvent | IpcMainInvokeEvent, channel: string) => {
        const url = event.senderFrame?.url ?? ''
        if (!isTrustedUrl(url)) {
            throw new Error(`NextOP: Rejected "${channel}" from untrusted origin "${toOrigin(url) ?? url}".`)
        }
        const capability = capabilityForChannel(channel)
        const role = roleOf(event.sender)
        if (capability && !isAllowed(role, capability)) {
            throw new Error(`NextOP: Rejected "${channel}" — the ${role} window lacks the "${capability}" capability.`)
        }
    }

    const report = (channel: string, sender: WebContents, args: unknown[], started: number, error?: unknown) => {
        if (!options.onIpcCall) return
        try {
            options.onIpcCall({
                channel,
                ...(channel === 'nextop:command' && typeof args[0] === 'string' ? { detail: args[0] } : {}),
                sender,
                ok: error === undefined,
                ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }),
                durationMs: Date.now() - started,
            })
        } catch {
            // A broken observer must never break IPC.
        }
    }

    const handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => {
        ipcMain.handle(channel, async (event, ...args) => {
            const started = Date.now()
            try {
                assertTrustedSender(event, channel)
                const value = await listener(event, ...args)
                report(channel, event.sender, args, started)
                return value
            } catch (error) {
                report(channel, event.sender, args, started, error)
                throw error
            }
        })
        disposers.push(() => ipcMain.removeHandler(channel))
    }

    const on = (channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void) => {
        const wrapped = (event: IpcMainEvent, ...args: any[]) => {
            const started = Date.now()
            try {
                assertTrustedSender(event, channel)
                listener(event, ...args)
                report(channel, event.sender, args, started)
            } catch (error) {
                report(channel, event.sender, args, started, error)
                console.error(error instanceof Error ? error.message : error)
            }
        }
        ipcMain.on(channel, wrapped)
        disposers.push(() => ipcMain.removeListener(channel, wrapped))
    }

    const onApp = (eventName: string, listener: (...args: any[]) => void) => {
        app.on(eventName as any, listener)
        disposers.push(() => app.removeListener(eventName as any, listener))
    }


    // ── Navigation guards ──────────────────────────────────────────────────────────────────────

    navigationPolicy = { isTrustedUrl, openExternalSafely }

    if (mainWindow) attachNavigationGuards(mainWindow.webContents)
    onApp('web-contents-created', (_event: unknown, contents: WebContents) => attachNavigationGuards(contents))


    // ── Web permissions (camera, microphone, geolocation, …) ───────────────────────────────────
    // Deny by default; grant only the configured permissions, and only to the app origin.

    const webPermissions = options.permissions ?? DEFAULT_WEB_PERMISSIONS
    const permissionSession: Session = mainWindow?.webContents.session ?? electronSession.defaultSession
    permissionSession.setPermissionRequestHandler((contents, permission, callback, details) => {
        const origin = details?.requestingUrl ?? contents.getURL()
        const granted = webPermissions.includes(permission) && isTrustedUrl(origin)
        try { options.onPermissionRequest?.({ permission, origin, granted, sender: contents }) } catch { /* observer only */ }
        callback(granted)
    })
    permissionSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
        webPermissions.includes(permission) && isTrustedUrl(requestingOrigin))
    disposers.push(() => {
        permissionSession.setPermissionRequestHandler(null)
        permissionSession.setPermissionCheckHandler(null)
    })


    // ── Local server token ─────────────────────────────────────────────────────────────────────

    if (options.serverToken) {
        if (!appOrigin) {
            throw new Error('NextOP: `serverToken` requires `appOrigin`.')
        }
        const token = options.serverToken
        const roleKey = options.roleKey
        const targetSession: Session = mainWindow?.webContents.session ?? electronSession.defaultSession
        targetSession.webRequest.onBeforeSendHeaders((details, callback) => {
            if (isAppUrl(details.url, appOrigin)) {
                // Drop any page-supplied copies first (header names are case-insensitive).
                const requestHeaders: Record<string, string> = {}
                for (const [name, value] of Object.entries(details.requestHeaders)) {
                    const lower = name.toLowerCase()
                    if (lower !== NEXTOP_TOKEN_HEADER && lower !== NEXTOP_ROLE_HEADER && lower !== NEXTOP_WINDOW_HEADER) requestHeaders[name] = value
                }
                requestHeaders[NEXTOP_TOKEN_HEADER] = token
                if (roleKey) {
                    // Always overwritten, so a page can't pick its own role or pose as another window.
                    const contents = details.webContents
                    const live = contents && !contents.isDestroyed() ? contents : null
                    requestHeaders[NEXTOP_ROLE_HEADER] = signCaller(live ? roleOf(live) : UNKNOWN_ROLE, live ? live.id : null, roleKey)
                }
                callback({ requestHeaders })
            } else {
                callback({ requestHeaders: details.requestHeaders })
            }
        })
        disposers.push(() => targetSession.webRequest.onBeforeSendHeaders(null))
    }


    // ── File system ────────────────────────────────────────────────────────────────────────────

    handle("fs:readFile", async (_event, filePath: unknown) => {
        const safePath = resolveFsPath(filePath, fsMode, allowedRoots)
        return await fs.readFile(safePath, "utf-8")
    })

    handle("fs:writeFile", async (_event, filePath: unknown, content: unknown) => {
        const safePath = resolveFsPath(filePath, fsMode, allowedRoots)
        await fs.writeFile(safePath, String(content ?? ''), "utf-8")
        return true
    })


    // ── Menus (app menu + tray) ────────────────────────────────────────────────────────────────
    // Functions can't cross IPC, so useMenu/useTray replace `click` with a `clickId`. Clicking an
    // item sends `menu:click` (scope, clickId) back to the window that set the menu.

    const buildMenu = (template: unknown, scope: 'app' | 'tray', owner: WebContents) =>
        Menu.buildFromTemplate(hydrateMenuTemplate<MenuItemConstructorOptions>(template, (clickId) => {
            if (isLive(owner)) owner.send('menu:click', scope, clickId)
        }))

    on('set-menu', (event, template: unknown) => {
        Menu.setApplicationMenu(buildMenu(template, 'app', event.sender))
    })


    // ── Window controls (act on the window that sent the event) ────────────────────────────────

    handle("window:minimize", (event) => {
        BrowserWindow.fromWebContents(event.sender)?.minimize()
    })

    handle("window:maximize", (event) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (win) {
            win.isMaximized() ? win.unmaximize() : win.maximize()
        }
    })

    handle("window:close", (event) => {
        BrowserWindow.fromWebContents(event.sender)?.close()
    })

    handle("window:isMaximized", (event) => {
        return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
    })


    // ── External links & notifications ─────────────────────────────────────────────────────────

    on('open-external', (_event, url: unknown) => openExternalSafely(url))

    on('show-notification', (event, payload: { title?: unknown, body?: unknown }) => {
        if (!Notification.isSupported()) {
            console.log('NextOP: Operating system does not support the notification system.')
            return
        }
        const notification = new Notification({
            title: String(payload?.title ?? ''),
            body: String(payload?.body ?? '')
        })
        const target = BrowserWindow.fromWebContents(event.sender) ?? mainWindow

        notification.on('failed', (_e, error) => {
            console.error('NextOP: Notification failed:', error)
        })
        notification.on('click', () => {
            if (target && !target.isDestroyed()) {
                if (target.isMinimized()) target.restore()
                target.show()
                target.focus()
            }
        })
        notification.show()
    })


    // ── Shell ──────────────────────────────────────────────────────────────────────────────────

    handle('shell-execute', async (event, payload: { command?: unknown, args?: unknown }) => {
        const command = payload?.command
        const args = Array.isArray(payload?.args) ? payload.args.map(String) : []

        if (shellMode === 'none') {
            return { success: false, stdout: '', stderr: '', error: 'NextOP: Shell access is disabled (shell.mode = "none").' }
        }
        if (typeof command !== 'string' || command.length === 0) {
            return { success: false, stdout: '', stderr: '', error: 'NextOP: Invalid command.' }
        }
        // Whitelist check in 'allowed' mode. In 'all' mode this is skipped (injection is still
        // prevented via spawn + shell:false).
        if (shellMode === 'allowed' && !allowedCommands.includes(command)) {
            return { success: false, stdout: '', stderr: '', error: `NextOP: "${command}" is not in the list of allowed commands.` }
        }

        if (requireConsent) {
            const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
            const consentOptions = {
                type: 'question' as const,
                buttons: ['Allow', 'Deny'],
                defaultId: 1,
                cancelId: 1,
                title: 'Command execution consent',
                message: 'The app wants to run a system command:',
                detail: [command, ...args].join(' ')
            }
            const { response } = win && !win.isDestroyed()
                ? await dialog.showMessageBox(win, consentOptions)
                : await dialog.showMessageBox(consentOptions)

            if (response !== 0) {
                return { success: false, stdout: '', stderr: '', error: 'NextOP: The user denied the command.' }
            }
        }

        // spawn + shell:false → arguments are not interpreted by a shell (injection is prevented).
        return new Promise((resolve) => {
            const child = spawn(command, args, { shell: false })
            let stdout = ''
            let stderr = ''

            child.stdout.on('data', (data) => { stdout += data.toString() })
            child.stderr.on('data', (data) => { stderr += data.toString() })

            child.on('error', (error) => {
                resolve({ success: false, stdout: stdout.trim(), stderr: stderr.trim(), error: error.message })
            })
            child.on('close', (code) => {
                resolve({
                    success: code === 0,
                    stdout: stdout.trim(),
                    stderr: stderr.trim(),
                    error: code === 0 ? null : `NextOP: Command exited with code ${code}.`
                })
            })
        })
    })


    // ── Clipboard ──────────────────────────────────────────────────────────────────────────────

    const clipboardType = (type: unknown): 'clipboard' | 'selection' => type === 'selection' ? 'selection' : 'clipboard'

    on('write-clipboard', (_event, payload: { text?: unknown, type?: unknown }) => {
        clipboard.writeText(String(payload?.text ?? ''), clipboardType(payload?.type))
    })

    handle('read-clipboard', (_event, type?: unknown) => clipboard.readText(clipboardType(type)))


    // ── Stores ─────────────────────────────────────────────────────────────────────────────────

    const assertKey = (key: unknown): string => {
        if (typeof key !== 'string' || key.length === 0 || key === '__proto__') {
            throw new Error('NextOP: Store keys must be non-empty strings.')
        }
        return key
    }

    // Secure store (useSecureStore): values encrypted with safeStorage (OS keychain-backed).
    const secureStore = createJsonStore<string>(path.join(app.getPath("userData"), "nextop-secure-store.json"))

    handle('secure-store:isAvailable', () => safeStorage.isEncryptionAvailable())

    handle('secure-store:set', async (_event, key: unknown, value: unknown) => {
        // If encryption is unavailable (e.g. no keyring on Linux), do not write plaintext; reject explicitly.
        if (!safeStorage.isEncryptionAvailable()) {
            throw new Error('NextOP: safeStorage is unavailable on this platform; the secret was not written.')
        }
        return secureStore.set(assertKey(key), safeStorage.encryptString(String(value)).toString('base64'))
    })

    handle('secure-store:get', async (_event, key: unknown) => {
        const blob = await secureStore.get(assertKey(key))
        return blob ? safeStorage.decryptString(Buffer.from(blob, 'base64')) : null
    })

    handle('secure-store:remove', (_event, key: unknown) => secureStore.remove(assertKey(key)))
    handle('secure-store:has', (_event, key: unknown) => secureStore.has(assertKey(key)))
    handle('secure-store:clear', () => secureStore.clear())

    // useStore: unencrypted JSON key/value storage for settings/preferences (never for secrets).
    const plainStore = createJsonStore(path.join(app.getPath("userData"), "nextop-store.json"))

    handle('store:get', (_event, key: unknown) => plainStore.get(assertKey(key)))
    handle('store:set', (_event, key: unknown, value: unknown) => plainStore.set(assertKey(key), value))
    handle('store:remove', (_event, key: unknown) => plainStore.remove(assertKey(key)))
    handle('store:has', (_event, key: unknown) => plainStore.has(assertKey(key)))
    handle('store:clear', () => plainStore.clear())


    // ── Internal windows ───────────────────────────────────────────────────────────────────────
    // The URL must resolve to the app's own origin, and the renderer may only set cosmetic window
    // options: webPreferences are always NextOP's secure defaults and can't be overridden.

    if (!options.preload) {
        console.warn('NextOP: No `preload` passed to registerNextOP — internal windows will not have window.desktop.')
    }

    on('open-internal-window', (event, url: unknown, windowOptions?: unknown) => {
        const senderUrl = event.senderFrame?.url ?? ''
        const target = resolveInternalWindowUrl(url, senderUrl, isTrustedUrl)
        if (!target) {
            console.warn(`NextOP: Refused to open internal window for "${String(url)}" (not on the app origin).`)
            return
        }

        const newWindow = new BrowserWindow({
            width: 800,
            height: 600,
            autoHideMenuBar: true,
            ...(options.icon ? { icon: options.icon } : {}),
            ...pickRendererWindowOptions(windowOptions),
            webPreferences: {
                ...(options.preload ? { preload: options.preload } : {}),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true,
                webviewTag: false
            }
        })
        newWindow.loadURL(target)
    })


    // ── Dialogs ────────────────────────────────────────────────────────────────────────────────
    // Picked paths still go through useFs's own mode/allowedRoots check when read/written.

    handle('dialog:showOpenDialog', async (event, dialogOptions?: OpenDialogOptions) => {
        const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
        const result = win && !win.isDestroyed()
            ? await dialog.showOpenDialog(win, dialogOptions ?? {})
            : await dialog.showOpenDialog(dialogOptions ?? {})
        return result.canceled ? null : result.filePaths
    })

    handle('dialog:showSaveDialog', async (event, dialogOptions?: SaveDialogOptions) => {
        const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
        const result = win && !win.isDestroyed()
            ? await dialog.showSaveDialog(win, dialogOptions ?? {})
            : await dialog.showSaveDialog(dialogOptions ?? {})
        return result.canceled ? null : (result.filePath ?? null)
    })


    // ── Tray ───────────────────────────────────────────────────────────────────────────────────
    // One tray icon per app. Its events go to the window that currently owns it; if that window
    // is gone, to every open window (so a tray created by a closed window keeps working).

    let tray: Tray | null = null
    let trayOwner: WebContents | null = null

    const sendToTrayOwner = (channel: string, ...args: unknown[]) => {
        if (isLive(trayOwner)) {
            trayOwner.send(channel, ...args)
            return
        }
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send(channel, ...args)
        }
    }

    const buildTrayMenu = (template: unknown) =>
        Menu.buildFromTemplate(hydrateMenuTemplate<MenuItemConstructorOptions>(template, (clickId) =>
            sendToTrayOwner('menu:click', 'tray', clickId)))

    handle('tray:create', (event, trayOptions?: { tooltip?: unknown; menuTemplate?: unknown; icon?: unknown }) => {
        trayOwner = event.sender
        if (tray) return true

        const icon = typeof trayOptions?.icon === 'string' ? trayOptions.icon : options.icon
        if (!icon) {
            throw new Error('NextOP: No tray icon — pass `icon` to useTray or to registerNextOP.')
        }
        tray = new Tray(icon)
        if (typeof trayOptions?.tooltip === 'string') tray.setToolTip(trayOptions.tooltip)
        if (trayOptions?.menuTemplate) tray.setContextMenu(buildTrayMenu(trayOptions.menuTemplate))
        tray.on('click', () => sendToTrayOwner('tray:click'))
        return true
    })

    on('tray:destroy', () => {
        tray?.destroy()
        tray = null
        trayOwner = null
    })

    on('tray:setToolTip', (_event, tooltip: unknown) => {
        tray?.setToolTip(String(tooltip ?? ''))
    })

    on('tray:setMenu', (event, menuTemplate: unknown) => {
        trayOwner = event.sender
        tray?.setContextMenu(buildTrayMenu(menuTemplate))
    })

    disposers.push(() => {
        tray?.destroy()
        tray = null
    })


    // ── Global shortcuts ───────────────────────────────────────────────────────────────────────
    // Ref-counted per window: an accelerator stays registered while any live window wants it, and
    // triggers are delivered only to those windows (never to a destroyed webContents).

    const shortcutSubscribers = new Map<string, Map<WebContents, number>>()

    const releaseShortcut = (accelerator: string, contents: WebContents, all = false) => {
        const subscribers = shortcutSubscribers.get(accelerator)
        if (!subscribers) return
        const count = subscribers.get(contents) ?? 0
        if (all || count <= 1) subscribers.delete(contents)
        else subscribers.set(contents, count - 1)

        if (subscribers.size === 0) {
            globalShortcut.unregister(accelerator)
            shortcutSubscribers.delete(accelerator)
        }
    }

    const watchedForShortcuts = new WeakSet<WebContents>()

    handle('global-shortcut:register', (event, accelerator: unknown) => {
        if (typeof accelerator !== 'string' || accelerator.length === 0) return false
        const contents = event.sender

        let subscribers = shortcutSubscribers.get(accelerator)
        if (!subscribers) {
            const fresh = new Map<WebContents, number>()
            const ok = globalShortcut.register(accelerator, () => {
                for (const subscriber of fresh.keys()) {
                    if (isLive(subscriber)) subscriber.send('global-shortcut:triggered', accelerator)
                }
            })
            if (!ok) return false
            shortcutSubscribers.set(accelerator, fresh)
            subscribers = fresh
        }
        subscribers.set(contents, (subscribers.get(contents) ?? 0) + 1)

        if (!watchedForShortcuts.has(contents)) {
            watchedForShortcuts.add(contents)
            contents.once('destroyed', () => {
                for (const acc of [...shortcutSubscribers.keys()]) releaseShortcut(acc, contents, true)
            })
        }
        return true
    })

    on('global-shortcut:unregister', (event, accelerator: unknown) => {
        if (typeof accelerator === 'string') releaseShortcut(accelerator, event.sender)
    })

    onApp('will-quit', () => globalShortcut.unregisterAll())
    disposers.push(() => {
        for (const accelerator of shortcutSubscribers.keys()) globalShortcut.unregister(accelerator)
        shortcutSubscribers.clear()
    })


    // ── Commands (defineCommand) ───────────────────────────────────────────────────────────────

    const commands = options.commands ?? {}

    handle('nextop:command', (event, name: unknown, input: unknown, callId: unknown) => {
        const role = roleOf(event.sender)
        const sender = event.sender
        return runCommand(commands, name, input, {
            caller: role,
            window: BrowserWindow.fromWebContents(sender),
            isAllowed: (capability) => isAllowed(role, capability),
            emit: (payload) => {
                if (typeof callId === 'string' && isLive(sender)) sender.send('nextop:command-event', callId, payload)
            },
        })
    })


    // ── Extensions (runtime features, plugins) ─────────────────────────────────────────────────

    options.extend?.({
        handle,
        on,
        isTrustedUrl,
        roleOf,
        isAllowed,
        onDispose: (dispose) => { disposers.push(dispose) },
        openExternal: openExternalSafely,
    })


    const registration: NextOPHandle = {
        dispose: () => {
            while (disposers.length) disposers.pop()!()
            if (activeRegistration === registration) {
                activeRegistration = null
                navigationPolicy = null
            }
        }
    }
    activeRegistration = registration
    return registration
}
