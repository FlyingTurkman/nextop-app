/**
 * Capability model: which window may use which group of native APIs.
 * Pure module (no `electron` import) so it can be unit-tested with plain Node.
 */

/** Built-in capability groups. Each IPC channel belongs to exactly one. */
export const BUILTIN_CAPABILITIES = [
    "fs", "shell", "clipboard", "notification", "dialog", "window", "menu", "tray", "shortcut",
    "store", "secure-store", "external", "internal-window", "commands", "updater", "deep-link",
] as const

export type BuiltinCapability = (typeof BUILTIN_CAPABILITIES)[number]

/** Built-in capabilities plus namespaced custom ones (e.g. `"sqlite:write"`) used by commands/plugins. */
export type Capability = BuiltinCapability | `${string}:${string}`

/**
 * Window roles: `main` is the app's main window, `internal` is every window opened through
 * `<Link target="_blank">` / `open-internal-window`.
 */
export type WindowRole = "main" | "internal"

/** Per-role capability lists. `'*'` grants everything. */
export type CapabilityConfig = Partial<Record<WindowRole, readonly Capability[] | "*">>

/** What internal windows get when the app doesn't configure them: UI-level APIs only. */
export const DEFAULT_INTERNAL_CAPABILITIES: readonly Capability[] = [
    "window", "clipboard", "notification", "dialog", "external",
]

/** Default per role: main window everything, internal windows the UI-level subset. */
export const DEFAULT_CAPABILITIES: Required<CapabilityConfig> = {
    main: "*",
    internal: DEFAULT_INTERNAL_CAPABILITIES,
}

const CHANNEL_PREFIXES: Array<[prefix: string, capability: BuiltinCapability]> = [
    ["fs:", "fs"],
    ["shell-execute", "shell"],
    ["read-clipboard", "clipboard"],
    ["write-clipboard", "clipboard"],
    ["show-notification", "notification"],
    ["dialog:", "dialog"],
    ["window:", "window"],
    ["set-menu", "menu"],
    ["tray:", "tray"],
    ["global-shortcut:", "shortcut"],
    ["secure-store:", "secure-store"],
    ["store:", "store"],
    ["open-external", "external"],
    ["open-internal-window", "internal-window"],
    ["nextop:command", "commands"],
    ["updater:", "updater"],
    ["deep-link:", "deep-link"],
]

/** The capability an IPC channel belongs to, or null for channels outside the model. */
export function capabilityForChannel(channel: string): BuiltinCapability | null {
    for (const [prefix, capability] of CHANNEL_PREFIXES) {
        if (channel === prefix || channel.startsWith(prefix)) return capability
    }
    return null
}

/**
 * Is `capability` granted to `role`? Roles missing from `config` fall back to
 * DEFAULT_CAPABILITIES. A `null` config means "no capability model" (everything allowed).
 */
export function isCapabilityAllowed(config: CapabilityConfig | null, role: WindowRole, capability: Capability): boolean {
    if (config === null) return true
    const granted = config[role] ?? DEFAULT_CAPABILITIES[role]
    return granted === "*" || granted.includes(capability)
}

/** Web permissions (camera, geolocation, …) granted when the app doesn't configure any. */
export const DEFAULT_WEB_PERMISSIONS: readonly string[] = ["clipboard-sanitized-write", "fullscreen"]
