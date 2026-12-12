/**
 * Next.js proxy (Next 16's middleware) that applies NextOP's Content Security Policy.
 *
 * ```ts
 * // proxy.ts (project root)
 * import { createProxy } from 'nextop-app/proxy'
 * export const proxy = createProxy()
 * export const config = {
 *   matcher: [{ source: '/((?!_next/static|_next/image|favicon.ico).*)',
 *     missing: [{ type: 'header', key: 'next-router-prefetch' }, { type: 'header', key: 'purpose', value: 'prefetch' }] }],
 * }
 * ```
 *
 * Every response gets a fresh nonce; Next adds it to its own scripts. Nonces only reach
 * dynamically rendered pages, so the root layout must render dynamically (the template's layout
 * calls `connection()`); a statically prerendered page would have its scripts blocked.
 * Read the nonce in your own code with `(await headers()).get('x-nonce')`.
 */
import { NextResponse, type NextRequest } from "next/server"
import { buildContentSecurityPolicy, readCspConfig, type CspConfig } from "./csp.js"

export { buildContentSecurityPolicy } from "./csp.js"
export type { CspConfig } from "./csp.js"

export type ProxyOptions = {
    /** Overrides `security.csp` from nextop.config.ts. `false` disables the CSP. */
    csp?: CspConfig | false
}

function createNonce(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return btoa(String.fromCharCode(...bytes))
}

/** Creates the proxy function. Without options it uses `security.csp` from nextop.config.ts. */
export function createProxy(options: ProxyOptions = {}) {
    return function proxy(request: NextRequest) {
        const config = options.csp !== undefined ? options.csp : readCspConfig(process.env.NEXTOP_CSP)
        if (config === false) return NextResponse.next()

        const nonce = createNonce()
        const policy = buildContentSecurityPolicy({ nonce, dev: process.env.NODE_ENV === "development", config })

        const requestHeaders = new Headers(request.headers)
        requestHeaders.set("x-nonce", nonce)
        // Next reads the nonce for its own scripts from the request's CSP header.
        requestHeaders.set("content-security-policy", policy)

        const response = NextResponse.next({ request: { headers: requestHeaders } })
        response.headers.set("content-security-policy", policy)
        return response
    }
}
