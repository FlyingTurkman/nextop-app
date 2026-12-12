// 2.1: signed window roles for server requests, Content Security Policy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    signCaller, verifyCaller, resolveRequestCaller, NEXTOP_ROLE_HEADER, NEXTOP_WINDOW_HEADER, UNKNOWN_ROLE,
} from '../dist/runtime/requestGuard.js'
import { buildContentSecurityPolicy, readCspConfig } from '../dist/proxy/csp.js'

const KEY = 'a'.repeat(64)

test('caller header: sign + verify round trip (role + window id)', () => {
    for (const role of ['main', 'internal', 'settings-window']) {
        assert.deepEqual(verifyCaller(signCaller(role, 7, KEY), KEY), { role, windowId: 7 })
    }
    assert.deepEqual(verifyCaller(signCaller('unknown', null, KEY), KEY), { role: 'unknown', windowId: null })
})

test('caller header: forged, foreign-key and malformed values are rejected', () => {
    const signed = signCaller('internal', 3, KEY)
    // A page claiming a better role, or another window, with the old signature.
    assert.equal(verifyCaller(signed.replace(/^internal/, 'main'), KEY), null)
    assert.equal(verifyCaller(signed.replace('.3.', '.4.'), KEY), null)
    assert.equal(verifyCaller(signCaller('main', 1, 'b'.repeat(64)), KEY), null)
    for (const value of [undefined, '', 'main', '.abc', 'main.', 'main.1', ['main.1.x'], 'ma in.1.' + 'f'.repeat(64),
        'main.01.' + 'f'.repeat(64), 'main.-1.' + 'f'.repeat(64), 'main.1.2.' + 'f'.repeat(64)]) {
        assert.equal(verifyCaller(value, KEY), null, JSON.stringify(value))
    }
    assert.throws(() => signCaller('bad role', 1, KEY))
    assert.throws(() => signCaller('main', -1, KEY))
    assert.throws(() => signCaller('main', 1.5, KEY))
})

test('caller header: the server only ever sees a verified role and window', () => {
    const headers = { [NEXTOP_ROLE_HEADER]: signCaller('internal', 12, KEY), [NEXTOP_WINDOW_HEADER]: '1' }
    assert.deepEqual(resolveRequestCaller(headers, KEY), { role: 'internal', windowId: 12 })
    assert.equal(headers[NEXTOP_ROLE_HEADER], 'internal')
    assert.equal(headers[NEXTOP_WINDOW_HEADER], '12')

    // A page-supplied window header never survives.
    const forged = { [NEXTOP_ROLE_HEADER]: 'main', [NEXTOP_WINDOW_HEADER]: '1' }
    assert.deepEqual(resolveRequestCaller(forged, KEY), { role: UNKNOWN_ROLE, windowId: null })
    assert.equal(forged[NEXTOP_ROLE_HEADER], UNKNOWN_ROLE)
    assert.equal(NEXTOP_WINDOW_HEADER in forged, false)

    const missing = {}
    assert.deepEqual(resolveRequestCaller(missing, KEY), { role: UNKNOWN_ROLE, windowId: null })

    // Without a key (no role signing) the headers are dropped and there is no caller.
    const legacy = { [NEXTOP_ROLE_HEADER]: 'main', [NEXTOP_WINDOW_HEADER]: '1' }
    assert.equal(resolveRequestCaller(legacy, undefined), null)
    assert.equal(NEXTOP_ROLE_HEADER in legacy, false)
    assert.equal(NEXTOP_WINDOW_HEADER in legacy, false)
})

const directives = (policy) => Object.fromEntries(policy.split('; ').map((d) => {
    const [name, ...sources] = d.split(' ')
    return [name, sources]
}))

test('CSP: production policy is strict', () => {
    const p = directives(buildContentSecurityPolicy({ nonce: 'abc123==', dev: false }))
    assert.deepEqual(p['script-src'], ["'self'", "'nonce-abc123=='", "'strict-dynamic'"])
    assert.deepEqual(p['object-src'], ["'none'"])
    assert.deepEqual(p['base-uri'], ["'none'"])
    assert.deepEqual(p['frame-ancestors'], ["'none'"])
    assert.deepEqual(p['connect-src'], ["'self'"])
    assert.ok(!p['script-src'].includes("'unsafe-eval'"))
    assert.ok(!p['script-src'].includes("'unsafe-inline'"))
})

test('CSP: dev adds only what the Next dev server needs', () => {
    const p = directives(buildContentSecurityPolicy({ nonce: 'abc', dev: true }))
    assert.ok(p['script-src'].includes("'unsafe-eval'"))
    assert.ok(p['connect-src'].includes('ws://127.0.0.1:*'))
})

test('CSP: extra sources are merged per directive; injection is refused', () => {
    const p = directives(buildContentSecurityPolicy({
        nonce: 'abc', dev: false,
        config: { connectSrc: ['https://api.example.com', "'self'"], frameSrc: ['https://www.youtube.com'] },
    }))
    assert.deepEqual(p['connect-src'], ["'self'", 'https://api.example.com'])
    assert.deepEqual(p['frame-src'], ["'self'", 'https://www.youtube.com'])

    assert.throws(() => buildContentSecurityPolicy({ nonce: 'abc', dev: false, config: { connectSrc: ["https://x; script-src *"] } }))
    assert.throws(() => buildContentSecurityPolicy({ nonce: 'abc', dev: false, config: { imgSrc: 'https://x' } }))
    assert.throws(() => buildContentSecurityPolicy({ nonce: "x' 'unsafe-inline", dev: false }))
})

test('CSP: config passed through the environment', () => {
    assert.deepEqual(readCspConfig(undefined), {})
    assert.equal(readCspConfig('false'), false)
    assert.deepEqual(readCspConfig('{"connectSrc":["https://a"]}'), { connectSrc: ['https://a'] })
    assert.deepEqual(readCspConfig('not json'), {})
})
