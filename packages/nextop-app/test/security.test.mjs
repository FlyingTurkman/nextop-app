import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import {
    isAppUrl, isLoopbackHttpUrl, isAllowedExternalUrl, resolveInternalWindowUrl,
    pickRendererWindowOptions, isInsideRoot, resolveFsPath, hydrateMenuTemplate,
} from '../dist/main/security.js'

const APP = 'http://127.0.0.1:3000'

test('isAppUrl matches the exact origin only', () => {
    assert.equal(isAppUrl('http://127.0.0.1:3000/settings?x=1', APP), true)
    assert.equal(isAppUrl('http://127.0.0.1:3001/', APP), false, 'other port')
    assert.equal(isAppUrl('http://localhost:3000/', APP), false, 'other host')
    assert.equal(isAppUrl('https://127.0.0.1:3000/', APP), false, 'other scheme')
    assert.equal(isAppUrl('https://evil.com/', APP), false)
    assert.equal(isAppUrl('not a url', APP), false)
    assert.equal(isAppUrl('file:///C:/x.html', APP), false)
})

test('isLoopbackHttpUrl (legacy fallback)', () => {
    assert.equal(isLoopbackHttpUrl('http://localhost:1234/'), true)
    assert.equal(isLoopbackHttpUrl('https://evil.com/'), false)
    assert.equal(isLoopbackHttpUrl('file:///etc/passwd'), false)
})

test('isAllowedExternalUrl refuses dangerous schemes', () => {
    assert.equal(isAllowedExternalUrl('https://example.com'), true)
    assert.equal(isAllowedExternalUrl('mailto:a@b.c'), true)
    for (const url of ['file:///C:/Windows/System32/calc.exe', 'smb://host/share', 'ms-msdt:/id', 'javascript:alert(1)', '', null, 42]) {
        assert.equal(isAllowedExternalUrl(url), false, String(url))
    }
    assert.equal(isAllowedExternalUrl('http://example.com', ['https:']), false)
})

test('resolveInternalWindowUrl keeps windows on the app origin', () => {
    const trusted = (u) => isAppUrl(u, APP)
    assert.equal(resolveInternalWindowUrl('/settings', `${APP}/`, trusted), `${APP}/settings`)
    assert.equal(resolveInternalWindowUrl(`${APP}/a`, `${APP}/`, trusted), `${APP}/a`)
    assert.equal(resolveInternalWindowUrl('https://attacker.com', `${APP}/`, trusted), null)
    assert.equal(resolveInternalWindowUrl('//attacker.com/x', `${APP}/`, trusted), null)
    assert.equal(resolveInternalWindowUrl('http://127.0.0.1:4000/', `${APP}/`, trusted), null)
    assert.equal(resolveInternalWindowUrl({ pathname: '/x' }, `${APP}/`, trusted), null)
})

test('pickRendererWindowOptions drops webPreferences and wrong types', () => {
    const picked = pickRendererWindowOptions({
        width: 400, height: '500', title: 'Hi', frame: false, icon: 'C:/x.ico', x: NaN,
        webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
    })
    assert.deepEqual(picked, { width: 400, title: 'Hi', frame: false })
    assert.deepEqual(pickRendererWindowOptions(null), {})
})

test('fs path checks block traversal', () => {
    const root = path.join(os.tmpdir(), 'nextop-root')
    assert.equal(isInsideRoot(path.join(root, 'a', 'b.txt'), root), true)
    assert.equal(isInsideRoot(path.join(root, '..', 'x.txt'), root), false)
    assert.equal(resolveFsPath('a.txt', 'allowed', [root]), path.join(root, 'a.txt'))
    assert.throws(() => resolveFsPath('../../secret', 'allowed', [root]))
    assert.throws(() => resolveFsPath('a.txt', 'allowed', []))
    assert.throws(() => resolveFsPath('a.txt', 'none', [root]))
    assert.throws(() => resolveFsPath(123, 'all', []))
})

test('hydrateMenuTemplate maps clickId to click and drops unknown keys', () => {
    const clicked = []
    const [file] = hydrateMenuTemplate([
        { label: 'File', submenu: [{ label: 'Open', clickId: 'app:1', evil: 'x' }, { type: 'separator' }] },
    ], (id) => clicked.push(id))
    assert.equal(file.label, 'File')
    assert.equal(file.submenu.length, 2)
    assert.equal(file.submenu[0].evil, undefined)
    file.submenu[0].click()
    assert.deepEqual(clicked, ['app:1'])
    assert.deepEqual(hydrateMenuTemplate('nope', () => {}), [])
    assert.equal(hydrateMenuTemplate([{ type: 'bogus', label: 'x' }], () => {})[0].type, undefined)
})
