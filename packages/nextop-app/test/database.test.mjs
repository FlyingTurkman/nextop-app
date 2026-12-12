import { test } from "node:test"
import assert from "node:assert/strict"
import {
    DatabaseConfigError, applyMigrations, configureConnection, databaseFileName, isValidDatabaseName,
    loadSqlite, migrationChecksum, normalizeDatabases,
} from "../dist/db/migrate.js"

const { DatabaseSync } = loadSqlite()
const memory = () => new DatabaseSync(":memory:")
const tables = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name)

test("database names map to files in userData", () => {
    assert.equal(databaseFileName("notes"), "notes.db")
    assert.equal(databaseFileName("notes.db"), "notes.db")
    assert.equal(databaseFileName("cache.sqlite"), "cache.sqlite")
    for (const bad of ["", "../x", "a/b", "a\\b", ".hidden", "a..b", "x".repeat(65), 42]) {
        assert.equal(isValidDatabaseName(bad), false, String(bad))
    }
    assert.throws(() => databaseFileName("../etc"), DatabaseConfigError)
})

test("normalizeDatabases validates the config", () => {
    assert.equal(normalizeDatabases(undefined).size, 0)
    const result = normalizeDatabases({ notes: { migrations: ["CREATE TABLE a (x)"] }, cache: {} })
    assert.deepEqual([...result.keys()], ["notes.db", "cache.db"])
    assert.deepEqual(result.get("cache.db").migrations, [])
    assert.throws(() => normalizeDatabases({ notes: {}, "notes.db": {} }), /declared twice/)
    assert.throws(() => normalizeDatabases({ notes: { migrations: "CREATE TABLE a (x)" } }), /must be an array/)
    assert.throws(() => normalizeDatabases({ notes: { migrations: ["  "] } }), /migration 1/)
    assert.throws(() => normalizeDatabases({ notes: { migrations: [42] } }), /migration 1/)
    assert.throws(() => normalizeDatabases({ "../x": {} }), /Invalid database name/)
    assert.throws(() => normalizeDatabases([]), /must be an object/)
})

test("applyMigrations runs each step once, in order", () => {
    const db = memory()
    configureConnection(db)
    const migrations = [
        "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
        ["ALTER TABLE notes ADD COLUMN created_at INTEGER", "CREATE INDEX notes_created ON notes(created_at)"],
    ]
    assert.deepEqual(applyMigrations(db, "notes", migrations), { applied: [1, 2], version: 2 })
    assert.deepEqual(applyMigrations(db, "notes", migrations), { applied: [], version: 2 })
    assert.ok(tables(db).includes("notes"))

    // Appending a migration applies only the new one.
    const more = [...migrations, "CREATE TABLE tags (name TEXT PRIMARY KEY)"]
    assert.deepEqual(applyMigrations(db, "notes", more), { applied: [3], version: 3 })
    assert.ok(tables(db).includes("tags"))
})

test("applyMigrations rolls back a failing step", () => {
    const db = memory()
    const migrations = [
        "CREATE TABLE a (x)",
        ["CREATE TABLE b (y)", "THIS IS NOT SQL"],
    ]
    assert.throws(() => applyMigrations(db, "notes", migrations), /notes: migration 2 failed/)
    assert.ok(tables(db).includes("a"))
    assert.ok(!tables(db).includes("b"), "step 2 was rolled back")
    // Fixed step 2 then applies.
    assert.deepEqual(applyMigrations(db, "notes", ["CREATE TABLE a (x)", "CREATE TABLE b (y)"]).applied, [2])
})

test("applyMigrations refuses edited or removed migrations", () => {
    const db = memory()
    applyMigrations(db, "notes", ["CREATE TABLE a (x)", "CREATE TABLE b (y)"])
    assert.throws(() => applyMigrations(db, "notes", ["CREATE TABLE a (x, z)", "CREATE TABLE b (y)"]), /migration 1 changed/)
    assert.throws(() => applyMigrations(db, "notes", ["CREATE TABLE a (x)"]), /at migration 2, but nextop.config declares only 1/)
})

test("migrationChecksum ignores surrounding whitespace, not content", () => {
    assert.equal(migrationChecksum("CREATE TABLE a (x)"), migrationChecksum("  CREATE TABLE a (x)\n"))
    assert.equal(migrationChecksum(["CREATE TABLE a (x)"]), migrationChecksum("CREATE TABLE a (x)"))
    assert.notEqual(migrationChecksum("CREATE TABLE a (x)"), migrationChecksum("CREATE TABLE a (y)"))
})

test("configureConnection turns on foreign keys", () => {
    const db = memory()
    configureConnection(db)
    assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1)
})
