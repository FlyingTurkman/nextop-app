import { app, BrowserWindow } from "electron"
import path from "path"
import { randomBytes } from "crypto"
import { startNextServer } from "./startNext"
import { NextServerHandleType } from "./types"
import { registerNextOP } from 'nextop-app/main'


let mainWindow: BrowserWindow | null = null
let nextServer: NextServerHandleType | null = null

const iconPath = path.join(__dirname, "assets", "favicon.ico")
const preloadPath = path.join(__dirname, "preload.js")

// Per-launch secret: only this app's windows can talk to its local Next server.
const serverToken = randomBytes(32).toString("hex")


app.whenReady().then(async () => {

    // Create the window hidden (show:false) and immediately: webContents/preload init runs in
    // parallel while the Next server prepares. It is shown once content is ready (ready-to-show)
    // → no white flash. backgroundColor paints the theme color instead of white on first paint.
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        show: false,
        backgroundColor: "#0a0a0a",
        icon: iconPath,
        webPreferences: {
            preload: preloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    })

    mainWindow.once("ready-to-show", () => {
        mainWindow?.show()
    })

    // Dev: Next dev server from the source directory (cwd). Production: dev:false server from the
    // packaged app directory (app.getAppPath) using the prebuilt .next output.
    // The port is chosen inside startNextServer: if 3000 is taken, the OS assigns a free port.
    const dev = !app.isPackaged
    nextServer = await startNextServer(
        dev ? process.cwd() : app.getAppPath(),
        dev,
        { token: serverToken }
    )

    const appOrigin = `http://127.0.0.1:${nextServer.port}`

    // NextOP security configuration.
    // - appOrigin: only pages on this exact origin may use NextOP's native APIs or be navigated to.
    // - serverToken: windows send it to the Next server; other local processes / websites get 403.
    // - fs.allowedRoots: useFs can only access inside these directories (path-traversal protected).
    // - shell: disabled by default; use mode "allowed" + allowedCommands to enable specific programs.
    registerNextOP(mainWindow, {
        appOrigin,
        serverToken,
        preload: preloadPath,
        icon: iconPath,
        fs: {
            // 'all' = unrestricted | 'allowed' = only allowedRoots | 'none' = disabled
            mode: "allowed",
            allowedRoots: [app.getPath("userData")]
        },
        shell: {
            // 'all' = any command | 'allowed' = only allowedCommands | 'none' = disabled
            mode: "none",
            allowedCommands: [], // used when mode is "allowed", e.g. ["git", "node"]
            requireConsent: true
        }
    })

    await mainWindow.loadURL(appOrigin)
})


app.on("before-quit", async () => {
    if (nextServer) {
        await nextServer.close()
    }
})
