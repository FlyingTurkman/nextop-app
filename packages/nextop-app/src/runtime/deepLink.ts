/**
 * Deep links (`myapp://…`). On Windows/Linux the URL arrives in process.argv (first launch) or in
 * the second-instance argv; on macOS through `open-url`. URLs are queued until the renderer asks
 * for them (useDeepLink), then pushed live.
 */

/** Pure: the deep-link URLs for `protocols` found in a command line. */
export function extractDeepLinks(argv: readonly string[], protocols: readonly string[]): string[] {
    const schemes = protocols.map((p) => `${p.replace(/:\/*$/, "").toLowerCase()}:`)
    return argv.filter((arg) => {
        if (typeof arg !== "string") return false
        try {
            return schemes.includes(new URL(arg).protocol.toLowerCase())
        } catch {
            return false
        }
    })
}

export function createDeepLinkQueue(deliver: (url: string) => boolean) {
    const pending: string[] = []
    let rendererReady = false
    return {
        push(url: string) {
            if (!rendererReady || !deliver(url)) pending.push(url)
        },
        /** Called when the renderer subscribes: returns and clears queued URLs. */
        takePending(): string[] {
            rendererReady = true
            return pending.splice(0, pending.length)
        },
        /** After a reload the renderer must re-subscribe before receiving pushes. */
        reset() {
            rendererReady = false
        },
    }
}
