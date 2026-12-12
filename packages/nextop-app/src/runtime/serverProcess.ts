/**
 * Entry point of the Next.js server's Electron utility process (forked by createApp).
 *
 * Running Next outside the main process means a slow SSR render or Server Action can't freeze
 * window management, menus or IPC, and a crash only takes down this process (the runtime restarts
 * it). The main process sends one `start` message; this process answers `ready` (with the port)
 * or `error`. RPC messages from `nextop-app/server` share the same port.
 */
import http from "http"
import path from "path"
import { createRequire } from "module"
import { pathToFileURL } from "url"
import { createRequestGuard } from "./requestGuard.js"

type StartMessage = { type: "start", dir: string, dev: boolean, token: string, preferredPort: number }

type ParentPort = {
    postMessage: (message: unknown) => void
    on: (event: "message", listener: (message: { data: any }) => void) => void
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (!parentPort) {
    throw new Error("NextOP: serverProcess must be started with Electron's utilityProcess.fork().")
}
const port: ParentPort = parentPort

/** Loads `next` from the app's own node_modules (never a copy next to the framework). */
async function loadNext(dir: string): Promise<(options: { dir: string, dev: boolean }) => any> {
    const requireFromApp = createRequire(path.join(dir, "package.json"))
    const mod = await import(pathToFileURL(requireFromApp.resolve("next")).href)
    const candidate = mod.default ?? mod
    return typeof candidate === "function" ? candidate : candidate.default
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

async function start({ dir, dev, token, preferredPort }: StartMessage) {
    const next = await loadNext(dir)
    const app = next({ dir, dev })
    const handler = app.getRequestHandler()
    await app.prepare()

    let boundPort = 0
    const guard = createRequestGuard(() => boundPort, token)

    const server = http.createServer((req, res) => {
        const verdict = guard.checkRequest(req.headers)
        if (!verdict.ok) {
            res.writeHead(403, { "content-type": "text/plain" })
            res.end(`Forbidden: ${verdict.reason}`)
            return
        }
        handler(req, res)
    })
    // Registered before Next attaches its own upgrade handler, so it runs first.
    server.on("upgrade", (req, socket) => {
        if (!guard.checkUpgrade(req.headers).ok) socket.destroy()
    })

    boundPort = await listen(server, preferredPort)
    port.postMessage({ type: "ready", port: boundPort })
}

port.on("message", ({ data }) => {
    if (data?.type !== "start") return
    start(data as StartMessage).catch((error: unknown) => {
        port.postMessage({ type: "error", message: error instanceof Error ? error.stack ?? error.message : String(error) })
        // Give the message a moment to flush before exiting.
        setTimeout(() => process.exit(1), 50)
    })
})
