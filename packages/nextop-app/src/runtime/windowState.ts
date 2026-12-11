/**
 * Remembers the main window's position, size and maximized state between launches.
 * `pickRestorableBounds` is pure (unit-tested); the rest touches Electron.
 */
import fs from "fs"
import path from "path"

export type SavedWindowState = { x: number, y: number, width: number, height: number, isMaximized: boolean }
type Rect = { x: number, y: number, width: number, height: number }

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

/**
 * Returns the saved bounds if they are valid and at least partly visible on a current display
 * (so a window saved on a now-disconnected monitor doesn't open off-screen); otherwise null.
 */
export function pickRestorableBounds(saved: unknown, workAreas: Rect[], minSize = { width: 200, height: 150 }): SavedWindowState | null {
    if (!saved || typeof saved !== "object") return null
    const s = saved as Record<string, unknown>
    if (![s.x, s.y, s.width, s.height].every(isFiniteNumber)) return null
    const state: SavedWindowState = {
        x: s.x as number, y: s.y as number,
        width: Math.max(s.width as number, minSize.width),
        height: Math.max(s.height as number, minSize.height),
        isMaximized: s.isMaximized === true,
    }
    // Require at least 50×50 px of the title-bar region to be on some display.
    const visible = workAreas.some((area) =>
        state.x + state.width - 50 >= area.x && state.x + 50 <= area.x + area.width &&
        state.y >= area.y - 10 && state.y + 50 <= area.y + area.height)
    return visible ? state : null
}

export function readWindowState(userDataDir: string, workAreas: Rect[]): SavedWindowState | null {
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(userDataDir, "nextop-window-state.json"), "utf-8"))
        return pickRestorableBounds(raw, workAreas)
    } catch {
        return null
    }
}

type TrackableWindow = {
    isDestroyed(): boolean
    isMaximized(): boolean
    isMinimized(): boolean
    getNormalBounds(): Rect
    on(event: "close", listener: () => void): unknown
}

/** Saves the window state when it closes (sync write: the process may be about to exit). */
export function trackWindowState(win: TrackableWindow, userDataDir: string) {
    win.on("close", () => {
        if (win.isDestroyed()) return
        const bounds = win.getNormalBounds()
        const state: SavedWindowState = { ...bounds, isMaximized: win.isMaximized() }
        try {
            fs.mkdirSync(userDataDir, { recursive: true })
            fs.writeFileSync(path.join(userDataDir, "nextop-window-state.json"), JSON.stringify(state))
        } catch {
            // best-effort
        }
    })
}
