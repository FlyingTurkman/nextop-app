/**
 * Content Security Policy for NextOP apps. Pure module (no `next` / `electron` import).
 *
 * Inside a NextOP app, running script in a page is the way to every native API (IPC, commands,
 * Server Actions), so XSS is the entry point of almost every attack. A nonce-based CSP with
 * 'strict-dynamic' stops injected inline scripts and scripts from other origins.
 */

/** Extra sources per directive, added to NextOP's defaults. */
export type CspConfig = {
    scriptSrc?: string[]
    styleSrc?: string[]
    imgSrc?: string[]
    fontSrc?: string[]
    connectSrc?: string[]
    mediaSrc?: string[]
    frameSrc?: string[]
    workerSrc?: string[]
}

const DIRECTIVES: Record<keyof CspConfig, string> = {
    scriptSrc: "script-src",
    styleSrc: "style-src",
    imgSrc: "img-src",
    fontSrc: "font-src",
    connectSrc: "connect-src",
    mediaSrc: "media-src",
    frameSrc: "frame-src",
    workerSrc: "worker-src",
}

/** A source can't end the directive or start a new one. */
function assertSource(source: unknown): string {
    if (typeof source !== "string" || source.length === 0 || /[;,\r\n]/.test(source)) {
        throw new Error(`NextOP: Invalid CSP source ${JSON.stringify(source)}.`)
    }
    return source
}

export type BuildCspOptions = {
    /** Per-request nonce (base64). */
    nonce: string
    /** Dev mode adds what Next's dev server needs: 'unsafe-eval' (React call stacks) and HMR websockets. */
    dev: boolean
    config?: CspConfig
}

/** Builds the policy header value. */
export function buildContentSecurityPolicy({ nonce, dev, config = {} }: BuildCspOptions): string {
    if (!/^[A-Za-z0-9+/=_-]+$/.test(nonce)) throw new Error("NextOP: Invalid CSP nonce.")

    const policy = new Map<string, string[]>([
        ["default-src", ["'self'"]],
        ["script-src", ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])]],
        ["style-src", ["'self'", "'unsafe-inline'"]],
        ["img-src", ["'self'", "data:", "blob:"]],
        ["font-src", ["'self'", "data:"]],
        ["connect-src", ["'self'", ...(dev ? ["ws://127.0.0.1:*", "ws://localhost:*"] : [])]],
        ["object-src", ["'none'"]],
        ["base-uri", ["'none'"]],
        ["form-action", ["'self'"]],
        ["frame-ancestors", ["'none'"]],
    ])

    for (const [key, directive] of Object.entries(DIRECTIVES) as Array<[keyof CspConfig, string]>) {
        const extra = config[key]
        if (!extra) continue
        if (!Array.isArray(extra)) throw new Error(`NextOP: security.csp.${key} must be an array of sources.`)
        const sources = policy.get(directive) ?? ["'self'"]
        for (const source of extra) {
            const checked = assertSource(source)
            if (!sources.includes(checked)) sources.push(checked)
        }
        policy.set(directive, sources)
    }

    return [...policy].map(([directive, sources]) => `${directive} ${sources.join(" ")}`).join("; ")
}

/**
 * Reads the CSP config the runtime passes to the server process (`NEXTOP_CSP`, JSON). `false` when
 * the app turned CSP off, `{}` (defaults) when unset or unreadable.
 */
export function readCspConfig(raw: string | undefined): CspConfig | false {
    if (!raw) return {}
    if (raw === "false") return false
    try {
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === "object" ? parsed as CspConfig : {}
    } catch {
        return {}
    }
}
