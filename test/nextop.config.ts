import { defineConfig } from "nextop-app/config"
import { commands } from "./electron/commands"

// Options: https://nextopapp.vercel.app
export default defineConfig({
    appName: "NextOP App",
    icon: "electron/assets/favicon.ico",

    window: {
        width: 1200,
        height: 800,
        minWidth: 640,
        minHeight: 480,
        backgroundColor: "#0a0a0a",
        rememberState: true,
    },

    splash: true,
    devIndicator: true,
    menu: true,

    security: {
        fs: { mode: "allowed", allowedRoots: ["userData"] },
        shell: { mode: "none" },
        capabilities: {
            main: "*",
            internal: ["window", "clipboard", "notification", "dialog", "external"],
        },
        permissions: ["clipboard-sanitized-write", "fullscreen"],
        serverCallerRole: "inherit",
        csp: {},
    },

    databases: {
        notes: {
            migrations: [
                "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL, created_at INTEGER NOT NULL)",
            ],
        },
    },

    commands,
})
