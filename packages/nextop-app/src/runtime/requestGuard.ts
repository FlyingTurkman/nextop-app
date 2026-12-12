/**
 * Request guard for the local Next server: Host-header check (DNS rebinding) + per-launch token
 * (other local processes, CSRF from websites) + signed window role. Pure: no electron import.
 */
import { createHmac, timingSafeEqual } from "crypto"

export const NEXTOP_TOKEN_HEADER = "x-nextop-token"
/** Role of the window that made the request: `<role>.<hmac>` from main, plain `<role>` inside the server. */
export const NEXTOP_ROLE_HEADER = "x-nextop-role"
/** Role used when a request can't be tied to a window (service workers, unsigned or forged headers). */
export const UNKNOWN_ROLE = "unknown"

type Headers = Record<string, string | string[] | undefined>

function safeEqual(received: string, expected: string): boolean {
    const a = Buffer.from(received)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
}

function tokenMatches(received: string | string[] | undefined, expected: string): boolean {
    return typeof received === "string" && safeEqual(received, expected)
}

const ROLE_NAME = /^[a-z][a-z0-9_-]{0,63}$/i

/** `<role>.<hmac-sha256(key, role)>`. Set by the main process on every request to the app origin. */
export function signRole(role: string, key: string): string {
    if (!ROLE_NAME.test(role)) throw new Error(`NextOP: Invalid window role "${role}".`)
    return `${role}.${createHmac("sha256", key).update(role).digest("hex")}`
}

/** The role in a signed header value, or null if it is missing, malformed or not signed with `key`. */
export function verifyRole(value: string | string[] | undefined, key: string): string | null {
    if (typeof value !== "string") return null
    const dot = value.lastIndexOf(".")
    if (dot <= 0) return null
    const role = value.slice(0, dot)
    if (!ROLE_NAME.test(role)) return null
    return safeEqual(value, signRole(role, key)) ? role : null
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

/**
 * Replaces the signed role header with the verified plain role (or "unknown"), so code in the
 * server (`getRequestRole()`, `headers()`) only ever sees a role the main process vouched for.
 * Returns the role. Without `roleKey` the header is removed and the role is null (1.x behaviour).
 */
export function resolveRequestRole(headers: Headers, roleKey: string | undefined): string | null {
    const role = roleKey ? (verifyRole(headers[NEXTOP_ROLE_HEADER], roleKey) ?? UNKNOWN_ROLE) : null
    if (role) headers[NEXTOP_ROLE_HEADER] = role
    else delete headers[NEXTOP_ROLE_HEADER]
    return role
}
