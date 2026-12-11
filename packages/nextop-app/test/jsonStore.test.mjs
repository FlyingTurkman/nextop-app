import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createJsonStore } from '../dist/main/jsonStore.js'

test('concurrent sets do not lose writes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nextop-store-'))
    const file = path.join(dir, 'store.json')
    const store = createJsonStore(file)

    await Promise.all(Array.from({ length: 50 }, (_, i) => store.set(`k${i}`, i)))

    const saved = JSON.parse(await fs.readFile(file, 'utf-8'))
    assert.equal(Object.keys(saved).length, 50)
    assert.equal(await store.get('k7'), 7)
    assert.equal(await store.has('k7'), true)
    await store.remove('k7')
    assert.equal(await store.get('k7'), null)
    await store.clear()
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf-8')), {})

    const leftovers = (await fs.readdir(dir)).filter((f) => f.endsWith('.tmp'))
    assert.deepEqual(leftovers, [])
    await fs.rm(dir, { recursive: true, force: true })
})

test('a failing task does not block the queue', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nextop-store-'))
    const store = createJsonStore(path.join(dir, 'missing-dir', 'store.json'))
    await assert.rejects(store.set('a', 1))
    assert.equal(await store.get('a'), null)
    await fs.rm(dir, { recursive: true, force: true })
})
