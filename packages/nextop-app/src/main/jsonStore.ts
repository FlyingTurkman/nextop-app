/**
 * JSON-file-backed key/value store shared by useStore and useSecureStore.
 * - Every operation on a file runs through a per-file queue, so concurrent `set` calls can't
 *   read the same snapshot and overwrite each other's changes.
 * - Writes are atomic: data goes to a temp file which is then renamed over the target, so a crash
 *   mid-write never leaves a truncated/corrupt store behind.
 * Does not import `electron` (unit-testable with plain Node).
 */
import fs from "fs/promises"

const queues = new Map<string, Promise<unknown>>()
let tmpCounter = 0

/** Runs `task` after every previously queued task for `file` has settled. */
export function withFileLock<T>(file: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(file) ?? Promise.resolve()
    const run = previous.then(task, task)
    const settled = run.then(() => undefined, () => undefined)
    queues.set(file, settled)
    settled.then(() => {
        if (queues.get(file) === settled) queues.delete(file)
    })
    return run
}

export async function readJsonFile<T extends object = Record<string, unknown>>(file: string): Promise<T> {
    try {
        const parsed = JSON.parse(await fs.readFile(file, "utf-8"))
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : ({} as T)
    } catch {
        return {} as T
    }
}

export async function writeJsonFileAtomic(file: string, data: unknown): Promise<void> {
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`
    await fs.writeFile(tmp, JSON.stringify(data), "utf-8")
    try {
        await fs.rename(tmp, file)
    } catch (error) {
        await fs.rm(tmp, { force: true })
        throw error
    }
}

/** A serialized, atomically-persisted JSON object store. */
export function createJsonStore<V = unknown>(file: string) {
    const read = () => readJsonFile<Record<string, V>>(file)

    /** Read-modify-write under the file lock. */
    const update = <R>(mutate: (store: Record<string, V>) => R) =>
        withFileLock(file, async () => {
            const store = await read()
            const result = mutate(store)
            await writeJsonFileAtomic(file, store)
            return result
        })

    return {
        get: (key: string) => withFileLock(file, async () => {
            const store = await read()
            return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null
        }),
        has: (key: string) => withFileLock(file, async () =>
            Object.prototype.hasOwnProperty.call(await read(), key)),
        set: (key: string, value: V) => update((store) => { store[key] = value; return true }),
        remove: (key: string) => update((store) => { delete store[key]; return true }),
        clear: () => withFileLock(file, async () => { await writeJsonFileAtomic(file, {}); return true }),
        /** Every entry (dev indicator's store viewer). */
        all: () => withFileLock(file, read),
    }
}
