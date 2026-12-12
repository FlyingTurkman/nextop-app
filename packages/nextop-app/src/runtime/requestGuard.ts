/**
 * Request guard for the local Next server: Host-header check (DNS rebinding) + per-launch token
 * (other local processes, CSRF from websites) + signed window role. Pure: no electron import.
 */
import { createHmac, timingSafeEqual } from "crypto"

export const NEXTOP_TOKEN_HEADER = "x-nextop-token"
/** Role of the window that made the request: `<role>.<hmac>` from main, plain `<role>` inside the server. */
export const NEXTOP_ROLE_HEADER = "x-nextop-role"
/** Set by the server (never trusted from the client): the verified id of the sending window's webContents. */
export const NEXTOP_WINDOW_HEADER = "x-nextop-window"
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
const WINDOW_ID = /^(0|[1-9][0-9]{0,9})$/

/** Who sent a request: the window's role and its webContents id (null when not tied to a window). */
export type RequestCaller = { role: string, windowId: number | null }

/**
 * `<role>.<windowId>.<hmac-sha256(key, "<role>.<windowId>")>`, windowId 0 = no window. Set by the
 * main process on every request to the app origin.
 */
export function signCaller(role: string, windowId: number | null, key: string): string {
    if (!ROLE_NAME.test(role)) throw new Error(`NextOP: Invalid window role "${role}".`)
    const id = windowId ?? 0
    if (!Number.isSafeInteger(id) || id < 0 || !WINDOW_ID.test(String(id))) throw new Error(`NextOP: Invalid window id "${windowId}".`)
    const payload = `${role}.${id}`
    return `${payload}.${createHmac("sha256", key).update(payload).digest("hex")}`
}

/** The caller in a signed header value, or null if it is missing, malformed or not signed with `key`. */
export function verifyCaller(value: string | string[] | undefined, key: string): RequestCaller | null {
    if (typeof value !== "string") return null
    const parts = value.split(".")
    if (parts.length !== 3) return null
    const [role, id] = parts as [string, string, string]
    if (!ROLE_NAME.test(role) || !WINDOW_ID.test(id)) return null
    const windowId = Number(id)
    if (!safeEqual(value, signCaller(role, windowId, key))) return null
    return { role, windowId: windowId === 0 ? null : windowId }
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
        /**
         * WebSocket upgrades (Next dev HMR). Browsers can't add the token to a WebSocket handshake,
         * but they always send Origin: only the app's own origin may connect, so a page open in a
         * browser can't listen to the dev server.
         */
        checkUpgrade(headers: Headers): GuardVerdict {
            if (!isAllowedHost(headers.host)) return { ok: false, reason: "invalid host" }
            const port = getPort()
            const origin = headers.origin
            if (origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
                return { ok: false, reason: "invalid origin" }
            }
            return { ok: true }
        },
    }
}

/**
 * Replaces the signed header with what was verified: `x-nextop-role` = the plain role (or
 * "unknown"), `x-nextop-window` = the window id (removed when there is none), so server code
 * (`getRequestRole()`, `getRequestWindowId()`, `headers()`) only sees what the main process
 * vouched for. Returns the caller; null without `roleKey` (headers removed, 1.x behaviour).
 */
export function resolveRequestCaller(headers: Headers, roleKey: string | undefined): RequestCaller | null {
    const caller = roleKey ? (verifyCaller(headers[NEXTOP_ROLE_HEADER], roleKey) ?? { role: UNKNOWN_ROLE, windowId: null }) : null
    if (caller) headers[NEXTOP_ROLE_HEADER] = caller.role
    else delete headers[NEXTOP_ROLE_HEADER]
    if (caller?.windowId) headers[NEXTOP_WINDOW_HEADER] = String(caller.windowId)
    else delete headers[NEXTOP_WINDOW_HEADER]
    return caller
}
