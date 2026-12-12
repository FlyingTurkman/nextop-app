/**
 * `nextop.config.ts` — the single place an app describes itself. The Electron layer (window,
 * preload, Next server process, security) lives in the framework; the app only configures it.
 *
 * ```ts
 * import { defineConfig } from 'nextop-app/config'
 * import { commands } from './electron/commands'
 *
 * export default defineConfig({
 *   appName: 'My App',
 *   window: { width: 1200, height: 800 },
 *   security: { fs: { mode: 'allowed', allowedRoots: ['userData'] } },
 *   commands,
 * })
 * ```
 * Pure module: safe to import anywhere (no `electron` at runtime).
 */
import type { CommandRegistry } from "../commands/index.js"
import type { Capability, CapabilityConfig, WindowRole } from "../main/capabilities.js"
import type { RuntimeContext } from "../runtime/types.js"
import type { CspConfig } from "../proxy/csp.js"
import type { MenuConfig } from "../runtime/appMenu.js"
import type { DatabaseConfig } from "../db/migrate.js"

export type { Capability, CapabilityConfig, WindowRole } from "../main/capabilities.js"
export type { CspConfig } from "../proxy/csp.js"
export type { MenuConfig, MenuHelpLink } from "../runtime/appMenu.js"
export type { DatabaseConfig, Migration } from "../db/migrate.js"
export type { RuntimeContext } from "../runtime/types.js"

/** Cosmetic options of the main window. */
export type WindowConfig = {
    width?: number
    height?: number
    minWidth?: number
    minHeight?: number
    title?: string
    backgroundColor?: string
    /** `false` for a frameless window (pair with `<TitleBar>` from nextop-app/title-bar). */
    frame?: boolean
    /** macOS: 'hidden' / 'hiddenInset' keep traffic lights with a custom title bar. */
    titleBarStyle?: "default" | "hidden" | "hiddenInset" | "customButtonsOnHover"
    autoHideMenuBar?: boolean
    /** Restore the last position/size/maximized state on launch. Default true. */
    rememberState?: boolean
}

export type SplashConfig = {
    /** Full HTML document for the splash window. Default: app name + spinner. */
    html?: string
    width?: number
    height?: number
}

export type DevIndicatorConfig = {
    /** Corner of the window. Default "bottom-left" (where Next's own indicator sits). */
    position?: "bottom-left" | "bottom-right" | "top-left" | "top-right"
    /** Build tab (runs `nextop build` from the panel). Default true. */
    build?: boolean
    /** Preselected build: "dir" = unpacked app folder (fast), "installer" = full package. Default "dir". */
    buildTarget?: "dir" | "installer"
    /** Where the panel's DevTools button opens DevTools. Default "bottom" (docked at the bottom). */
    devtoolsMode?: "detach" | "right" | "bottom"
}

/** A path, or an Electron app path name resolved at runtime (e.g. "userData", "documents"). */
export type RootPath = string

export type SecurityConfig = {
    fs?: {
        /** Default 'allowed'. */
        mode?: "all" | "allowed" | "none"
        /** Absolute paths or Electron path names ("userData", "documents", …). Default ['userData']. */
        allowedRoots?: RootPath[]
    }
    shell?: {
        /** Default 'none'. */
        mode?: "all" | "allowed" | "none"
        allowedCommands?: string[]
        /** Default true. */
        requireConsent?: boolean
    }
    /** URL schemes openExternal may open. Default ['https:', 'http:', 'mailto:']. */
    externalProtocols?: string[]
    /** Chromium permissions granted to the app origin. Default ['clipboard-sanitized-write', 'fullscreen']. */
    permissions?: string[]
    /**
     * API groups per window role. Default: main → '*', internal → window, clipboard, notification,
     * dialog, external. Custom capabilities ("notes:write") gate commands that declare them.
     */
    capabilities?: CapabilityConfig
    /**
     * Whose capabilities desktop calls from the Next server (Server Actions, Route Handlers) use:
     * - 'inherit' (default): the window that sent the request. An internal window can't reach a
     *   command through a Server Action that it couldn't call directly. Requests not tied to a
     *   window get no capabilities. Calls made outside any request (startup code) are trusted.
     * - 'trusted': every server call is trusted (2.0 behaviour).
     */
    serverCallerRole?: "inherit" | "trusted"
    /**
     * Content Security Policy applied by `nextop-app/proxy` (the template's `proxy.ts`): a per-request
     * nonce + 'strict-dynamic'. Add sources per directive, e.g. `{ connectSrc: ['https://api.example.com'] }`.
     * `false` turns it off.
     */
    csp?: CspConfig | false
}

export type AutoUpdateConfig = {
    /** Check once a few seconds after launch. Default true. */
    checkOnStartup?: boolean
    /** Download updates automatically. Default true. */
    autoDownload?: boolean
    /** Update channel (electron-updater `channel`, e.g. "beta"). */
    channel?: string
}

/** A plugin bundles main-process commands, an optional setup hook, and the capabilities it needs. */
export type NextOPPlugin = {
    name: string
    commands?: CommandRegistry
    /**
     * Capabilities the plugin's commands need. Plugins can't grant themselves anything: the app
     * grants them in `security.capabilities`; NextOP warns at startup about missing grants.
     */
    requires?: Partial<Record<WindowRole, Capability[]>>
    /** Runs once the main window and server are up. */
    setup?: (ctx: RuntimeContext) => void | Promise<void>
}

export type NextOPConfig = {
    /** Shown in the splash screen and as the default window title. */
    appName?: string
    /** Window/taskbar icon, relative to the project root (e.g. "electron/assets/icon.ico"). */
    icon?: string
    window?: WindowConfig
    /** Splash window while the Next server starts. Default true (false in dev). */
    splash?: boolean | SplashConfig
    /**
     * NextOP's dev indicator: a badge in every window under `nextop dev` with the server, the
     * window's role and capabilities, recent IPC calls and quick actions. Never shown in production.
     * Default true. Pair it with `devIndicators: false` in next.config so Next's badge doesn't overlap.
     */
    devIndicator?: boolean | DevIndicatorConfig
    /**
     * The application menu (replaces Electron's default, whose Help menu links to electronjs.org):
     * File, Edit, View, Window, and Help when `help` links are given. Reload / DevTools only in dev
     * unless `devTools` says otherwise. `false` removes the menu (macOS keeps the app and Edit menus).
     * `useMenu().setMenu()` still replaces it at runtime. Default true.
     */
    menu?: boolean | MenuConfig
    /** Prevent a second instance; focus the running one instead. Default true. */
    singleInstance?: boolean
    /** Custom URL schemes handled by the app (deep links), e.g. ["myapp"]. Read with useDeepLink(). */
    protocols?: string[]
    security?: SecurityConfig
    /**
     * SQLite databases in userData, opened with `openDatabase(name)` from nextop-app/server. Their
     * migrations run in order, each once, before the Next server starts:
     * `{ notes: { migrations: ["CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)"] } }`.
     * Only append migrations; editing an applied one stops the app with an error.
     */
    databases?: Record<string, DatabaseConfig>
    /** Auto-update via electron-updater (install it in the app). Only active in packaged builds. */
    autoUpdate?: boolean | AutoUpdateConfig
    /** Typed commands callable from the renderer and the Next server. */
    commands?: CommandRegistry
    plugins?: NextOPPlugin[]
    next?: {
        /** Port tried first; falls back to a free port. Default 3000. */
        preferredPort?: number
        /** Restart the Next server process if it crashes (max 3 times per minute). Default true. */
        restartOnCrash?: boolean
    }
    /** Runs after the main window loaded the app. */
    onReady?: (ctx: RuntimeContext) => void | Promise<void>
}

/** Identity helper that gives `nextop.config.ts` full type checking. */
export function defineConfig<const C extends NextOPConfig>(config: C): C {
    return config
}

/** Identity helper for plugin authors. */
export function definePlugin<const P extends NextOPPlugin>(plugin: P): P {
    return plugin
}
