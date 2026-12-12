/**
 * Main-process side of NextOP's dev indicator (`devIndicator` in nextop.config). The badge itself
 * is drawn by the built-in preload in its isolated world, so the app's pages and React tree are
 * never touched; it talks to these `nextop:dev:*` channels, which exist only under `nextop dev`
 * and are not in the page bridge's allowlist (pages can't call them).
 *
 * No runtime `electron` import: the pure parts (settings, log) are unit-tested with plain Node.
 */
import { spawn, execSync, type ChildProcess } from "child_process"
import { createRequire } from "module"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import type { DevIndicatorConfig } from "../config/index.js"
import type { NextOPExtensionApi } from "../main/index.js"
import { DEFAULT_CAPABILITIES, type CapabilityConfig } from "../main/capabilities.js"
import type { DevTools } from "./devTools.js"

export const DEV_INDICATOR_POSITIONS = ["bottom-left", "bottom-right", "top-left", "top-right"] as const
export type DevIndicatorPosition = (typeof DEV_INDICATOR_POSITIONS)[number]
export const DEV_BUILD_TARGETS = ["dir", "installer"] as const
export type DevBuildTarget = (typeof DEV_BUILD_TARGETS)[number]
/** Where the DevTools button opens DevTools: its own window, or docked to the right / bottom. */
export const DEV_DEVTOOLS_MODES = ["detach", "right", "bottom"] as const
export type DevToolsMode = (typeof DEV_DEVTOOLS_MODES)[number]

/** What the panel's Settings tab can change (saved per app in userData, over the config). */
export type DevPanelSettings = { position: DevIndicatorPosition, buildTarget: DevBuildTarget, devtoolsMode: DevToolsMode }
/** The indicator's settings from the config: panel defaults plus whether the Build tab exists. */
export type DevIndicatorSettings = DevPanelSettings & { build: boolean }

const isPosition = (value: unknown): value is DevIndicatorPosition =>
    typeof value === "string" && (DEV_INDICATOR_POSITIONS as readonly string[]).includes(value)
const isBuildTarget = (value: unknown): value is DevBuildTarget =>
    typeof value === "string" && (DEV_BUILD_TARGETS as readonly string[]).includes(value)
const isDevToolsMode = (value: unknown): value is DevToolsMode =>
    typeof value === "string" && (DEV_DEVTOOLS_MODES as readonly string[]).includes(value)

/** Keeps only valid panel settings from untrusted input (a saved file, an IPC message). */
export function sanitizeDevSettings(raw: unknown): Partial<DevPanelSettings> {
    const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
    return {
        ...(isPosition(input.position) ? { position: input.position } : {}),
        ...(isBuildTarget(input.buildTarget) ? { buildTarget: input.buildTarget } : {}),
        ...(isDevToolsMode(input.devtoolsMode) ? { devtoolsMode: input.devtoolsMode } : {}),
    }
}

/** Channels of the indicator; not logged (they'd fill the log with the indicator's own polling). */
export const DEV_CHANNEL_PREFIX = "nextop:dev:"

/** The indicator's settings for this launch, or null when it is off (always off outside dev). */
export function resolveDevIndicator(setting: boolean | DevIndicatorConfig | undefined, dev: boolean): DevIndicatorSettings | null {
    if (!dev || setting === false) return null
    const config = typeof setting === "object" ? setting : {}
    return {
        position: isPosition(config.position) ? config.position : "bottom-left",
        build: config.build !== false,
        buildTarget: isBuildTarget(config.buildTarget) ? config.buildTarget : "dir",
        devtoolsMode: isDevToolsMode(config.devtoolsMode) ? config.devtoolsMode : "bottom",
    }
}

/**
 * Panel settings: config defaults, overridden by what was saved from the Settings tab
 * (`<userData>/nextop-dev-indicator.json`). Reset drops the saved values.
 */
export function createDevSettingsStore(file: string, defaults: DevIndicatorSettings) {
    let saved: Partial<DevPanelSettings> = {}
    try { saved = sanitizeDevSettings(JSON.parse(fs.readFileSync(file, "utf8"))) } catch { /* none yet */ }
    const write = () => {
        try {
            if (Object.keys(saved).length === 0) fs.rmSync(file, { force: true })
            else {
                fs.mkdirSync(path.dirname(file), { recursive: true })
                fs.writeFileSync(file, JSON.stringify(saved, null, 2))
            }
        } catch (error) {
            console.warn("NextOP: Could not save the dev indicator settings:", error)
        }
    }
    return {
        get: (): DevIndicatorSettings => ({ ...defaults, ...saved }),
        defaults: (): DevPanelSettings => ({ position: defaults.position, buildTarget: defaults.buildTarget, devtoolsMode: defaults.devtoolsMode }),
        update(patch: unknown): DevIndicatorSettings {
            saved = { ...saved, ...sanitizeDevSettings(patch) }
            write()
            return this.get()
        },
        reset(): DevIndicatorSettings {
            saved = {}
            write()
            return this.get()
        },
    }
}
export type DevSettingsStore = ReturnType<typeof createDevSettingsStore>

export type DevBuildState = {
    status: "idle" | "running" | "succeeded" | "failed" | "cancelled"
    target: DevBuildTarget | null
    startedAt: number | null
    endedAt: number | null
    exitCode: number | null
    /** Last lines of `nextop build` output (ANSI codes removed). */
    lines: string[]
    /** electron-builder's output folder (package.json build.directories.output, default "release"). */
    outputDir: string
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

/** Where electron-builder writes, per the app's package.json. */
export function releaseDir(projectDir: string): string {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, "package.json"), "utf8"))
        const output = pkg?.build?.directories?.output
        if (typeof output === "string" && output.trim()) return path.resolve(projectDir, output)
    } catch { /* default */ }
    return path.join(projectDir, "release")
}

/** dist/runtime/devIndicator.js → the package's bin/cli.js (the `nextop` CLI). */
const CLI_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "cli.js")

/**
 * Runs `nextop build` (`--dir` for the "dir" target) for the dev indicator's Build tab. One build
 * at a time, shared by every window. Next 16 keeps dev output in .next/dev, so the running dev
 * server is not disturbed.
 */
export function createDevBuilder(projectDir: string, maxLines = 400) {
    let child: ChildProcess | null = null
    let cancelled = false
    let state: DevBuildState = {
        status: "idle", target: null, startedAt: null, endedAt: null, exitCode: null, lines: [], outputDir: releaseDir(projectDir),
    }
    const append = (text: string) => {
        const lines = text.replace(ANSI, "").split(/\r?\n|\r/).filter((line) => line.trim() !== "")
        state.lines.push(...lines)
        if (state.lines.length > maxLines) state.lines.splice(0, state.lines.length - maxLines)
    }
    return {
        state: (): DevBuildState => ({ ...state, lines: [...state.lines] }),
        start(target: unknown): DevBuildState {
            if (child) throw new Error("A build is already running.")
            if (!isBuildTarget(target)) throw new Error(`Unknown build target "${String(target)}".`)
            cancelled = false
            state = {
                status: "running", target, startedAt: Date.now(), endedAt: null, exitCode: null,
                lines: [`$ nextop build${target === "dir" ? " --dir" : ""}`], outputDir: releaseDir(projectDir),
            }
            // Node from `nextop dev` (NEXTOP_NODE) or the PATH; never Electron's own binary.
            const node = process.env.NEXTOP_NODE || "node"
            const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", FORCE_COLOR: "0" }
            delete env.NEXTOP_RUNTIME
            delete env.NEXTOP_ENV
            delete env.ELECTRON_RUN_AS_NODE
            const proc = spawn(node, [CLI_PATH, "build", ...(target === "dir" ? ["--dir"] : [])], {
                cwd: projectDir,
                env,
                stdio: ["ignore", "pipe", "pipe"],
                windowsHide: true,
                detached: process.platform !== "win32",
            })
            child = proc
            proc.stdout?.on("data", (chunk: Buffer) => append(chunk.toString()))
            proc.stderr?.on("data", (chunk: Buffer) => append(chunk.toString()))
            const finish = (code: number | null, error?: Error) => {
                if (child !== proc) return
                child = null
                if (error) append(`✖ ${error.message}`)
                state.endedAt = Date.now()
                state.exitCode = code
                state.status = cancelled ? "cancelled" : code === 0 ? "succeeded" : "failed"
                append(state.status === "succeeded" ? `✔ Done — ${state.outputDir}` : `✖ Build ${state.status}${code !== null ? ` (exit ${code})` : ""}`)
            }
            proc.on("error", (error) => finish(null, error))
            proc.on("close", (code) => finish(code))
            return this.state()
        },
        cancel(): DevBuildState {
            if (child?.pid) {
                cancelled = true
                try {
                    if (process.platform === "win32") execSync(`taskkill /F /T /PID ${child.pid}`, { stdio: "ignore" })
                    else process.kill(-child.pid, "SIGTERM")
                } catch { /* already gone */ }
            }
            return this.state()
        },
        /** Stops a running build (app quit). */
        dispose() {
            if (child) this.cancel()
        },
    }
}
export type DevBuilder = ReturnType<typeof createDevBuilder>

export type DevLogEntry = {
    at: number
    /** IPC channel, or `server:<method>` for calls from Server Actions / route handlers. */
    channel: string
    /** e.g. the command name for `nextop:command` / `server:command`. */
    detail?: string
    ok: boolean
    error?: string
    durationMs: number
}

/**
 * Recent calls per window (keyed by webContents id) plus server calls, which aren't tied to one
 * window and are shown in all of them. Bounded: `limit` entries per window and for the server.
 */
export function createDevLog(limit = 40) {
    const perWindow = new Map<number, DevLogEntry[]>()
    const server: DevLogEntry[] = []
    /** Per window: entries up to this time were cleared from its view (server calls are shared). */
    const clearedAt = new Map<number, number>()
    let lastAt = 0
    const add = (list: DevLogEntry[], entry: DevLogEntry) => {
        list.push(entry)
        if (list.length > limit) list.splice(0, list.length - limit)
    }
    return {
        /** `windowId` null = a server call. */
        push(windowId: number | null, entry: DevLogEntry) {
            if (entry.channel.startsWith(DEV_CHANNEL_PREFIX)) return
            lastAt = Math.max(lastAt, entry.at)
            if (windowId === null) {
                add(server, entry)
                return
            }
            let list = perWindow.get(windowId)
            if (!list) perWindow.set(windowId, list = [])
            add(list, entry)
        },
        /** Newest first: the window's own calls and the server calls. */
        list(windowId: number): DevLogEntry[] {
            const after = clearedAt.get(windowId) ?? -Infinity
            return [...(perWindow.get(windowId) ?? []), ...server]
                .filter((entry) => entry.at > after)
                .sort((a, b) => b.at - a.at)
                .slice(0, limit)
        },
        /** Empties the window's list: its own calls and, for this window only, the server calls so far. */
        clear(windowId: number) {
            perWindow.delete(windowId)
            clearedAt.set(windowId, Math.max(Date.now(), lastAt))
        },
        hasWindow(windowId: number) {
            return perWindow.has(windowId)
        },
        forget(windowId: number) {
            perWindow.delete(windowId)
            clearedAt.delete(windowId)
        },
    }
}
export type DevLog = ReturnType<typeof createDevLog>

/** A route of the app's App Router, for the indicator's route list. */
export type DevRoute = {
    /** URL pattern as written in the folder names, e.g. "/blog/[slug]", "/docs/[...path]". */
    path: string
    /** `page` = a page.tsx; `api` = a route.ts (route handler). */
    kind: "page" | "api"
    dynamic: boolean
}

const PAGE_FILE = /^page\.(tsx|ts|jsx|js|mdx|md)$/
const ROUTE_FILE = /^route\.(ts|js|tsx|jsx)$/

/**
 * Lists the App Router routes under `app/` or `src/app/`: route groups `(name)` don't add a
 * segment; private `_folders`, parallel `@slots` and intercepting `(.)` folders are skipped.
 * Reads the folder tree on every call, so new pages show up without a restart.
 */
export function scanAppRoutes(projectDir: string): DevRoute[] {
    const appDir = ["app", path.join("src", "app")]
        .map((dir) => path.join(projectDir, dir))
        .find((dir) => { try { return fs.statSync(dir).isDirectory() } catch { return false } })
    if (!appDir) return []

    const routes = new Map<string, DevRoute>()
    const walk = (dir: string, segments: string[], depth: number) => {
        if (depth > 32) return
        let entries: fs.Dirent[]
        try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
        for (const entry of entries) {
            if (entry.isFile() && (PAGE_FILE.test(entry.name) || ROUTE_FILE.test(entry.name))) {
                const kind = PAGE_FILE.test(entry.name) ? "page" : "api"
                const routePath = "/" + segments.join("/")
                routes.set(`${kind}:${routePath}`, { path: routePath, kind, dynamic: segments.some((s) => s.startsWith("[")) })
            } else if (entry.isDirectory()) {
                const name = entry.name
                if (name.startsWith("_") || name.startsWith("@") || name === "node_modules" || /^\(\.+\)/.test(name)) continue
                const isGroup = name.startsWith("(") && name.endsWith(")")
                walk(path.join(dir, name), isGroup ? segments : [...segments, name], depth + 1)
            }
        }
    }
    walk(appDir, [], 0)
    return [...routes.values()].sort((a, b) =>
        a.kind !== b.kind ? (a.kind === "page" ? -1 : 1) : a.path.localeCompare(b.path))
}

export type DevServerInfo = {
    origin: string
    mode: string
    process: string
    restarts: number
    startedAt: number
}

export type DevIndicatorHost = {
    settings: DevSettingsStore
    builder: DevBuilder
    /** Opens a folder in the OS file manager (Electron shell.openPath). */
    openPath: (dir: string) => Promise<string>
    tools: DevTools
    appName: string
    projectDir: string
    capabilities: CapabilityConfig
    server: () => DevServerInfo | null
    /** Restarts the Next server (windows reload once it is back). */
    restartServer: () => Promise<void>
    log: DevLog
}

function packageVersion(fromDir: string, name: string): string | null {
    try {
        return createRequire(path.join(fromDir, "package.json"))(`${name}/package.json`).version ?? null
    } catch {
        return null
    }
}

const ownVersion = (() => {
    try {
        // dist/runtime/devIndicator.js → the package root.
        return createRequire(import.meta.url)("../../package.json").version as string
    } catch {
        return null
    }
})()

/** Registers the `nextop:dev:*` channels (called from createApp's `extend`). */
export function registerDevIndicator(api: NextOPExtensionApi, host: DevIndicatorHost) {
    const versions = {
        nextop: ownVersion,
        next: packageVersion(host.projectDir, "next"),
        react: packageVersion(host.projectDir, "react"),
        electron: process.versions.electron ?? null,
        chrome: process.versions.chrome ?? null,
        node: process.versions.node,
    }

    api.handle(`${DEV_CHANNEL_PREFIX}info`, (event) => {
        const role = api.roleOf(event.sender)
        const granted = host.capabilities[role] ?? DEFAULT_CAPABILITIES[role]
        const settings = host.settings.get()
        return {
            appName: host.appName,
            position: settings.position,
            settings: { position: settings.position, buildTarget: settings.buildTarget, devtoolsMode: settings.devtoolsMode },
            consoleErrors: host.tools.console.errorsTotal(),
            defaults: host.settings.defaults(),
            build: settings.build,
            building: host.builder.state().status === "running",
            versions,
            server: host.server(),
            window: { role, capabilities: granted === "*" ? "*" : [...granted] },
        }
    })

    api.handle(`${DEV_CHANNEL_PREFIX}log`, (event) => host.log.list(event.sender.id))

    api.handle(`${DEV_CHANNEL_PREFIX}routes`, () => scanAppRoutes(host.projectDir))

    api.handle(`${DEV_CHANNEL_PREFIX}settings`, (_event, patch: unknown) => {
        const next = patch === "reset" ? host.settings.reset() : host.settings.update(patch)
        return { position: next.position, buildTarget: next.buildTarget, devtoolsMode: next.devtoolsMode }
    })

    // Tools tab: processes, windows, store, console, deep links, permissions.
    api.handle(`${DEV_CHANNEL_PREFIX}tools`, async (_event, op: unknown, a?: unknown, b?: unknown) => {
        const tools = host.tools
        switch (op) {
            case "processes": return tools.processes()
            case "windows": return tools.windows()
            case "window": return tools.windowAction(a, b, host.settings.get().devtoolsMode)
            case "store": return tools.store.list()
            case "store-set": return tools.store.set(a, b)
            case "store-remove": return tools.store.remove(a, b)
            case "store-clear": return tools.store.clear(a)
            case "console": return tools.console.list()
            case "console-clear": return tools.console.clear()
            case "permissions": return tools.permissions.list()
            case "permissions-clear": return tools.permissions.clear()
            case "protocols": return tools.protocols()
            case "deep-link": return tools.openDeepLink(a)
            default: throw new Error(`Unknown tools operation "${String(op)}".`)
        }
    })

    api.handle(`${DEV_CHANNEL_PREFIX}build`, async (_event, op: unknown, target?: unknown) => {
        if (!host.settings.get().build) throw new Error("The Build tab is turned off (devIndicator.build: false).")
        switch (op) {
            case "state": return host.builder.state()
            case "start": return host.builder.start(target)
            case "cancel": return host.builder.cancel()
            case "open": {
                const dir = host.builder.state().outputDir
                if (!fs.existsSync(dir)) throw new Error(`${dir} does not exist yet.`)
                const error = await host.openPath(dir)
                if (error) throw new Error(error)
                return host.builder.state()
            }
            default: throw new Error(`Unknown build operation "${String(op)}".`)
        }
    })

    api.handle(`${DEV_CHANNEL_PREFIX}action`, (event, action: unknown) => {
        switch (action) {
            case "reload":
                event.sender.reload()
                return
            case "devtools":
                if (event.sender.isDevToolsOpened()) event.sender.closeDevTools()
                else event.sender.openDevTools({ mode: host.settings.get().devtoolsMode })
                return
            case "clear-calls":
                host.log.clear(event.sender.id)
                return
            case "restart-server":
                // Not awaited: the restart reloads this window, which would drop the reply.
                void host.restartServer()
                return
            default:
                throw new Error(`Unknown dev indicator action "${String(action)}".`)
        }
    })
}
