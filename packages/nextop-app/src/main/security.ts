/**
 * Pure security helpers used by registerNextOP. This module must not import `electron`, so it can
 * be unit-tested with plain Node (see test/security.test.mjs).
 */
import path from "path"


// ── Origins ────────────────────────────────────────────────────────────────────────────────────

/** Normalizes a URL/origin string to its origin (`http://127.0.0.1:3000`), or null if unparsable. */
export function toOrigin(url: string): string | null {
    try {
        const origin = new URL(url).origin
        return origin === "null" ? null : origin
    } catch {
        return null
    }
}

/**
 * Is `url` served from exactly the app's origin (scheme + host + port)?
 * A hostname-only check (any `localhost`) would trust every other local service on the machine.
 */
export function isAppUrl(url: string, appOrigin: string): boolean {
    const origin = toOrigin(url)
    return origin !== null && origin === toOrigin(appOrigin)
}

/**
 * Fallback used only when registerNextOP was not given an `appOrigin` (older scaffolds):
 * trusts http://localhost and http://127.0.0.1 on any port. Weaker — logs a warning at startup.
 */
export function isLoopbackHttpUrl(url: string): boolean {
    try {
        const { protocol, hostname } = new URL(url)
        return protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1")
    } catch {
        return false
    }
}


// ── External URLs ──────────────────────────────────────────────────────────────────────────────

/** Schemes `shell.openExternal` may receive by default. `file:`, `smb:`, `ms-msdt:` … are refused. */
export const DEFAULT_EXTERNAL_PROTOCOLS = ["https:", "http:", "mailto:"]

/** Is `url` safe to hand to `shell.openExternal` (scheme in the allowlist)? */
export function isAllowedExternalUrl(url: unknown, allowedProtocols: string[] = DEFAULT_EXTERNAL_PROTOCOLS): boolean {
    if (typeof url !== "string" || url.length === 0) return false
    try {
        const { protocol } = new URL(url)
        return allowedProtocols.map((p) => p.toLowerCase()).includes(protocol.toLowerCase())
    } catch {
        return false
    }
}


// ── Internal windows ───────────────────────────────────────────────────────────────────────────

/**
 * Resolves the URL for `open-internal-window`. Relative hrefs (`/settings`) resolve against the
 * sender's URL. Returns null unless the result is on the app's own origin.
 */
export function resolveInternalWindowUrl(
    url: unknown,
    senderUrl: string,
    isTrusted: (url: string) => boolean
): string | null {
    if (typeof url !== "string" || url.length === 0) return null
    let resolved: string
    try {
        resolved = new URL(url, senderUrl).toString()
    } catch {
        return null
    }
    return isTrusted(resolved) ? resolved : null
}

/** Window options a renderer may set on an internal window. `webPreferences`, `icon` etc. are never accepted. */
export const RENDERER_WINDOW_OPTION_KEYS = {
    width: "number", height: "number", x: "number", y: "number",
    minWidth: "number", minHeight: "number", maxWidth: "number", maxHeight: "number",
    opacity: "number",
    useContentSize: "boolean", center: "boolean", resizable: "boolean", movable: "boolean",
    minimizable: "boolean", maximizable: "boolean", closable: "boolean", focusable: "boolean",
    alwaysOnTop: "boolean", fullscreen: "boolean", fullscreenable: "boolean",
    simpleFullscreen: "boolean", skipTaskbar: "boolean", frame: "boolean",
    autoHideMenuBar: "boolean", hasShadow: "boolean", transparent: "boolean",
    title: "string", backgroundColor: "string",
} as const

export type RendererWindowOptions = {
    -readonly [K in keyof typeof RENDERER_WINDOW_OPTION_KEYS]?:
        (typeof RENDERER_WINDOW_OPTION_KEYS)[K] extends "number" ? number
        : (typeof RENDERER_WINDOW_OPTION_KEYS)[K] extends "boolean" ? boolean
        : string
}

/** Copies only allowlisted, correctly-typed keys from renderer-supplied window options. */
export function pickRendererWindowOptions(options: unknown): RendererWindowOptions {
    const picked: Record<string, unknown> = {}
    if (!options || typeof options !== "object") return picked
    const source = options as Record<string, unknown>
    for (const [key, type] of Object.entries(RENDERER_WINDOW_OPTION_KEYS)) {
        const value = source[key]
        if (typeof value === type && (type !== "number" || Number.isFinite(value))) {
            picked[key] = value
        }
    }
    return picked as RendererWindowOptions
}


// ── File system ────────────────────────────────────────────────────────────────────────────────

export type FsAccessMode = "all" | "allowed" | "none"

/** Is `target` inside the `root` directory? (path-traversal-safe check) */
export function isInsideRoot(target: string, root: string): boolean {
    const rel = path.relative(root, target)
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

/**
 * Safely resolves the requested path within the allowed roots.
 * - Relative paths are resolved against the first allowed root.
 * - Absolute paths are resolved as-is.
 * Throws if the path is not inside any of the allowed roots.
 */
export function resolveSafePath(filePath: string, roots: string[]): string {
    if (roots.length === 0) {
        throw new Error("NextOP: File-system access is not configured (fs.allowedRoots is empty).")
    }
    const resolved = path.isAbsolute(filePath)
        ? path.resolve(filePath)
        : path.resolve(roots[0], filePath)

    if (!roots.some((root) => isInsideRoot(resolved, root))) {
        throw new Error(`NextOP: Access denied — "${filePath}" is outside the allowed directories.`)
    }
    return resolved
}

/** Resolves the requested path according to the access mode; throws if not permitted. */
export function resolveFsPath(filePath: unknown, mode: FsAccessMode, roots: string[]): string {
    if (mode === "none") {
        throw new Error('NextOP: File-system access is disabled (fs.mode = "none").')
    }
    if (typeof filePath !== "string" || filePath.length === 0) {
        throw new Error("NextOP: Invalid file path.")
    }
    if (mode === "all") {
        return path.resolve(filePath)
    }
    return resolveSafePath(filePath, roots)
}


// ── Menus ──────────────────────────────────────────────────────────────────────────────────────

/** A menu item as it crosses IPC: functions are replaced by a `clickId` string. */
export type SerializedMenuItem = {
    label?: string
    type?: string
    role?: string
    accelerator?: string
    enabled?: boolean
    visible?: boolean
    checked?: boolean
    id?: string
    toolTip?: string
    registerAccelerator?: boolean
    sublabel?: string
    icon?: string
    clickId?: string
    submenu?: SerializedMenuItem[]
}

const MENU_STRING_KEYS = ["label", "type", "role", "accelerator", "id", "toolTip", "sublabel", "icon"] as const
const MENU_BOOLEAN_KEYS = ["enabled", "visible", "checked", "registerAccelerator"] as const
const MENU_TYPES = ["normal", "separator", "submenu", "checkbox", "radio"]

/**
 * Turns a renderer-supplied menu template into an Electron template. Only known keys survive;
 * `clickId` becomes a `click` handler that calls `onClick(clickId)`.
 * The return type is structurally compatible with Electron's MenuItemConstructorOptions.
 */
export function hydrateMenuTemplate<T = Record<string, unknown>>(
    template: unknown,
    onClick: (clickId: string) => void,
    depth = 0
): T[] {
    if (!Array.isArray(template) || depth > 16) return []
    return template
        .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
        .map((item) => {
            const out: Record<string, unknown> = {}
            for (const key of MENU_STRING_KEYS) {
                if (typeof item[key] === "string") out[key] = item[key]
            }
            for (const key of MENU_BOOLEAN_KEYS) {
                if (typeof item[key] === "boolean") out[key] = item[key]
            }
            if (out.type !== undefined && !MENU_TYPES.includes(out.type as string)) delete out.type
            if (typeof item.clickId === "string") {
                const clickId = item.clickId
                out.click = () => onClick(clickId)
            }
            if (Array.isArray(item.submenu)) {
                out.submenu = hydrateMenuTemplate(item.submenu, onClick, depth + 1)
            }
            return out as T
        })
}
