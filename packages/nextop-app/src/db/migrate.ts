/**
 * SQLite databases declared in `nextop.config.ts` (`databases`): names, connection settings and
 * migrations. Pure module (no electron): the runtime applies migrations in the main process before
 * the Next server starts, and `openDatabase` (nextop-app/server) uses the same names and settings.
 */
import { createHash } from "crypto"

/** One migration step: an SQL string (may hold several statements) or a list of statements. */
export type Migration = string | string[]

export type DatabaseConfig = {
    /**
     * Applied in order, each step in its own transaction, once per database. Only ever append:
     * a step that was already applied must not change (NextOP stops with an error if it does).
     */
    migrations?: Migration[]
}

/** Minimal shape of node:sqlite's DatabaseSync that the migrator needs. */
export type MigratableDatabase = {
    exec: (sql: string) => void
    prepare: (sql: string) => {
        run: (...params: unknown[]) => unknown
        all: (...params: unknown[]) => unknown[]
    }
}

export class DatabaseConfigError extends Error {
    constructor(message: string) {
        super(message)
        this.name = "DatabaseConfigError"
    }
}

/** Letters, digits, "_", "-" and "."; starts with a letter, digit or "_"; at most 64 characters. */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/

export function isValidDatabaseName(name: unknown): name is string {
    return typeof name === "string" && NAME.test(name) && !name.includes("..")
}

/** File in userData: "notes" → "notes.db"; a name with an extension ("notes.db", "cache.sqlite") is kept. */
export function databaseFileName(name: string): string {
    if (!isValidDatabaseName(name)) {
        throw new DatabaseConfigError(`Invalid database name "${String(name)}" (letters, digits, "_", "-", "." only; must start with a letter, digit or "_").`)
    }
    return name.includes(".") ? name : `${name}.db`
}

/** Per-connection settings. WAL is stored in the file; the other two must be set on every connection. */
export const CONNECTION_PRAGMAS = [
    "PRAGMA journal_mode = WAL",
    "PRAGMA foreign_keys = ON",
    "PRAGMA busy_timeout = 5000",
]

export function configureConnection(db: Pick<MigratableDatabase, "exec">): void {
    for (const pragma of CONNECTION_PRAGMAS) db.exec(pragma)
}

const statementsOf = (migration: Migration): string[] =>
    (Array.isArray(migration) ? migration : [migration]).map((sql) => sql.trim()).filter((sql) => sql !== "")

export function migrationChecksum(migration: Migration): string {
    return createHash("sha256").update(statementsOf(migration).join("\n;\n")).digest("hex").slice(0, 16)
}

/**
 * Validates `config.databases` and returns the migrations per database, keyed by file name (so
 * "notes" and "notes.db" can't be declared twice). Throws DatabaseConfigError with the problem.
 */
export function normalizeDatabases(databases: unknown): Map<string, { name: string, migrations: Migration[] }> {
    const result = new Map<string, { name: string, migrations: Migration[] }>()
    if (databases === undefined) return result
    if (typeof databases !== "object" || databases === null || Array.isArray(databases)) {
        throw new DatabaseConfigError("`databases` must be an object: { notes: { migrations: [...] } }.")
    }
    for (const [name, value] of Object.entries(databases)) {
        const file = databaseFileName(name)
        if (result.has(file)) throw new DatabaseConfigError(`Database "${name}" is declared twice (as "${result.get(file)!.name}" too).`)
        const migrations = (value as DatabaseConfig | undefined)?.migrations ?? []
        if (!Array.isArray(migrations)) throw new DatabaseConfigError(`${name}: \`migrations\` must be an array.`)
        migrations.forEach((migration, index) => {
            const ok = typeof migration === "string" || (Array.isArray(migration) && migration.every((sql) => typeof sql === "string"))
            if (!ok || statementsOf(migration as Migration).length === 0) {
                throw new DatabaseConfigError(`${name}: migration ${index + 1} must be a non-empty SQL string or a list of SQL strings.`)
            }
        })
        result.set(file, { name, migrations: migrations as Migration[] })
    }
    return result
}

/** NextOP's bookkeeping table inside each declared database. */
export const MIGRATIONS_TABLE = "_nextop_migrations"

export type MigrationResult = { applied: number[], version: number }

/**
 * Brings `db` up to the last migration. Already-applied steps are checked against their checksum;
 * a changed or missing step, or a database newer than the config, stops with an error instead of
 * running against an unknown schema. A failing step is rolled back.
 */
export function applyMigrations(db: MigratableDatabase, name: string, migrations: Migration[]): MigrationResult {
    db.exec(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)`)
    const rows = db.prepare(`SELECT version, checksum FROM ${MIGRATIONS_TABLE} ORDER BY version`).all() as { version: number, checksum: string }[]

    rows.forEach((row, index) => {
        const version = Number(row.version)
        if (version !== index + 1) {
            throw new DatabaseConfigError(`${name}: migration history is broken (expected version ${index + 1}, found ${version}).`)
        }
        if (version > migrations.length) {
            throw new DatabaseConfigError(
                `${name}: the database is at migration ${rows.length}, but nextop.config declares only ${migrations.length}. ` +
                "Migrations can't be removed (is this an older version of the app?).")
        }
        if (row.checksum !== migrationChecksum(migrations[version - 1])) {
            throw new DatabaseConfigError(`${name}: migration ${version} changed after it was applied. Add a new migration instead of editing it.`)
        }
    })

    const applied: number[] = []
    for (let index = rows.length; index < migrations.length; index++) {
        const version = index + 1
        db.exec("BEGIN")
        try {
            for (const sql of statementsOf(migrations[index])) db.exec(sql)
            db.prepare(`INSERT INTO ${MIGRATIONS_TABLE} (version, checksum, applied_at) VALUES (?, ?, ?)`)
                .run(version, migrationChecksum(migrations[index]), Date.now())
            db.exec("COMMIT")
        } catch (error) {
            try { db.exec("ROLLBACK") } catch { /* already rolled back */ }
            const reason = error instanceof Error ? error.message : String(error)
            throw new DatabaseConfigError(`${name}: migration ${version} failed: ${reason}`)
        }
        applied.push(version)
    }
    return { applied, version: migrations.length }
}

/**
 * Loads node:sqlite without a static import (keeps bundlers and older type definitions out of it).
 * Node flags the module as experimental and warns once on load; under `next dev` that warning ends
 * up in Next's error overlay as a "Console Error". Only that one warning is dropped, and only
 * while the module loads.
 */
export function loadSqlite(): { DatabaseSync: new (path: string) => MigratableDatabase & { close(): void } } {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => any }).getBuiltinModule
    const emitWarning = process.emitWarning
    process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]) {
        const message = typeof warning === "string" ? warning : warning?.message
        if (/SQLite is an experimental feature/i.test(String(message))) return
        return (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest)
    } as typeof process.emitWarning
    let sqlite: any
    try {
        sqlite = getBuiltin?.("node:sqlite")
    } finally {
        process.emitWarning = emitWarning
    }
    if (!sqlite?.DatabaseSync) throw new Error("node:sqlite is not available in this Electron/Node version.")
    return sqlite
}
