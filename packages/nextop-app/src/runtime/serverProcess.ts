/**
 * Entry point of the Next.js server's Electron utility process (forked by createApp).
 *
 * Running Next outside the main process means a slow SSR render or Server Action can't freeze
 * window management, menus or IPC, and a crash only takes down this process (the runtime restarts
 * it). The main process sends one `start` message; this process answers `ready` (with the port)
 * or `error`. RPC messages from `nextop-app/server` share the same port.
 *
 * Production builds made with `output: 'standalone'` are served from `.next/standalone` (its own
 * traced node_modules, no full `next` install needed), which also works from inside app.asar.
 */
import http from "http"
import fs from "fs"
import path from "path"
import { AsyncLocalStorage } from "async_hooks"
import { createRequire } from "module"
import { pathToFileURL } from "url"
import { createRequestGuard, resolveRequestCaller } from "./requestGuard.js"

type StartMessage = {
    type: "start"
    dir: string
    dev: boolean
    token: string
    roleKey?: string
    preferredPort: number
}

type ParentPort = {
    postMessage: (message: unknown) => void
    on: (event: "message", listener: (message: { data: any }) => void) => void
}

/** Per-request context read by `nextop-app/server` (getRequestRole / getRequestWindowId, RPC). */
export type RequestContext = { role: string | null, windowId: number | null }
const REQUEST_CONTEXT_KEY = Symbol.for("nextop.server.requestContext")
const requestContext = new AsyncLocalStorage<RequestContext>()
;(globalThis as unknown as Record<symbol, unknown>)[REQUEST_CONTEXT_KEY] = requestContext

/**
 * The channel to the main process: Electron's parentPort in a utility process, or the Node IPC
 * channel when createApp started a Node child instead (dev on Windows, see `forkServerProcess`).
 */
function connectParent(): ParentPort {
    const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
    if (parentPort) return parentPort
    if (typeof process.send === "function") {
        // Don't outlive the app if Electron goes away without killing us.
        process.on("disconnect", () => process.exit(0))
        return {
            postMessage: (message) => { if (process.connected) process.send!(message) },
            on: (_event, listener) => { process.on("message", (data) => listener({ data })) },
        }
    }
    throw new Error("NextOP: serverProcess must be started by createApp (utilityProcess.fork or child_process.fork).")
}
const port: ParentPort = connectParent()
// nextop-app/server reads the port from here. A global (not process.send) so that Next's own
// worker processes, which have an IPC channel of their own, never mistake it for ours.
;(globalThis as unknown as Record<symbol, unknown>)[Symbol.for("nextop.server.parentPort")] = port

type NextFactory = (options: Record<string, unknown>) => any

/** Loads `next` relative to `baseDir` (the app, or the standalone folder with its traced node_modules). */
async function loadNext(baseDir: string): Promise<NextFactory> {
    const requireFromBase = createRequire(path.join(baseDir, "package.json"))
    const mod = await import(pathToFileURL(requireFromBase.resolve("next")).href)
    const candidate = mod.default ?? mod
    return typeof candidate === "function" ? candidate : candidate.default
}

/**
 * Where the app sits inside `.next/standalone`: the root, or `<relativeAppDir>` when Next traced
 * from a workspace root (monorepos, linked packages). Written by `nextop build` / `nextop start`.
 */
function standaloneAppDir(standaloneRoot: string): string {
    try {
        const { appDir } = JSON.parse(fs.readFileSync(path.join(standaloneRoot, "nextop-server.json"), "utf8"))
        if (typeof appDir === "string" && !appDir.split(/[\\/]/).includes("..")) return appDir
    } catch {
        // No marker: a single-package app, served from the standalone root.
    }
    return ""
}

/**
 * The `next()` options for this launch. Production prefers `.next/standalone` when the app was
 * built with `output: 'standalone'`; its server config comes from required-server-files.json,
 * exactly like the generated standalone server.js does.
 */
function resolveServer(dir: string, dev: boolean): { baseDir: string, options: Record<string, unknown> } {
    if (!dev) {
        const standaloneRoot = path.join(dir, ".next", "standalone")
        const standaloneDir = path.join(standaloneRoot, standaloneAppDir(standaloneRoot))
        const serverFiles = path.join(standaloneDir, ".next", "required-server-files.json")
        if (fs.existsSync(serverFiles)) {
            const { config } = JSON.parse(fs.readFileSync(serverFiles, "utf8"))
            process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config)
            return { baseDir: standaloneDir, options: { dir: standaloneDir, dev: false, conf: config, customServer: true } }
        }
    }
    return { baseDir: dir, options: { dir, dev } }
}

function listen(server: http.Server, preferredPort: number): Promise<number> {
    return new Promise((resolve, reject) => {
        const tryListen = (candidate: number, isRetry: boolean) => {
            const onError = (error: NodeJS.ErrnoException) => {
                server.removeListener("error", onError)
                if (!isRetry && error.code === "EADDRINUSE") tryListen(0, true)
                else reject(error)
            }
            server.once("error", onError)
            // 127.0.0.1 only: never reachable from the LAN.
            server.listen(candidate, "127.0.0.1", () => {
                server.removeListener("error", onError)
                const address = server.address()
                resolve(typeof address === "object" && address ? address.port : candidate)
            })
        }
        tryListen(preferredPort, false)
    })
}

async function start({ dir, dev, token, roleKey, preferredPort }: StartMessage) {
    const { baseDir, options } = resolveServer(dir, dev)
    const next = await loadNext(baseDir)
    const app = next(options)
    const handler = app.getRequestHandler()
    await app.prepare()

    let boundPort = 0
    const guard = createRequestGuard(() => boundPort, token)

    const server = http.createServer((req, res) => {
        const verdict = guard.checkRequest(req.headers)
        if (!verdict.ok) {
            res.writeHead(403, { "content-type": "text/plain" })
            // Typically someone opening the address in a browser: only the app's own windows get in.
            res.end(`Forbidden: ${verdict.reason}.\n\nThis server belongs to a NextOP desktop app and only answers its windows. Open the app instead of the browser.\n`)
            return
        }
        // Server Actions / Route Handlers run inside this context, so desktop calls they make are
        // checked against the capabilities of the window that sent the request.
        const caller = resolveRequestCaller(req.headers, roleKey)
        requestContext.run({ role: caller?.role ?? null, windowId: caller?.windowId ?? null }, () => handler(req, res))
    })
    // Registered before Next attaches its own upgrade handler, so it runs first.
    server.on("upgrade", (req, socket) => {
        if (!guard.checkUpgrade(req.headers).ok) socket.destroy()
    })

    boundPort = await listen(server, preferredPort)
    port.postMessage({ type: "ready", port: boundPort, standalone: baseDir !== dir })
}

// CPU / memory of this process for the dev indicator's Processes view (CPU % since the last sample).
let lastCpu = process.cpuUsage()
let lastCpuAt = Date.now()
port.on("message", ({ data }) => {
    if (data?.type !== "stats") return
    const cpu = process.cpuUsage(lastCpu)
    const now = Date.now()
    const elapsedMs = Math.max(1, now - lastCpuAt)
    lastCpu = process.cpuUsage()
    lastCpuAt = now
    port.postMessage({
        type: "stats-result",
        id: data.id,
        pid: process.pid,
        rssKB: Math.round(process.memoryUsage().rss / 1024),
        cpu: Math.round(((cpu.user + cpu.system) / 1000 / elapsedMs) * 1000) / 10,
    })
})

port.on("message", ({ data }) => {
    if (data?.type !== "start") return
    start(data as StartMessage).catch((error: unknown) => {
        port.postMessage({ type: "error", message: error instanceof Error ? error.stack ?? error.message : String(error) })
        // Give the message a moment to flush before exiting.
        setTimeout(() => process.exit(1), 50)
    })
})
