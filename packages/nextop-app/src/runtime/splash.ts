import { BrowserWindow } from "electron"
import type { SplashConfig } from "../config/index.js"

function escapeHtml(text: string) {
    return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!))
}

export function defaultSplashHtml(appName: string, background = "#0a0a0a") {
    return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;background:${escapeHtml(background)};color:#fff;font-family:system-ui,sans-serif;-webkit-app-region:drag;user-select:none}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px}
.n{font-size:15px;letter-spacing:.04em;opacity:.85}
.s{width:22px;height:22px;border:2px solid rgba(255,255,255,.15);border-top-color:#f59e0b;border-radius:50%;animation:r .8s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}
</style></head><body><div class="s"></div><div class="n">${escapeHtml(appName)}</div></body></html>`
}

/** Small frameless window shown while the Next server prepares (no preload, no Node, sandboxed). */
export function createSplashWindow(config: SplashConfig, appName: string, background?: string, icon?: string): BrowserWindow {
    const splash = new BrowserWindow({
        width: config.width ?? 360,
        height: config.height ?? 220,
        frame: false,
        resizable: false,
        movable: true,
        center: true,
        show: true,
        skipTaskbar: false,
        backgroundColor: background ?? "#0a0a0a",
        ...(icon ? { icon } : {}),
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    })
    const html = config.html ?? defaultSplashHtml(appName, background)
    splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    return splash
}
