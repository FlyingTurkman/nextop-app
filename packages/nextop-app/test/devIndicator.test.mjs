import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    resolveDevIndicator, createDevLog, scanAppRoutes, sanitizeDevSettings, createDevSettingsStore, releaseDir,
} from '../dist/runtime/devIndicator.js'

const DEFAULTS = { position: 'bottom-left', build: true, buildTarget: 'dir', devtoolsMode: 'detach' }

test('dev indicator: on by default in dev, never in production', () => {
    assert.deepEqual(resolveDevIndicator(undefined, true), DEFAULTS)
    assert.deepEqual(resolveDevIndicator(true, true), DEFAULTS)
    assert.equal(resolveDevIndicator(false, true), null)
    assert.equal(resolveDevIndicator(undefined, false), null)
    assert.equal(resolveDevIndicator({ position: 'top-right' }, false), null)
})

test('dev indicator: config values are validated', () => {
    assert.deepEqual(resolveDevIndicator({ position: 'top-right' }, true), { ...DEFAULTS, position: 'top-right' })
    assert.deepEqual(resolveDevIndicator({ position: 'middle' }, true), DEFAULTS)
    assert.deepEqual(resolveDevIndicator({}, true), DEFAULTS)
    assert.deepEqual(resolveDevIndicator({ build: false, buildTarget: 'installer' }, true), { ...DEFAULTS, build: false, buildTarget: 'installer' })
    assert.deepEqual(resolveDevIndicator({ buildTarget: 'zip' }, true), DEFAULTS)
    assert.deepEqual(resolveDevIndicator({ devtoolsMode: 'right' }, true), { ...DEFAULTS, devtoolsMode: 'right' })
    assert.deepEqual(resolveDevIndicator({ devtoolsMode: 'left' }, true), DEFAULTS)
})

test('dev settings: sanitized, saved over the config, reset drops the file', () => {
    assert.deepEqual(sanitizeDevSettings({ position: 'top-left', buildTarget: 'installer', build: false, x: 1 }), { position: 'top-left', buildTarget: 'installer' })
    assert.deepEqual(sanitizeDevSettings({ position: 'middle', buildTarget: 1 }), {})
    assert.deepEqual(sanitizeDevSettings({ devtoolsMode: 'bottom' }), { devtoolsMode: 'bottom' })
    assert.deepEqual(sanitizeDevSettings('nope'), {})

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextop-devsettings-'))
    const file = path.join(dir, 'nested', 'nextop-dev-indicator.json')
    try {
        const store = createDevSettingsStore(file, DEFAULTS)
        assert.deepEqual(store.get(), DEFAULTS)
        assert.deepEqual(store.update({ position: 'top-right', build: false }), { ...DEFAULTS, position: 'top-right' })
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { position: 'top-right' })
        // A new launch reads the saved value; the config's build flag can't be changed from the panel.
        assert.deepEqual(createDevSettingsStore(file, { ...DEFAULTS, build: false }).get(), { ...DEFAULTS, build: false, position: 'top-right' })
        assert.deepEqual(store.defaults(), { position: 'bottom-left', buildTarget: 'dir', devtoolsMode: 'detach' })
        assert.deepEqual(store.reset(), DEFAULTS)
        assert.equal(fs.existsSync(file), false)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('build output folder follows package.json build.directories.output', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nextop-release-'))
    try {
        assert.equal(releaseDir(dir), path.join(dir, 'release'))
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ build: { directories: { output: 'out/pkg' } } }))
        assert.equal(releaseDir(dir), path.join(dir, 'out', 'pkg'))
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('dev log: per window + shared server calls, newest first, bounded, own channels skipped', () => {
    const log = createDevLog(3)
    const entry = (at, channel, ok = true) => ({ at, channel, ok, durationMs: 1 })
    log.push(1, entry(1, 'fs:readFile', false))
    log.push(2, entry(2, 'store:get'))
    log.push(null, entry(3, 'server:command'))
    log.push(1, entry(4, 'nextop:dev:info'))
    assert.deepEqual(log.list(1).map((e) => e.channel), ['server:command', 'fs:readFile'])
    assert.deepEqual(log.list(2).map((e) => e.channel), ['server:command', 'store:get'])

    for (let i = 10; i < 15; i++) log.push(1, entry(i, `window:${i}`))
    assert.deepEqual(log.list(1).map((e) => e.at), [14, 13, 12])

    assert.equal(log.hasWindow(1), true)
    log.forget(1)
    assert.equal(log.hasWindow(1), false)
    assert.deepEqual(log.list(1).map((e) => e.channel), ['server:command'])

    // Clearing empties one window's view (incl. shared server calls so far), not the others'.
    log.push(2, entry(20, 'store:set'))
    log.clear(2)
    assert.deepEqual(log.list(2), [])
    assert.deepEqual(log.list(1).map((e) => e.channel), ['server:command'])
    log.push(null, entry(Date.now() + 1000, 'server:later'))
    assert.deepEqual(log.list(2).map((e) => e.channel), ['server:later'])
})

test('route scan: pages, route handlers, groups, dynamic segments; private/parallel/intercepting skipped', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nextop-routes-'))
    try {
        const files = [
            'app/page.tsx', 'app/layout.tsx', 'app/about/page.tsx', 'app/(marketing)/pricing/page.tsx',
            'app/blog/[slug]/page.tsx', 'app/docs/[...path]/page.mdx', 'app/shop/[[...category]]/page.jsx',
            'app/api/hello/route.ts', 'app/_private/page.tsx', 'app/@modal/page.tsx',
            'app/feed/(.)photo/page.tsx', 'app/settings/layout.tsx',
        ]
        for (const file of files) {
            fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
            fs.writeFileSync(path.join(root, file), '')
        }
        assert.deepEqual(scanAppRoutes(root), [
            { path: '/', kind: 'page', dynamic: false },
            { path: '/about', kind: 'page', dynamic: false },
            { path: '/blog/[slug]', kind: 'page', dynamic: true },
            { path: '/docs/[...path]', kind: 'page', dynamic: true },
            { path: '/pricing', kind: 'page', dynamic: false },
            { path: '/shop/[[...category]]', kind: 'page', dynamic: true },
            { path: '/api/hello', kind: 'api', dynamic: false },
        ])
        assert.deepEqual(scanAppRoutes(path.join(root, 'missing')), [])
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
