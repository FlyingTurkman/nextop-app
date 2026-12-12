import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capabilityForChannel, isCapabilityAllowed } from '../dist/main/capabilities.js'
import { defineCommand, runCommand, mergeCommandRegistries, CommandError } from '../dist/commands/index.js'
import { createRequestGuard } from '../dist/runtime/requestGuard.js'
import { pickRestorableBounds } from '../dist/runtime/windowState.js'
import { extractDeepLinks, createDeepLinkQueue } from '../dist/runtime/deepLink.js'

/** Tiny Standard Schema implementation for tests (what zod/valibot provide in real apps). */
const objectSchema = (shape) => ({
    '~standard': {
        version: 1,
        vendor: 'test',
        validate(value) {
            if (!value || typeof value !== 'object') return { issues: [{ message: 'Expected object' }] }
            const issues = []
            for (const [key, type] of Object.entries(shape)) {
                if (typeof value[key] !== type) issues.push({ message: `Expected ${type}`, path: [key] })
            }
            return issues.length ? { issues } : { value }
        },
    },
})

const allow = () => true

test('capabilityForChannel maps every framework channel', () => {
    assert.equal(capabilityForChannel('fs:readFile'), 'fs')
    assert.equal(capabilityForChannel('shell-execute'), 'shell')
    assert.equal(capabilityForChannel('secure-store:get'), 'secure-store')
    assert.equal(capabilityForChannel('store:get'), 'store')
    assert.equal(capabilityForChannel('nextop:command'), 'commands')
    assert.equal(capabilityForChannel('deep-link:getPending'), 'deep-link')
    assert.equal(capabilityForChannel('app:custom'), null)
})

test('capability defaults: main everything, internal UI-only', () => {
    assert.equal(isCapabilityAllowed({}, 'main', 'fs'), true)
    assert.equal(isCapabilityAllowed({}, 'internal', 'fs'), false)
    assert.equal(isCapabilityAllowed({}, 'internal', 'shell'), false)
    assert.equal(isCapabilityAllowed({}, 'internal', 'clipboard'), true)
    assert.equal(isCapabilityAllowed({ internal: ['fs'] }, 'internal', 'fs'), true)
    assert.equal(isCapabilityAllowed({ main: ['window'] }, 'main', 'fs'), false)
    assert.equal(isCapabilityAllowed(null, 'internal', 'shell'), true, 'null = no model (1.x)')
})

test('runCommand validates input and passes typed output to run', async () => {
    const registry = {
        add: defineCommand({ input: objectSchema({ a: 'number', b: 'number' }), run: ({ a, b }) => a + b }),
    }
    const opts = { caller: 'main', window: null, emit: () => {}, isAllowed: allow }
    assert.equal(await runCommand(registry, 'add', { a: 2, b: 3 }, opts), 5)
    await assert.rejects(runCommand(registry, 'add', { a: 'x', b: 3 }, opts), /a: Expected number/)
    await assert.rejects(runCommand(registry, 'nope', {}, opts), (e) => e instanceof CommandError && e.code === 'not-found')
    await assert.rejects(runCommand(registry, 'toString', {}, opts), /Unknown command/, 'prototype names are not commands')
})

test('runCommand enforces callers and capabilities, and streams events', async () => {
    const events = []
    const registry = {
        mainOnly: defineCommand({ callers: ['main'], run: () => 'ok' }),
        secret: defineCommand({ capability: 'notes:write', run: () => 'written' }),
        progress: defineCommand({ run: (_input, ctx) => { ctx.emit(50); ctx.emit(100); return 'done' } }),
    }
    const base = { window: null, emit: (e) => events.push(e), isAllowed: allow }
    await assert.rejects(runCommand(registry, 'mainOnly', undefined, { ...base, caller: 'internal' }), /cannot be called from internal/)
    assert.equal(await runCommand(registry, 'mainOnly', undefined, { ...base, caller: 'main' }), 'ok')
    await assert.rejects(runCommand(registry, 'secret', undefined, { ...base, caller: 'main', isAllowed: () => false }), /notes:write/)
    assert.equal(await runCommand(registry, 'progress', undefined, { ...base, caller: 'main' }), 'done')
    assert.deepEqual(events, [50, 100])
})

test('mergeCommandRegistries rejects duplicates and non-commands', () => {
    const a = { x: defineCommand({ run: () => 1 }) }
    assert.throws(() => mergeCommandRegistries(a, { x: defineCommand({ run: () => 2 }) }), /more than once/)
    assert.throws(() => mergeCommandRegistries({ y: () => 1 }), /defineCommand/)
    assert.deepEqual(Object.keys(mergeCommandRegistries(a, undefined, { z: defineCommand({ run: () => 3 }) })), ['x', 'z'])
})

test('request guard: host + token', () => {
    const guard = createRequestGuard(() => 3000, 'secret-token')
    assert.equal(guard.checkRequest({ host: '127.0.0.1:3000', 'x-nextop-token': 'secret-token' }).ok, true)
    assert.equal(guard.checkRequest({ host: '127.0.0.1:3000' }).ok, false, 'no token')
    assert.equal(guard.checkRequest({ host: '127.0.0.1:3000', 'x-nextop-token': 'wrong-token!' }).ok, false)
    assert.equal(guard.checkRequest({ host: 'evil.com', 'x-nextop-token': 'secret-token' }).ok, false, 'DNS rebinding')
    assert.equal(guard.checkUpgrade({ host: 'localhost:3000', origin: 'http://localhost:3000' }).ok, true)
    assert.equal(guard.checkUpgrade({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }).ok, true)
    assert.equal(guard.checkUpgrade({ host: 'evil.com:3000', origin: 'http://127.0.0.1:3000' }).ok, false)
    // A page in a browser (any other origin) can't open the dev server's WebSocket.
    assert.equal(guard.checkUpgrade({ host: '127.0.0.1:3000', origin: 'https://evil.example' }).ok, false)
    assert.equal(guard.checkUpgrade({ host: '127.0.0.1:3000' }).ok, false)
    assert.equal(createRequestGuard(() => 3000).checkRequest({ host: '127.0.0.1:3000' }).ok, true, 'token optional')
})

test('window state is only restored onto a visible display', () => {
    const screen = [{ x: 0, y: 0, width: 1920, height: 1040 }]
    assert.deepEqual(pickRestorableBounds({ x: 100, y: 100, width: 800, height: 600, isMaximized: true }, screen),
        { x: 100, y: 100, width: 800, height: 600, isMaximized: true })
    assert.equal(pickRestorableBounds({ x: 4000, y: 100, width: 800, height: 600 }, screen), null, 'disconnected monitor')
    assert.equal(pickRestorableBounds({ x: 'a' }, screen), null)
    assert.equal(pickRestorableBounds(null, screen), null)
    assert.equal(pickRestorableBounds({ x: 0, y: 0, width: 10, height: 10 }, screen).width, 200, 'min size')
})

test('deep links are extracted and queued until the renderer subscribes', () => {
    assert.deepEqual(extractDeepLinks(['app.exe', '--flag', 'myapp://open/1', 'https://x.com'], ['myapp']), ['myapp://open/1'])
    assert.deepEqual(extractDeepLinks(['MyApp://x'], ['myapp://']), ['MyApp://x'])

    const delivered = []
    const queue = createDeepLinkQueue((url) => { delivered.push(url); return true })
    queue.push('myapp://a')
    assert.deepEqual(delivered, [], 'not delivered before subscribe')
    assert.deepEqual(queue.takePending(), ['myapp://a'])
    queue.push('myapp://b')
    assert.deepEqual(delivered, ['myapp://b'])
    queue.reset()
    queue.push('myapp://c')
    assert.deepEqual(queue.takePending(), ['myapp://c'])
})

test('command client + mock desktop round-trip (renderer side)', async () => {
    globalThis.window = globalThis
    const { installMockDesktop } = await import('../dist/testing/index.js')
    const { createCommandClient } = await import('../dist/commands/client.js')

    const desktop = installMockDesktop({
        commands: {
            greet: ({ name }) => `hi ${name}`,
            work: (_input, emit) => { emit(1); emit(2); return 'done' },
        },
    })
    const api = createCommandClient()
    assert.equal(await api.greet({ name: 'Ada' }), 'hi Ada')

    const progress = []
    assert.equal(await api.work.stream(undefined, (p) => progress.push(p)), 'done')
    assert.deepEqual(progress, [1, 2])
    assert.equal(desktop.calls.filter((c) => c.channel === 'nextop:command').length, 2)

    desktop.uninstall()
    await assert.rejects(api.greet({ name: 'x' }), /only available inside a NextOP desktop window/)
    delete globalThis.window
})
