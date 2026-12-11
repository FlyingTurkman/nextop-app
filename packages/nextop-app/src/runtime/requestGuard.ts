/**
 * Request guard for the local Next server: Host-header check (DNS rebinding) + per-launch token
 * (other local processes, CSRF from websites). Pure: no electron import.
 */
import { timingSafeEqual } from "crypto"

export const NEXTOP_TOKEN_HEADER = "x-nextop-token"

type Headers = Record<string, string | string[] | undefined>

function tokenMatches(received: string | string[] | undefined, expected: string): boolean {
    if (typeof received !== "string") return false
    const a = Buffer.from(received)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
}

export type GuardVerdict = { ok: true } | { ok: false, reason: string }

/**
 * `getPort` is read on every request because the port is only known after listen().
 * `token` undefined disables the token check (Host is always checked).
 */
export function createRequestGuard(getPort: () => number, token?: string) {
    const isAllowedHost = (host: string | string[] | undefined) => {
        const port = getPort()
        return host === `127.0.0.1:${port}` || host === `localhost:${port}`
    }

    return {
        /** Checks a normal HTTP request. */
        checkRequest(headers: Headers): GuardVerdict {
            if (!isAllowedHost(headers.host)) return { ok: false, reason: "invalid host" }
            if (token && !tokenMatches(headers[NEXTOP_TOKEN_HEADER], token)) {
                return { ok: false, reason: "missing or invalid app token" }
            }
            return { ok: true }
        },
        /** WebSocket upgrades (Next dev HMR): Host check only. */
        checkUpgrade(headers: Headers): GuardVerdict {
            return isAllowedHost(headers.host) ? { ok: true } : { ok: false, reason: "invalid host" }
        },
    }
}
