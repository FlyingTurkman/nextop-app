import next from 'next'
import http from 'http'
import { timingSafeEqual } from 'crypto'
import { NextServerHandleType } from './types'


export type StartNextServerOptions = {
    /** Port tried first; if taken, the OS assigns a free one. Default 3000. */
    preferredPort?: number
    /**
     * Shared secret. When set, every HTTP request must carry it in the `x-nextop-token` header
     * (registerNextOP's `serverToken` makes the app's windows send it). Other local processes and
     * websites in the user's browser (CSRF, DNS rebinding) get 403.
     */
    token?: string
}

const TOKEN_HEADER = 'x-nextop-token'

function tokenMatches(received: string | string[] | undefined, expected: string): boolean {
    if (typeof received !== 'string') return false
    const a = Buffer.from(received)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
}

function reject(res: http.ServerResponse, reason: string) {
    res.writeHead(403, { 'content-type': 'text/plain' })
    res.end(`Forbidden: ${reason}`)
}


export async function startNextServer(
    dir: string,
    dev: boolean,
    options: StartNextServerOptions = {}
): Promise<NextServerHandleType> {

    const { preferredPort = 3000, token } = options

    const app = next({ dir, dev })
    const handler = app.getRequestHandler()

    await app.prepare()

    let port = 0
    // Host-header check: a DNS-rebinding page (evil.com resolving to 127.0.0.1) sends Host: evil.com.
    const isAllowedHost = (host: string | undefined) =>
        host === `127.0.0.1:${port}` || host === `localhost:${port}`

    const server = http.createServer((req, res) => {
        if (!isAllowedHost(req.headers.host)) {
            return reject(res, 'invalid host')
        }
        if (token && !tokenMatches(req.headers[TOKEN_HEADER], token)) {
            return reject(res, 'missing or invalid app token')
        }
        handler(req, res)
    })

    // WebSocket upgrades (Next's dev HMR) bypass the request handler above; apply the Host check
    // to them too. This listener is registered before Next attaches its own, so it runs first.
    server.on('upgrade', (req, socket) => {
        if (!isAllowedHost(req.headers.host)) {
            socket.destroy()
        }
    })

    // Try the preferred port first; if taken (EADDRINUSE), ask the OS for a free port (port 0).
    // Since the server binds the port itself, there is no race condition from a separate port-finding step.
    port = await new Promise<number>((resolve, rejectListen) => {
        const tryListen = (candidate: number, isRetry: boolean) => {
            const onError = (error: NodeJS.ErrnoException) => {
                server.removeListener('error', onError)
                if (!isRetry && error.code === 'EADDRINUSE') {
                    tryListen(0, true)
                } else {
                    rejectListen(error)
                }
            }

            server.once('error', onError)
            // Bind to 127.0.0.1 only: the server is not exposed to the LAN, reachable only from this machine.
            server.listen(candidate, '127.0.0.1', () => {
                server.removeListener('error', onError)
                const address = server.address()
                resolve(typeof address === 'object' && address ? address.port : candidate)
            })
        }

        tryListen(preferredPort, false)
    })

    return {
        port,
        close: async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()))
        }
    }
}
