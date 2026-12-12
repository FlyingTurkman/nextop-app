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


// ── Dev indicator (devIndicator in nextop.config) ──────────────────────────────────────────────
// Drawn here, in the preload's isolated world, inside a closed shadow root: the page's scripts,
// styles and React tree never see it. The `nextop:dev:*` channels exist only under `nextop dev`;
// in production the first invoke fails and nothing is drawn. Pages can't call them (not in the
// allowlists above).

type DevPosition = "bottom-left" | "bottom-right" | "top-left" | "top-right"
type DevBuildTarget = "dir" | "installer"
type DevToolsMode = "detach" | "right" | "bottom"
type DevTool = "processes" | "windows" | "store" | "console" | "deeplinks" | "permissions"
type DevProcess = { pid: number | null, kind: string, detail: string, cpu: number, memoryMB: number }
type DevWindow = { id: number, title: string, url: string, role: string, main: boolean, focused: boolean, visible: boolean, devtools: boolean }
type DevStore = { file: string, entries: Array<{ key: string, value: string }>, secureKeys: string[] }
type DevConsoleEntry = { at: number, level: "error" | "warning", source: string, windowId: number | null, message: string, location?: string }
type DevPermissionEntry = { at: number, permission: string, origin: string, granted: boolean, source: string }
type DevInfo = {
    appName: string
    position: DevPosition
    settings: { position: DevPosition, buildTarget: DevBuildTarget, devtoolsMode: DevToolsMode }
    defaults: { position: DevPosition, buildTarget: DevBuildTarget, devtoolsMode: DevToolsMode }
    /** Console errors (all windows + server) since launch. */
    consoleErrors: number
    /** The Build tab is enabled (devIndicator.build). */
    build: boolean
    building: boolean
    versions: Record<string, string | null>
    server: { origin: string, mode: string, process: string, restarts: number, startedAt: number } | null
    window: { role: string, capabilities: string[] | "*" }
}
type DevLogEntry = { at: number, channel: string, detail?: string, ok: boolean, error?: string, durationMs: number }
type DevRoute = { path: string, kind: "page" | "api", dynamic: boolean }
type DevTab = "overview" | "routes" | "calls" | "tools" | "build" | "settings"
type DevBuildState = {
    status: "idle" | "running" | "succeeded" | "failed" | "cancelled"
    target: DevBuildTarget | null
    startedAt: number | null
    endedAt: number | null
    exitCode: number | null
    lines: string[]
    outputDir: string
}
type RouteSegment = { kind: "static" | "param" | "catchall" | "optional", name: string }

function parseRoute(pattern: string): RouteSegment[] {
    return pattern.split("/").filter(Boolean).map((segment): RouteSegment => {
        let m = /^\[\[\.\.\.(.+)\]\]$/.exec(segment)
        if (m) return { kind: "optional", name: m[1]! }
        m = /^\[\.\.\.(.+)\]$/.exec(segment)
        if (m) return { kind: "catchall", name: m[1]! }
        m = /^\[(.+)\]$/.exec(segment)
        if (m) return { kind: "param", name: m[1]! }
        return { kind: "static", name: segment }
    })
}

/** Param values of `pathname` for `pattern`, or null if it doesn't match. */
function matchRoute(pattern: string, pathname: string): Record<string, string> | null {
    const segments = parseRoute(pattern)
    const names: string[] = []
    let source = "^"
    for (const segment of segments) {
        if (segment.kind === "static") source += "/" + segment.name.replace(/[.*+?^${}()|[\]\\]/g, "\\type DevLogEntry = { at: number, channel: string, detail?: string, ok: boolean, error?: string, durationMs: number }")
        else {
            names.push(segment.name)
            source += segment.kind === "param" ? "/([^/]+)" : segment.kind === "catchall" ? "/(.+)" : "(?:/(.+))?"
        }
    }
    const match = new RegExp(source + "/?$").exec(pathname === "" ? "/" : pathname)
    if (!match || (segments.length === 0 && pathname !== "/" && pathname !== "")) return null
    const values: Record<string, string> = {}
    names.forEach((name, i) => {
        try { values[name] = decodeURIComponent(match[i + 1] ?? "") } catch { values[name] = match[i + 1] ?? "" }
    })
    return values
}

/** The URL for `pattern` with `values`, or null while a required param is empty. */
function buildRoute(pattern: string, values: Record<string, string>): string | null {
    const parts: string[] = []
    for (const segment of parseRoute(pattern)) {
        const value = (values[segment.name] ?? "").trim()
        if (segment.kind === "static") parts.push(segment.name)
        else if (segment.kind === "param") {
            if (!value) return null
            parts.push(encodeURIComponent(value))
        } else {
            const pieces = value.split("/").filter(Boolean).map(encodeURIComponent)
            if (!pieces.length && segment.kind === "catchall") return null
            parts.push(...pieces)
        }
    }
    return "/" + parts.join("/")
}

const DEV_STYLE = `
:host { all: initial; }
* { box-sizing: border-box; }
.wrap { position: fixed; z-index: 2147483647; font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: #e5e5e5; }
.bottom-left { left: 16px; bottom: 16px; } .bottom-right { right: 16px; bottom: 16px; }
.top-left { left: 16px; top: 16px; } .top-right { right: 16px; top: 16px; }
.badge { position: relative; width: 36px; height: 36px; border-radius: 50%; border: 1px solid rgba(255,255,255,.14);
  background: #0a0a0a; box-shadow: 0 4px 16px rgba(0,0,0,.45); cursor: pointer; display: grid; place-items: center; padding: 0; }
.badge:hover { border-color: rgba(249,115,22,.7); }
.logo { font: 900 15px/1 ui-sans-serif, system-ui, sans-serif; background: linear-gradient(135deg,#f97316,#facc15); -webkit-background-clip: text; background-clip: text; color: transparent; }
.dot { position: absolute; right: 1px; bottom: 1px; width: 9px; height: 9px; border-radius: 50%; background: #22c55e; border: 2px solid #0a0a0a; }
.dot.down { background: #ef4444; }
.dot.busy { background: #f97316; animation: pulse 1s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .35; } }
.seg { display: flex; gap: 0; margin-bottom: 8px; border: 1px solid rgba(255,255,255,.12); border-radius: 7px; overflow: hidden; }
.seg button, .corners button { flex: 1; padding: 6px 0; border: 0; background: #141414; color: #a3a3a3; font: 500 11px/1.2 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
.seg button + button { border-left: 1px solid rgba(255,255,255,.12); }
.seg button.on, .corners button.on { background: #1c1209; color: #fdba74; }
.seg button:disabled { cursor: default; opacity: .6; }
.corners { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.corners button { border: 1px solid rgba(255,255,255,.12); border-radius: 7px; text-transform: capitalize; }
.corners button.on { border-color: rgba(249,115,22,.5); }
.go.stop { border-color: rgba(239,68,68,.5); background: #1f0d0d; color: #fca5a5; }
.status { margin: 2px 0 6px; font-weight: 600; } .status.running { color: #fdba74; } .status.succeeded { color: #86efac; }
.status.failed { color: #fca5a5; } .status.cancelled { color: #a3a3a3; }
.out { max-height: 200px; overflow: auto; white-space: pre-wrap; word-break: break-word; background: #080808; border: 1px solid rgba(255,255,255,.08); border-radius: 7px; padding: 6px 8px; color: #a3a3a3; font-size: 10.5px; line-height: 1.5; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; }
.chipbtn { padding: 3px 9px; border-radius: 999px; border: 1px solid rgba(255,255,255,.12); background: #141414; color: #a3a3a3; font: 500 11px/1.4 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
.chipbtn:hover { color: #fff; } .chipbtn.on { background: #1c1209; color: #fdba74; border-color: rgba(249,115,22,.5); }
.prow { display: flex; gap: 8px; padding: 3px 0; border-top: 1px solid rgba(255,255,255,.04); align-items: baseline; }
.phead { color: #737373; font-size: 10px; text-transform: uppercase; letter-spacing: .06em; border-top: 0; }
.ptotal { font-weight: 600; color: #fff; border-top: 1px solid rgba(255,255,255,.12); }
.pk { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .pk b { font-weight: 600; color: #e5e5e5; }
.pn { width: 64px; text-align: right; flex: none; }
.pd { color: #737373; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
.wcard { padding: 7px 8px; margin-bottom: 6px; border: 1px solid rgba(255,255,255,.08); border-radius: 8px; background: #101010; }
.wcard.on { border-color: rgba(249,115,22,.4); }
.wact { display: flex; gap: 4px; margin-top: 6px; flex-wrap: wrap; }
.danger { color: #fca5a5; } .danger:hover { border-color: rgba(239,68,68,.6); }
.skey { flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #fdba74; }
.editor { padding: 6px 0 8px; display: flex; flex-direction: column; gap: 6px; }
textarea { min-height: 90px; resize: vertical; background: #080808; border: 1px solid rgba(255,255,255,.12); border-radius: 6px; color: #e5e5e5; font: 11px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace; padding: 6px 7px; outline: none; }
textarea:focus { border-color: rgba(249,115,22,.6); }
.ok.warn { background: #f59e0b; } .warnmsg { color: #fcd34d; margin: 2px 0 0 14px; word-break: break-word; }
.clamp { display: -webkit-box; -webkit-line-clamp: 6; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; }
.loc { margin-left: 14px; }
.gap { margin-top: 10px; }
.out::-webkit-scrollbar { width: 6px; } .out::-webkit-scrollbar-thumb { background: #262626; border-radius: 3px; }
.count { position: absolute; top: -5px; right: -7px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: #ef4444; color: #fff; font: 700 10px/18px ui-sans-serif, system-ui, sans-serif; text-align: center; }
.panel { position: absolute; width: 400px; max-height: min(520px, calc(100vh - 80px)); display: flex; flex-direction: column; overflow: hidden; border-radius: 12px;
  border: 1px solid rgba(255,255,255,.12); background: #0c0c0c; box-shadow: 0 12px 40px rgba(0,0,0,.55); }
.bottom-left .panel { left: 0; bottom: 46px; } .bottom-right .panel { right: 0; bottom: 46px; }
.top-left .panel { left: 0; top: 46px; } .top-right .panel { right: 0; top: 46px; }
.head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,.08); }
.head b { font-size: 13px; color: #fff; } .grow { flex: 1; }
.chip { display: inline-block; padding: 1px 7px; border-radius: 6px; border: 1px solid rgba(255,255,255,.12); color: #a3a3a3; font: 11px/1.6 ui-monospace, SFMono-Regular, Consolas, monospace; margin: 2px 4px 2px 0; }
.chip.accent { color: #fdba74; border-color: rgba(249,115,22,.4); }
.x { background: none; border: 0; color: #737373; font-size: 16px; cursor: pointer; padding: 0 2px; } .x:hover { color: #fff; }
section { padding: 10px 14px; border-bottom: 1px solid rgba(255,255,255,.06); }
h4 { margin: 0 0 6px; font: 600 10px/1 ui-sans-serif, system-ui, sans-serif; letter-spacing: .08em; text-transform: uppercase; color: #737373; }
.row { display: flex; justify-content: space-between; gap: 12px; padding: 1px 0; } .row span:first-child { color: #8a8a8a; }
.mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; }
.call { padding: 4px 0; border-top: 1px solid rgba(255,255,255,.04); } .call:first-child { border-top: 0; }
.call .line { display: flex; align-items: center; gap: 8px; }
.call .name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.call .meta { color: #737373; }
.ok { width: 6px; height: 6px; border-radius: 50%; background: #22c55e; flex: none; } .ok.fail { background: #ef4444; }
.err { color: #fca5a5; margin: 2px 0 0 14px; word-break: break-word; }
.empty { color: #737373; }
.actions { display: flex; gap: 6px; padding: 10px 14px; }
.actions button { flex: 1; padding: 6px 0; border-radius: 7px; border: 1px solid rgba(255,255,255,.12); background: #171717; color: #e5e5e5; font: 500 11px/1.2 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
.actions button:hover { border-color: rgba(249,115,22,.6); color: #fff; }
.sub { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
.cur { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #fdba74; }
.tabs { display: flex; gap: 0; padding: 0 8px; overflow-x: auto; scrollbar-width: none; flex: none; border-bottom: 1px solid rgba(255,255,255,.08); }
.tab { position: relative; flex: none; white-space: nowrap; background: none; border: 0; border-bottom: 2px solid transparent; color: #8a8a8a; padding: 8px 8px 7px; font: 500 12px/1 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
.tab:hover { color: #e5e5e5; } .tab.on { color: #fff; border-bottom-color: #f97316; }
.dotcount { display: inline-block; margin-left: 5px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: #ef4444; color: #fff; font: 700 10px/16px ui-sans-serif, system-ui, sans-serif; text-align: center; }
.body { overflow: auto; }
.list { max-height: 240px; overflow: auto; margin: 0 -6px; padding: 0 6px; }
.list::-webkit-scrollbar { width: 6px; } .list::-webkit-scrollbar-thumb { background: #262626; border-radius: 3px; }
[hidden] { display: none !important; }
.mini { padding: 1px 7px; border-radius: 6px; border: 1px solid rgba(255,255,255,.12); background: #171717; color: #a3a3a3; font: 11px/1.6 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
.mini:hover { color: #fff; border-color: rgba(249,115,22,.6); }
.mini:disabled { opacity: .4; cursor: default; } .mini:disabled:hover { color: #a3a3a3; border-color: rgba(255,255,255,.12); }
.goto { display: flex; gap: 6px; margin-bottom: 8px; }
input { flex: 1; min-width: 0; background: #171717; border: 1px solid rgba(255,255,255,.12); border-radius: 6px; color: #e5e5e5; font: 11px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; padding: 4px 7px; outline: none; }
input:focus { border-color: rgba(249,115,22,.6); }
.go { padding: 3px 10px; border-radius: 6px; border: 1px solid rgba(249,115,22,.5); background: #1c1209; color: #fdba74; font: 600 11px/1.4 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
.go:hover { background: #2a190b; }
.route { display: flex; align-items: center; gap: 8px; padding: 3px 6px; margin: 0 -6px; border-radius: 6px; cursor: pointer; }
.route:hover { background: #171717; }
.route.current { background: #1c1209; } .route.current .rp { color: #fdba74; }
.rp { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tag { font: 10px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; color: #737373; border: 1px solid rgba(255,255,255,.1); border-radius: 4px; padding: 0 5px; }
.tag.dyn { color: #c4b5fd; border-color: rgba(167,139,250,.35); }
.params { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 4px 0 6px 0; }
.params label { display: flex; align-items: center; gap: 4px; flex: 1 1 140px; color: #8a8a8a; font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; }
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
}

function ago(at: number): string {
    const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.round(seconds / 60)
    return minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`
}

function mountDevIndicator(info: DevInfo) {
    const host = document.createElement("nextop-dev-indicator")
    const root = host.attachShadow({ mode: "closed" })
    root.appendChild(el("style", undefined, DEV_STYLE))

    const wrap = el("div", `wrap ${info.position}`)
    const badge = el("button", "badge")
    badge.title = "NextOP dev tools"
    badge.appendChild(el("span", "logo", "N"))
    const dot = el("span", info.server ? "dot" : "dot down")
    const count = el("span", "count")
    count.hidden = true
    badge.append(dot, count)
    wrap.appendChild(badge)
    root.appendChild(wrap)

    let panel: HTMLDivElement | null = null
    let log: DevLogEntry[] = []
    let seenFailures = 0
    let routes: DevRoute[] = []
    /** Dynamic route whose param inputs are open, and what was typed (kept across re-renders). */
    let expanded: string | null = null
    /** Focus the first param input on the next render (only right after the user opened it). */
    let focusParams = false
    let tab: DevTab = "overview"
    /** Text of the routes tab's filter / path field (kept across re-renders). */
    let routeQuery = ""
    let buildState: DevBuildState | null = null
    let buildChoice: DevBuildTarget | null = null
    let buildError = ""
    /** Build output follows new lines unless the user scrolled up. */
    let buildStick = true
    let buildScroll = 0
    let tool: DevTool = "processes"
    const toolData: Partial<Record<DevTool, unknown>> = {}
    let toolMessage = ""
    let storeEdit: { key: string, value: string, isNew: boolean, focus?: boolean } | null = null
    let storeClearArmed: "plain" | null = null
    let deepLinkValue = ""
    let deepLinkResult = ""
    /** Console errors already seen (badge + Tools count only new ones). */
    let seenConsoleErrors = info.consoleErrors
    const isTyping = () => ["INPUT", "TEXTAREA"].includes(root.activeElement?.tagName ?? "")
    const cleanError = (error: unknown) => String(error).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, "")
    const typed: Record<string, Record<string, string>> = {}

    const navigate = (target: string) => {
        if (!target.startsWith("/") || target.startsWith("//")) return
        location.assign(target)
    }

    const failures = () => log.filter((entry) => !entry.ok).length
    const updateBadge = () => {
        const unseen = failures() - seenFailures + Math.max(0, info.consoleErrors - seenConsoleErrors)
        count.hidden = unseen <= 0
        count.textContent = String(unseen)
        badge.title = unseen > 0 ? `NextOP dev tools — ${unseen} new error(s) or rejected call(s)` : "NextOP dev tools"
    }

    const action = (name: string) => { ipcRenderer.invoke("nextop:dev:action", name).catch(() => {}) }

    const render = () => {
        if (!panel) return
        panel.replaceChildren()

        const head = el("div", "head")
        head.append(el("b", undefined, "NextOP"), el("span", "chip accent", `v${info.versions.nextop ?? "?"}`),
            el("span", "chip", info.server?.mode ?? "server down"), el("span", "grow"))
        const close = el("button", "x", "×")
        close.title = "Close"
        close.onclick = () => toggle(false)
        head.appendChild(close)
        panel.appendChild(head)

        // Tabs keep the panel short however many routes / calls there are.
        const unseen = failures() - seenFailures
        const tabs = el("div", "tabs")
        const tabDefs: Array<[DevTab, string, string?]> = [
            ["overview", "Overview"],
            ["routes", `Routes${routes.length ? ` ${routes.length}` : ""}`],
            ["calls", `Calls${log.length ? ` ${log.length}` : ""}`, unseen > 0 ? String(unseen) : undefined],
            ["tools", "Tools", info.consoleErrors - seenConsoleErrors > 0 ? String(info.consoleErrors - seenConsoleErrors) : undefined],
            ...(info.build ? [["build", buildState?.status === "running" ? "Build ●" : "Build"] as [DevTab, string]] : []),
            ["settings", "Settings"],
        ]
        for (const [id, label, badgeText] of tabDefs) {
            const button = el("button", id === tab ? "tab on" : "tab", label)
            if (badgeText) button.appendChild(el("span", "dotcount", badgeText))
            button.onclick = () => { tab = id; void refresh(); if (id === "tools") void loadTool() }
            tabs.appendChild(button)
        }
        panel.appendChild(tabs)

        const body = el("div", "body")
        if (tab === "build" && !info.build) tab = "overview"
        if (tab === "routes") renderRoutes(body)
        else if (tab === "build") renderBuild(body)
        else if (tab === "settings") renderSettings(body)
        else if (tab === "tools") renderTools(body)
        else if (tab === "calls") renderCalls(body)
        else renderOverview(body)
        panel.appendChild(body)

        const actions = el("div", "actions")
        for (const [label, name] of [["Reload", "reload"], ["DevTools", "devtools"], ["Restart server", "restart-server"]]) {
            const button = el("button", undefined, label)
            button.onclick = () => action(name)
            actions.appendChild(button)
        }
        panel.appendChild(actions)
    }

    const renderOverview = (body: HTMLElement) => {
        const server = el("section")
        server.appendChild(el("h4", undefined, "Next server"))
        const rows: Array<[string, string]> = info.server
            ? [["Origin", info.server.origin], ["Process", info.server.process],
                ["Up for", ago(info.server.startedAt)], ["Restarts", String(info.server.restarts)]]
            : [["Status", "not running"]]
        for (const [label, value] of rows) {
            const row = el("div", "row")
            row.append(el("span", undefined, label), el("span", "mono", value))
            server.appendChild(row)
        }
        body.appendChild(server)

        const windowSection = el("section")
        windowSection.appendChild(el("h4", undefined, "This window"))
        for (const [label, value] of [["Role", info.window.role], ["Route", location.pathname + location.search]]) {
            const row = el("div", "row")
            row.append(el("span", undefined, label), el("span", "mono", value))
            windowSection.appendChild(row)
        }
        const caps = el("div")
        if (info.window.capabilities === "*") caps.appendChild(el("span", "chip accent", "* all capabilities"))
        else if (info.window.capabilities.length === 0) caps.appendChild(el("span", "empty", "no capabilities"))
        else for (const capability of info.window.capabilities) caps.appendChild(el("span", "chip", capability))
        windowSection.appendChild(caps)
        body.appendChild(windowSection)

        const versions = el("section")
        versions.appendChild(el("h4", undefined, "Versions"))
        const list = el("div")
        for (const [name, version] of Object.entries(info.versions)) {
            if (name !== "nextop" && version) list.appendChild(el("span", "chip", `${name} ${version}`))
        }
        versions.appendChild(list)
        body.appendChild(versions)
    }

    const renderCalls = (body: HTMLElement) => {
        const calls = el("section")
        const head = el("div", "sub")
        const failed = failures()
        head.appendChild(el("span", "grow empty", log.length ? `${log.length} call(s)${failed ? `, ${failed} failed` : ""}` : ""))
        const clear = el("button", "mini", "Clear")
        clear.title = "Clear this window's call list"
        clear.disabled = log.length === 0
        clear.onclick = () => {
            ipcRenderer.invoke("nextop:dev:action", "clear-calls").catch(() => {})
            log = []
            seenFailures = 0
            updateBadge()
            render()
        }
        head.appendChild(clear)
        calls.appendChild(head)
        if (log.length === 0) calls.appendChild(el("div", "empty", "No IPC or server calls yet."))
        const list = el("div", "list")
        for (const entry of log) {
            const call = el("div", "call")
            const line = el("div", "line")
            line.append(el("span", entry.ok ? "ok" : "ok fail"), el("span", "name mono", entry.detail ? `${entry.channel} · ${entry.detail}` : entry.channel),
                el("span", "meta mono", `${entry.durationMs}ms · ${ago(entry.at)}`))
            call.appendChild(line)
            if (entry.error) call.appendChild(el("div", "err mono", entry.error))
            list.appendChild(call)
        }
        calls.appendChild(list)
        body.appendChild(calls)
    }

    // Routes: one field to filter the list or type a path; click a static route to open it, a
    // dynamic one asks for its params.
    const renderRoutes = (body: HTMLElement) => {
        const section = el("section")

        const current = el("div", "sub")
        current.append(el("span", "cur mono", location.pathname + location.search))
        const back = el("button", "mini", "← Back")
        back.title = "Previous page"
        back.onclick = () => history.back()
        current.appendChild(back)
        section.appendChild(current)

        const goto = el("div", "goto")
        const field = el("input")
        field.value = routeQuery
        field.placeholder = "Filter routes, or type /a/path and Enter"
        field.spellcheck = false
        const go = el("button", "go", "Go")
        goto.append(field, go)
        section.appendChild(goto)

        const list = el("div", "list")
        const rowsByRoute: Array<[DevRoute, HTMLElement, HTMLElement | null]> = []
        if (routes.length === 0) list.appendChild(el("div", "empty", "No app/ routes found."))
        for (const route of routes) {
            const isCurrent = route.kind === "page" && matchRoute(route.path, location.pathname) !== null
            const row = el("div", isCurrent ? "route current" : "route")
            row.title = route.dynamic ? "Fill in the params" : `Open ${route.path}`
            row.append(el("span", "rp mono", route.path))
            if (route.dynamic) row.appendChild(el("span", "tag dyn", "dynamic"))
            if (route.kind === "api") row.appendChild(el("span", "tag", "api"))
            row.onclick = () => {
                if (!route.dynamic) return navigate(route.path)
                expanded = expanded === route.path ? null : route.path
                focusParams = expanded !== null
                render()
            }
            list.appendChild(row)

            let params: HTMLElement | null = null
            if (route.dynamic && expanded === route.path) {
                const values = typed[route.path] ??= { ...(matchRoute(route.path, location.pathname) ?? {}) }
                params = el("div", "params")
                const submit = () => {
                    const target = buildRoute(route.path, values)
                    if (target) navigate(target)
                }
                let first: HTMLInputElement | null = null
                for (const segment of parseRoute(route.path)) {
                    if (segment.kind === "static") continue
                    const label = el("label")
                    label.appendChild(el("span", undefined, segment.kind === "param" ? segment.name : `...${segment.name}`))
                    const input = el("input")
                    input.value = values[segment.name] ?? ""
                    input.placeholder = segment.kind === "param" ? "value" : segment.kind === "catchall" ? "a/b/c" : "optional a/b"
                    input.spellcheck = false
                    input.oninput = () => { values[segment.name] = input.value }
                    input.onkeydown = (event) => { if (event.key === "Enter") submit() }
                    label.appendChild(input)
                    params.appendChild(label)
                    first ??= input
                }
                const open = el("button", "go", "Go")
                open.onclick = submit
                params.appendChild(open)
                list.appendChild(params)
                if (focusParams) {
                    focusParams = false
                    const focusTarget = first as HTMLInputElement | null
                    setTimeout(() => focusTarget?.focus(), 0)
                }
            }
            rowsByRoute.push([route, row, params])
        }
        section.appendChild(list)
        body.appendChild(section)

        // Filter in place (no re-render, so the field keeps focus while typing).
        const visible = () => rowsByRoute.filter(([, row]) => !row.hidden)
        const applyFilter = () => {
            const query = routeQuery.trim().toLowerCase()
            const filter = query.startsWith("/") ? query.split("?")[0]! : query
            for (const [route, row, params] of rowsByRoute) {
                const show = !filter || route.path.toLowerCase().includes(filter) ||
                    (filter.startsWith("/") && route.kind === "page" && matchRoute(route.path, filter) !== null)
                row.hidden = !show
                if (params) params.hidden = !show
            }
        }
        const submitField = () => {
            const value = routeQuery.trim()
            if (value.startsWith("/")) return navigate(value)
            const only = visible()
            if (only.length === 1) only[0]![1].click()
        }
        field.oninput = () => { routeQuery = field.value; applyFilter() }
        field.onkeydown = (event) => { if (event.key === "Enter") submitField() }
        go.onclick = submitField
        applyFilter()
    }

    // ── Tools: desktop-side views Chrome DevTools doesn't have ─────────────────────────────────
    const TOOLS: Array<[DevTool, string]> = [
        ["processes", "Processes"], ["windows", "Windows"], ["store", "Store"],
        ["console", "Console"], ["deeplinks", "Deep links"], ["permissions", "Permissions"],
    ]

    const loadTool = async (name: DevTool = tool) => {
        const op = name === "deeplinks" ? "protocols" : name
        try {
            toolData[name] = await ipcRenderer.invoke("nextop:dev:tools", op)
        } catch (error) {
            toolMessage = cleanError(error)
        }
        if (name === "console") seenConsoleErrors = info.consoleErrors
        if (panel && tab === "tools" && name === tool && !isTyping()) render()
    }

    const toolCall = async (op: string, ...args: unknown[]) => {
        try {
            const result = await ipcRenderer.invoke("nextop:dev:tools", op, ...args)
            toolMessage = ""
            return { ok: true as const, result }
        } catch (error) {
            toolMessage = cleanError(error)
            return { ok: false as const }
        }
    }

    const renderTools = (body: HTMLElement) => {
        const section = el("section")
        const nav = el("div", "chips")
        for (const [id, label] of TOOLS) {
            const button = el("button", id === tool ? "chipbtn on" : "chipbtn", label)
            if (id === "console") {
                const fresh = info.consoleErrors - seenConsoleErrors
                if (fresh > 0) button.appendChild(el("span", "dotcount", String(fresh)))
            }
            button.onclick = () => { tool = id; toolMessage = ""; storeEdit = null; render(); void loadTool(id) }
            nav.appendChild(button)
        }
        section.appendChild(nav)
        if (toolMessage) section.appendChild(el("div", "err mono", toolMessage))

        const view = el("div")
        const data = toolData[tool]
        if (data === undefined) view.appendChild(el("div", "empty", "Loading…"))
        else if (tool === "processes") renderProcesses(view, data as DevProcess[])
        else if (tool === "windows") renderWindows(view, data as DevWindow[])
        else if (tool === "store") renderStore(view, data as DevStore)
        else if (tool === "console") renderConsole(view, data as DevConsoleEntry[])
        else if (tool === "deeplinks") renderDeepLinks(view, data as string[])
        else renderPermissions(view, data as DevPermissionEntry[])
        section.appendChild(view)
        body.appendChild(section)
    }

    const renderProcesses = (view: HTMLElement, rows: DevProcess[]) => {
        const sorted = [...rows].sort((a, b) => b.memoryMB - a.memoryMB)
        const table = el("div", "list")
        const head = el("div", "prow phead")
        head.append(el("span", "pk", "Process"), el("span", "pn", "CPU"), el("span", "pn", "Memory"))
        table.appendChild(head)
        for (const row of sorted) {
            const line = el("div", "prow")
            const name = el("span", "pk")
            name.append(el("b", undefined, row.kind), el("span", "pd", row.detail ? ` ${row.detail}` : ""))
            name.title = `${row.kind}${row.detail ? ` — ${row.detail}` : ""}${row.pid ? ` (pid ${row.pid})` : ""}`
            line.append(name, el("span", "pn mono", `${row.cpu.toFixed(1)}%`), el("span", "pn mono", `${row.memoryMB.toFixed(0)} MB`))
            table.appendChild(line)
        }
        const total = el("div", "prow ptotal")
        total.append(el("span", "pk", "Total"),
            el("span", "pn mono", `${sorted.reduce((sum, r) => sum + r.cpu, 0).toFixed(1)}%`),
            el("span", "pn mono", `${sorted.reduce((sum, r) => sum + r.memoryMB, 0).toFixed(0)} MB`))
        table.appendChild(total)
        view.appendChild(table)
        view.appendChild(el("div", "empty", "CPU is per core, since the last refresh (2s). Turbopack's worker processes aren't included."))
    }

    const renderWindows = (view: HTMLElement, windows: DevWindow[]) => {
        const list = el("div", "list")
        for (const w of windows) {
            const card = el("div", w.focused ? "wcard on" : "wcard")
            const top = el("div", "line")
            top.append(el("span", "name", w.title || "(untitled)"), el("span", w.main ? "chip accent" : "chip", w.role))
            if (!w.visible) top.appendChild(el("span", "chip", "hidden"))
            card.appendChild(top)
            card.appendChild(el("div", "pd mono", w.url))
            const actions = el("div", "wact")
            for (const [label, action] of [["Focus", "focus"], ["Reload", "reload"], [w.devtools ? "Close DevTools" : "DevTools", "devtools"], ["Close", "close"]] as const) {
                const button = el("button", "mini", label)
                if (action === "close" && w.main) { button.disabled = true; button.title = "Closing the main window quits the app" }
                button.onclick = async () => { await toolCall("window", w.id, action); void loadTool("windows") }
                actions.appendChild(button)
            }
            card.appendChild(actions)
            list.appendChild(card)
        }
        view.appendChild(list)
    }

    const renderStore = (view: HTMLElement, store: DevStore) => {
        const head = el("div", "sub")
        head.appendChild(el("span", "grow empty", `useStore · ${store.entries.length} key(s)`))
        const add = el("button", "mini", "+ Add")
        add.onclick = () => { storeEdit = { key: "", value: "\"\"", isNew: true, focus: true }; render() }
        head.appendChild(add)
        const clear = el("button", "mini", storeClearArmed === "plain" ? "Sure? Clear all" : "Clear all")
        clear.disabled = store.entries.length === 0
        clear.onclick = async () => {
            if (storeClearArmed !== "plain") { storeClearArmed = "plain"; return render() }
            storeClearArmed = null
            await toolCall("store-clear", "plain")
            void loadTool("store")
        }
        head.appendChild(clear)
        view.appendChild(head)

        const editor = (initialKey: string, isNew: boolean) => {
            const box = el("div", "editor")
            const keyInput = el("input")
            keyInput.placeholder = "key"
            keyInput.value = storeEdit!.key
            keyInput.disabled = !isNew
            keyInput.oninput = () => { storeEdit!.key = keyInput.value }
            const area = el("textarea")
            area.value = storeEdit!.value
            area.spellcheck = false
            area.oninput = () => { storeEdit!.value = area.value }
            const row = el("div", "wact")
            const save = el("button", "go", "Save")
            save.onclick = async () => {
                const { ok } = await toolCall("store-set", storeEdit!.key, storeEdit!.value)
                if (ok) storeEdit = null
                void loadTool("store")
            }
            const cancel = el("button", "mini", "Cancel")
            cancel.onclick = () => { storeEdit = null; toolMessage = ""; render() }
            row.append(save, cancel)
            if (!isNew) {
                const remove = el("button", "mini danger", "Delete")
                remove.onclick = async () => { await toolCall("store-remove", "plain", initialKey); storeEdit = null; void loadTool("store") }
                row.appendChild(remove)
            }
            box.append(keyInput, area, row)
            // Only when it was just opened: later re-renders must not take focus from the page.
            if (storeEdit!.focus) {
                storeEdit!.focus = false
                setTimeout(() => (isNew ? keyInput : area).focus(), 0)
            }
            return box
        }

        const list = el("div", "list")
        if (storeEdit?.isNew) list.appendChild(editor("", true))
        if (store.entries.length === 0 && !storeEdit) list.appendChild(el("div", "empty", "Empty. Values written with useStore show up here."))
        for (const entry of store.entries) {
            if (storeEdit && !storeEdit.isNew && storeEdit.key === entry.key) {
                list.appendChild(editor(entry.key, false))
                continue
            }
            const row = el("div", "route")
            row.title = "Edit"
            row.append(el("span", "skey mono", entry.key), el("span", "rp pd mono", entry.value.replace(/\s+/g, " ")))
            row.onclick = () => { storeEdit = { key: entry.key, value: entry.value, isNew: false, focus: true }; render() }
            list.appendChild(row)
        }
        view.appendChild(list)

        const secure = el("div")
        secure.appendChild(el("h4", "gap", `useSecureStore · ${store.secureKeys.length} key(s) — values stay encrypted`))
        if (store.secureKeys.length === 0) secure.appendChild(el("div", "empty", "No secure keys."))
        for (const key of store.secureKeys) {
            const row = el("div", "route")
            row.append(el("span", "rp mono", key))
            const remove = el("button", "mini danger", "Delete")
            remove.onclick = async (event) => { event.stopPropagation(); await toolCall("store-remove", "secure", key); void loadTool("store") }
            row.appendChild(remove)
            secure.appendChild(row)
        }
        view.appendChild(secure)
        view.appendChild(el("div", "empty", store.file))
    }

    const renderConsole = (view: HTMLElement, entries: DevConsoleEntry[]) => {
        const head = el("div", "sub")
        const errors = entries.filter((e) => e.level === "error").length
        head.appendChild(el("span", "grow empty", `${errors} error(s), ${entries.length - errors} warning(s) — all windows + Next server`))
        const clear = el("button", "mini", "Clear")
        clear.disabled = entries.length === 0
        clear.onclick = async () => { await toolCall("console-clear"); void loadTool("console") }
        head.appendChild(clear)
        view.appendChild(head)
        const list = el("div", "list")
        if (entries.length === 0) list.appendChild(el("div", "empty", "No warnings or errors."))
        for (const entry of entries) {
            const item = el("div", "call")
            const line = el("div", "line")
            line.append(el("span", entry.level === "error" ? "ok fail" : "ok warn"), el("span", "name", entry.source), el("span", "meta mono", ago(entry.at)))
            item.appendChild(line)
            item.appendChild(el("div", entry.level === "error" ? "err mono clamp" : "warnmsg mono clamp", entry.message))
            if (entry.location) item.appendChild(el("div", "pd mono loc", entry.location))
            list.appendChild(item)
        }
        view.appendChild(list)
    }

    const renderDeepLinks = (view: HTMLElement, protocols: string[]) => {
        if (protocols.length === 0) {
            view.appendChild(el("div", "empty", "The app registers no URL schemes. Add one to nextop.config.ts, e.g. protocols: [\"myapp\"], then read links with useDeepLink()."))
            return
        }
        view.appendChild(el("div", "empty", `Sends a link to the app as if the OS had opened it (useDeepLink). Schemes: ${protocols.map((p) => `${p}://`).join(", ")}`))
        const row = el("div", "goto gap")
        const input = el("input")
        input.value = deepLinkValue || `${protocols[0]}://`
        input.spellcheck = false
        input.oninput = () => { deepLinkValue = input.value }
        const send = el("button", "go", "Send")
        const submit = async () => {
            deepLinkValue = input.value
            const { ok } = await toolCall("deep-link", input.value.trim())
            deepLinkResult = ok ? `✔ Sent ${input.value.trim()}` : ""
            render()
        }
        send.onclick = submit
        input.onkeydown = (event) => { if (event.key === "Enter") void submit() }
        row.append(input, send)
        view.appendChild(row)
        if (deepLinkResult) view.appendChild(el("div", "status succeeded", deepLinkResult))
    }

    const renderPermissions = (view: HTMLElement, entries: DevPermissionEntry[]) => {
        const head = el("div", "sub")
        const denied = entries.filter((e) => !e.granted).length
        head.appendChild(el("span", "grow empty", `${entries.length} request(s), ${denied} denied`))
        const clear = el("button", "mini", "Clear")
        clear.disabled = entries.length === 0
        clear.onclick = async () => { await toolCall("permissions-clear"); void loadTool("permissions") }
        head.appendChild(clear)
        view.appendChild(head)
        const list = el("div", "list")
        if (entries.length === 0) list.appendChild(el("div", "empty", "No permission requests yet (camera, microphone, geolocation, notifications, …)."))
        for (const entry of entries) {
            const item = el("div", "call")
            const line = el("div", "line")
            line.append(el("span", entry.granted ? "ok" : "ok fail"), el("span", "name mono", entry.permission),
                el("span", "meta mono", `${entry.granted ? "granted" : "denied"} · ${ago(entry.at)}`))
            item.appendChild(line)
            item.appendChild(el("div", "pd mono loc", `${entry.source} — ${entry.origin}`))
            list.appendChild(item)
        }
        view.appendChild(list)
        if (denied) view.appendChild(el("div", "empty", "Denied by default. Grant a permission in nextop.config.ts → security.permissions."))
    }

    // Build: `nextop build` (or --dir) run by the main process; output streams in by polling.
    const renderBuild = (body: HTMLElement) => {
        const section = el("section")
        const state = buildState
        const running = state?.status === "running"
        buildChoice ??= info.settings.buildTarget

        const targets = el("div", "seg")
        for (const [id, label, hint] of [
            ["dir", "Folder (fast)", "nextop build --dir: an unpacked app folder, no installer"],
            ["installer", "Installer", "nextop build: the full package for distribution"],
        ] as const) {
            const button = el("button", buildChoice === id ? "on" : undefined, label)
            button.title = hint
            button.disabled = running
            button.onclick = () => { buildChoice = id; render() }
            targets.appendChild(button)
        }
        section.appendChild(targets)

        const controls = el("div", "goto")
        const main = el("button", running ? "go stop" : "go", running ? "Cancel build" : "Build")
        main.onclick = async () => {
            try {
                buildState = await ipcRenderer.invoke("nextop:dev:build", running ? "cancel" : "start", buildChoice) as DevBuildState
                buildStick = true
            } catch (error) {
                buildError = String(error).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, "")
            }
            render()
        }
        controls.appendChild(main)
        if (state && state.status !== "idle" && !running) {
            const open = el("button", "mini", "Open output folder")
            open.title = state.outputDir
            open.onclick = () => {
                ipcRenderer.invoke("nextop:dev:build", "open").catch((error) => { buildError = String(error); render() })
            }
            controls.appendChild(open)
        }
        section.appendChild(controls)

        if (state && state.status !== "idle") {
            const seconds = Math.round(((state.endedAt ?? Date.now()) - (state.startedAt ?? Date.now())) / 1000)
            const took = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`
            const text = {
                running: `Building (${state.target === "dir" ? "folder" : "installer"})… ${took}`,
                succeeded: `✔ Built in ${took}`,
                failed: `✖ Build failed after ${took}`,
                cancelled: `Build cancelled after ${took}`,
            }[state.status]
            section.appendChild(el("div", `status ${state.status}`, text))
        } else {
            section.appendChild(el("div", "empty", "Packages the app with electron-builder (next build, Electron compile, standalone server). The dev server keeps running."))
        }
        if (buildError) section.appendChild(el("div", "err mono", buildError))

        if (state && state.lines.length) {
            const output = el("div", "out mono")
            output.textContent = state.lines.join("\n")
            output.onscroll = () => {
                buildStick = output.scrollTop + output.clientHeight >= output.scrollHeight - 8
                buildScroll = output.scrollTop
            }
            section.appendChild(output)
            setTimeout(() => { output.scrollTop = buildStick ? output.scrollHeight : buildScroll }, 0)
        }
        body.appendChild(section)
    }

    // Settings: saved per app (userData) over the devIndicator values in nextop.config.ts.
    const renderSettings = (body: HTMLElement) => {
        const save = async (patch: unknown) => {
            try {
                const next = await ipcRenderer.invoke("nextop:dev:settings", patch) as DevInfo["settings"]
                info.settings = next
                info.position = next.position
                wrap.className = `wrap ${next.position}`
                buildChoice = next.buildTarget
            } catch { /* keep the old values */ }
            render()
        }

        const position = el("section")
        position.appendChild(el("h4", undefined, "Badge position"))
        const grid = el("div", "corners")
        for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"] as const) {
            const button = el("button", info.settings.position === corner ? "on" : undefined, corner.replace("-", " "))
            button.onclick = () => save({ position: corner })
            grid.appendChild(button)
        }
        position.appendChild(grid)
        body.appendChild(position)

        if (info.build) {
            const target = el("section")
            target.appendChild(el("h4", undefined, "Default build"))
            const seg = el("div", "seg")
            for (const [id, label] of [["dir", "Folder (fast)"], ["installer", "Installer"]] as const) {
                const button = el("button", info.settings.buildTarget === id ? "on" : undefined, label)
                button.onclick = () => save({ buildTarget: id })
                seg.appendChild(button)
            }
            target.appendChild(seg)
            body.appendChild(target)
        }

        const devtools = el("section")
        devtools.appendChild(el("h4", undefined, "DevTools opens"))
        const dock = el("div", "seg")
        for (const [id, label] of [["detach", "Own window"], ["right", "Docked right"], ["bottom", "Docked bottom"]] as const) {
            const button = el("button", info.settings.devtoolsMode === id ? "on" : undefined, label)
            button.onclick = () => save({ devtoolsMode: id })
            dock.appendChild(button)
        }
        devtools.appendChild(dock)
        body.appendChild(devtools)

        const reset = el("section")
        const line = el("div", "sub")
        const defaults = info.defaults
        line.appendChild(el("span", "grow empty", `Config: ${defaults.position}${info.build ? `, ${defaults.buildTarget}` : ""}, devtools ${defaults.devtoolsMode}`))
        const button = el("button", "mini", "Reset to config")
        button.disabled = defaults.position === info.settings.position && defaults.buildTarget === info.settings.buildTarget &&
            defaults.devtoolsMode === info.settings.devtoolsMode
        button.onclick = () => save("reset")
        line.appendChild(button)
        reset.appendChild(line)
        reset.appendChild(el("div", "empty", "Saved for this app in userData. Defaults and the Build tab itself: devIndicator in nextop.config.ts."))
        body.appendChild(reset)
    }

    const refresh = async () => {
        try {
            const [nextInfo, nextLog, nextRoutes] = await Promise.all([
                ipcRenderer.invoke("nextop:dev:info") as Promise<DevInfo | null>,
                ipcRenderer.invoke("nextop:dev:log") as Promise<DevLogEntry[]>,
                panel && tab === "routes" ? ipcRenderer.invoke("nextop:dev:routes") as Promise<DevRoute[]> : Promise.resolve(routes),
            ])
            if (nextInfo) info = nextInfo
            log = Array.isArray(nextLog) ? nextLog : []
            routes = Array.isArray(nextRoutes) ? nextRoutes : []
            if (info.build && ((panel && tab === "build") || info.building || buildState?.status === "running")) {
                buildState = await ipcRenderer.invoke("nextop:dev:build", "state") as DevBuildState
            }
            if (wrap.className !== `wrap ${info.position}`) wrap.className = `wrap ${info.position}`
            dot.className = !info.server ? "dot down" : info.building || buildState?.status === "running" ? "dot busy" : "dot"
        } catch {
            dot.className = "dot down"
        }
        if (panel && tab === "calls") seenFailures = failures()
        // Live tools (not the store: it's edited, and changes only through its own buttons).
        if (panel && tab === "tools" && tool !== "store" && tool !== "deeplinks") void loadTool()
        updateBadge()
        // Don't rebuild the panel under the user's cursor while they type a path or a param.
        if (!isTyping()) render()
    }

    const toggle = (open = !panel) => {
        if (open && !panel) {
            panel = el("div", "panel")
            wrap.appendChild(panel)
            void refresh()
        } else if (!open && panel) {
            panel.remove()
            panel = null
        }
    }
    badge.onclick = () => toggle()

    // Close on a click anywhere outside the indicator, and on Escape. Events from inside the closed
    // shadow root reach the document retargeted to the host, so the host is in their path.
    document.addEventListener("pointerdown", (event) => {
        if (panel && !event.composedPath().includes(host)) toggle(false)
    }, true)
    document.addEventListener("keydown", (event) => {
        if (panel && event.key === "Escape") toggle(false)
    }, true)

    const attach = () => { if (!host.isConnected && document.body) document.body.appendChild(host) }
    attach()
    void refresh()
    // Re-attach if a root-layout change replaced <body>; poll the log for the failure count.
    setInterval(() => { attach(); void refresh() }, 2000)
}

function startDevIndicator() {
    ipcRenderer.invoke("nextop:dev:info").then(
        (info: DevInfo | null) => { if (info) mountDevIndicator(info) },
        () => { /* not `nextop dev`, or the indicator is off */ },
    )
}

// After load, so the badge is added once React has hydrated the document.
if (document.readyState === "complete") startDevIndicator()
else window.addEventListener("load", startDevIndicator, { once: true })
