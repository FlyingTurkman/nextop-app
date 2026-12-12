import { defineConfig } from "nextop-app/config"
import { commands } from "./electron/commands"

// Everything about the desktop app lives here. The Electron layer (window, preload, the Next
// server process, security) is part of the framework — see https://nextopapp.vercel.app
export default defineConfig({
    appName: "NextOP App",
    icon: "electron/assets/favicon.ico",

    window: {
        width: 1200,
        height: 800,
        minWidth: 640,
        minHeight: 480,
        backgroundColor: "#0a0a0a",
        // frame: false,       // frameless window — pair with <TitleBar /> from "nextop-app/title-bar"
        rememberState: true,   // restore last position/size
    },

    // Shown while the Next server starts. Customize with { html, width, height }, or false.
    splash: true,

    // Badge in the corner during `nextop dev`: routes, recent IPC calls, server, build button, settings.
    // Never shown in production. false to hide, or { position, build: false, buildTarget: "installer" }.
    devIndicator: true,

    // Application menu: File, Edit, View, Window. Reload/DevTools only in dev. Add Help links with
    // { help: [{ label: "Documentation", url: "https://…" }] }, or false for no menu.
    menu: true,

    // Custom URL scheme(s) for deep links, read with useDeepLink():
    // protocols: ["myapp"],

    security: {
        // useFs — 'all' | 'allowed' | 'none'. Roots: absolute paths or Electron path names.
        fs: { mode: "allowed", allowedRoots: ["userData"] },
        // useShell — disabled by default. e.g. { mode: "allowed", allowedCommands: ["git"] }
        shell: { mode: "none" },
        // Which window may use which API group. Internal windows (Link target="_blank") get
        // UI-level APIs only unless you grant more here.
        capabilities: {
            main: "*",
            internal: ["window", "clipboard", "notification", "dialog", "external"],
        },
        // Chromium permissions (camera, microphone, geolocation, …) — denied unless listed.
        permissions: ["clipboard-sanitized-write", "fullscreen"],
        // Server Actions act with the capabilities of the window that called them.
        serverCallerRole: "inherit",
        // Content Security Policy (proxy.ts). Add sources per directive, or `csp: false`.
        csp: {
            // connectSrc: ["https://api.example.com"],
        },
    },

    // Typed commands, callable from the renderer and from Server Actions.
    commands,

    // Auto-update (npm i electron-updater + a "publish" target in package.json "build"):
    // autoUpdate: { checkOnStartup: true },
})
