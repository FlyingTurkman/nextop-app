/**
 * Native access from the Next.js server (Server Actions, Route Handlers, Server Components).
 *
 * In NextOP 2 the Next server runs in its own Electron utility process. Node APIs (fs, node:sqlite,
 * child_process, …) work there directly. Electron-only APIs (dialogs, clipboard, notifications,
 * commands defined in the Electron layer) are reached through `desktop` / the server command
 * client, which talk to the main process over the utility-process port.
 *
 * Every function throws outside a NextOP server process (e.g. plain `next dev` in a browser), so
 * check `isNextOPServer()` if the same code also runs on the web.
 */
import type { CommandClient, CommandRegistry, StandardSchemaV1, InferSchemaOutput } from "../commands/index.js"
import { validateWithSchema } from "../commands/index.js"
import { configureConnection, databaseFileName, loadSqlite } from "../db/migrate.js"

export { validateWithSchema as validate } from "../commands/index.js"
export type { StandardSchemaV1 } from "../commands/index.js"

type PortMessage = { data: any }
type ParentPort = {
    postMessage: (message: unknown) => void
    on: (event: "message", listener: (message: PortMessage) => void) => void
}

type RpcState = {
    nextId: number
    pending: Map<number, {
        resolve: (value: unknown) => void
        reject: (error: Error) => void
        /** Stream events of a command called with `.stream()`. */
        onEvent?: (event: unknown) => void
    }>
    listening: boolean
}

/** Shared across every bundle the server code ends up in (Next bundles routes separately). */
const STATE_KEY = Symbol.for("nextop.server.rpc")

function getParentPort(): ParentPort | null {
    if (typeof process === "undefined" || process.env.NEXTOP_SERVER !== "1") return null
    // Set by NextOP's server process; covers both the utility process and the Node child (dev on Windows).
    const shared = (globalThis as unknown as Record<symbol, ParentPort | undefined>)[Symbol.for("nextop.server.parentPort")]
    return shared ?? ((process as unknown as { parentPort?: ParentPort }).parentPort) ?? null
}

/** Is this code running inside NextOP's Next server process? */
export function isNextOPServer(): boolean {
    return getParentPort() !== null
}

const REQUEST_CONTEXT_KEY = Symbol.for("nextop.server.requestContext")
type RequestContextStorage = { getStore: () => { role: string | null, windowId?: number | null } | undefined }

/**
 * Role of the window whose request is being handled ("main", "internal", or "unknown" for requests
 * not tied to a window). `null` outside a request (startup code, instrumentation), and on servers
 * started without role signing. The value comes from a header the main process signs; the server
 * verifies it before your code runs.
 */
export function getRequestRole(): string | null {
    const storage = (globalThis as unknown as Record<symbol, RequestContextStorage | undefined>)[REQUEST_CONTEXT_KEY]
    return storage?.getStore()?.role ?? null
}

/**
 * webContents id of the window whose request is being handled: the main process signs it with the
 * role, so it can't be forged by the page. null outside a request, for requests not tied to a
 * window, and on servers started without role signing. Desktop calls made during the request use
 * it automatically (dialogs attach to that window, commands get it as `ctx.window`).
 */
export function getRequestWindowId(): number | null {
    const storage = (globalThis as unknown as Record<symbol, RequestContextStorage | undefined>)[REQUEST_CONTEXT_KEY]
    return storage?.getStore()?.windowId ?? null
}

function rpc<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
    return rpcCall<T>(method, args)
}

function rpcCall<T = unknown>(method: string, args: unknown[], onEvent?: (event: unknown) => void): Promise<T> {
    const port = getParentPort()
    if (!port) {
        return Promise.reject(new Error("NextOP: Desktop APIs are only available inside the NextOP server process."))
    }
    const globalState = globalThis as unknown as Record<symbol, RpcState | undefined>
    const state = globalState[STATE_KEY] ??= { nextId: 0, pending: new Map(), listening: false }

    if (!state.listening) {
        state.listening = true
        port.on("message", ({ data }) => {
            if (data?.type === "rpc-event") {
                state.pending.get(data.id)?.onEvent?.(data.event)
                return
            }
            if (data?.type !== "rpc-result") return
            const pending = state.pending.get(data.id)
            if (!pending) return
            state.pending.delete(data.id)
            if (data.ok) pending.resolve(data.value)
            else pending.reject(new Error(String(data.error)))
        })
    }

    const id = ++state.nextId
    // The calling window travels with every call: the main process applies its role's capabilities
    // and uses the window itself (dialog parent, ctx.window).
    const role = getRequestRole()
    const windowId = getRequestWindowId()
    return new Promise<T>((resolve, reject) => {
        state.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, ...(onEvent ? { onEvent } : {}) })
        port.postMessage({ type: "rpc", id, method, args, role, windowId, stream: !!onEvent })
    })
}

export type ServerDialogFilter = { name: string; extensions: string[] }

/** Electron APIs callable from the Next server. All calls go to the main process. */
export const desktop = {
    app: {
        getVersion: () => rpc<string>("app.getVersion"),
        /** Electron `app.getPath` (e.g. "userData", "documents", "downloads"). */
        getPath: (name: "home" | "appData" | "userData" | "temp" | "desktop" | "documents" | "downloads" | "music" | "pictures" | "videos" | "logs") =>
            rpc<string>("app.getPath", name),
    },
    clipboard: {
        readText: () => rpc<string>("clipboard.readText"),
        writeText: (text: string) => rpc<void>("clipboard.writeText", text),
    },
    notification: {
        show: (options: { title: string; body: string }) => rpc<void>("notification.show", options),
    },
    dialog: {
        showOpenDialog: (options?: { title?: string; defaultPath?: string; filters?: ServerDialogFilter[]; properties?: string[] }) =>
            rpc<string[] | null>("dialog.showOpenDialog", options),
        showSaveDialog: (options?: { title?: string; defaultPath?: string; filters?: ServerDialogFilter[] }) =>
            rpc<string | null>("dialog.showSaveDialog", options),
        showMessageBox: (options: { message: string; detail?: string; type?: "none" | "info" | "error" | "question" | "warning"; buttons?: string[] }) =>
            rpc<{ response: number }>("dialog.showMessageBox", options),
    },
    shell: {
        /** Subject to the app's `externalProtocols` allowlist. */
        openExternal: (url: string) => rpc<void>("shell.openExternal", url),
    },
    window: {
        /** Restores and focuses the main window. */
        focusMain: () => rpc<void>("window.focusMain"),
    },
}

/**
 * Typed client for the app's commands, usable from Server Actions / Route Handlers.
 * Commands run in the main process with `caller: "server"`; `ctx.window` is the window that sent
 * the request (null outside one). During a request they are checked against that window's
 * capabilities (`security.serverCallerRole`). `.stream(input, onEvent)` receives `ctx.emit` events.
 */
export function createServerCommandClient<R extends CommandRegistry>(): CommandClient<R> {
    return new Proxy({} as CommandClient<R>, {
        get(_target, name) {
            if (typeof name !== "string" || name === "then") return undefined
            const call = (input?: unknown) => rpcCall("command", [name, input])
            call.stream = (input: unknown, onEvent: (event: unknown) => void) =>
                rpcCall("command", [name, input], typeof onEvent === "function" ? onEvent : () => {})
            return call
        },
    })
}

/** Minimal shape of node:sqlite's DatabaseSync (kept local so no @types/node version is required). */
export type SqliteDatabase = {
    exec: (sql: string) => void
    prepare: (sql: string) => {
        run: (...params: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint }
        get: (...params: unknown[]) => unknown
        all: (...params: unknown[]) => unknown[]
    }
    close: () => void
}

// On globalThis: Next can bundle this module into several server chunks (and HMR reloads it), all
// of which must share one connection per database file.
const DATABASES_KEY = Symbol.for("nextop.server.databases")
const openDatabases: Map<string, SqliteDatabase> =
    ((globalThis as Record<symbol, unknown>)[DATABASES_KEY] as Map<string, SqliteDatabase> | undefined) ??
    ((globalThis as Record<symbol, unknown>)[DATABASES_KEY] = new Map<string, SqliteDatabase>())
const warnedUndeclared = new Set<string>()

/** Database files declared in nextop.config `databases` (their migrations ran before the server started). */
function declaredDatabaseFiles(): Set<string> {
    try {
        const names = JSON.parse(process.env.NEXTOP_DATABASES ?? "[]")
        return new Set(Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [])
    } catch {
        return new Set()
    }
}

/**
 * Opens (or reuses) a SQLite database in the app's userData folder using Node's built-in
 * `node:sqlite` (no native module, so no electron-rebuild step). Server-side only.
 *
 * Declare the database and its tables in `nextop.config.ts`; the migrations have already run when
 * the server starts:
 *
 * ```ts
 * // nextop.config.ts
 * databases: { notes: { migrations: ['CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)'] } }
 *
 * // a Server Action
 * openDatabase('notes').prepare('INSERT INTO notes (body) VALUES (?)').run(body)
 * ```
 *
 * `"notes"` is the file `notes.db`; a name with an extension (`"notes.db"`) is used as is.
 * Connections use WAL, foreign keys on and a 5 s busy timeout. An undeclared name still opens
 * (without migrations); `nextop dev` warns about it once.
 */
export function openDatabase(name = "app"): SqliteDatabase {
    const userData = process.env.NEXTOP_USER_DATA
    if (!isNextOPServer() || !userData) {
        throw new Error("NextOP: openDatabase is only available inside the NextOP server process.")
    }
    let file: string
    try {
        file = databaseFileName(name)
    } catch (error) {
        throw new Error(`NextOP: ${error instanceof Error ? error.message : String(error)}`)
    }
    const cached = openDatabases.get(file)
    if (cached) return cached

    if (process.env.NODE_ENV === "development" && !declaredDatabaseFiles().has(file) && !warnedUndeclared.has(file)) {
        warnedUndeclared.add(file)
        console.warn(`NextOP: database "${name}" isn't declared in nextop.config \`databases\`, so it has no migrations.`)
    }
    const { DatabaseSync } = loadSqlite()
    const separator = userData.includes("\\") ? "\\" : "/"
    const db = new DatabaseSync(`${userData}${separator}${file}`) as unknown as SqliteDatabase
    configureConnection(db)
    openDatabases.set(file, db)
    return db
}

/**
 * Validates Server Action input with any Standard Schema (zod, valibot, …).
 * `const data = await parseInput(schema, formDataOrObject)` — throws with readable issues.
 */
export function parseInput<S extends StandardSchemaV1>(schema: S, value: unknown): Promise<InferSchemaOutput<S>> {
    return validateWithSchema(schema, value)
}
