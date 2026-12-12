// 2.1: signed window roles for server requests, Content Security Policy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    signRole, verifyRole, resolveRequestRole, NEXTOP_ROLE_HEADER, UNKNOWN_ROLE,
} from '../dist/runtime/requestGuard.js'
import { buildContentSecurityPolicy, readCspConfig } from '../dist/proxy/csp.js'

const KEY = 'a'.repeat(64)

test('role header: sign + verify round trip', () => {
    for (const role of ['main', 'internal', 'settings-window']) {
        assert.equal(verifyRole(signRole(role, KEY), KEY), role)
    }
})

test('role header: forged, foreign-key and malformed values are rejected', () => {
    const signed = signRole('internal', KEY)
    // A page claiming a better role with the old signature.
    assert.equal(verifyRole(signed.replace(/^internal/, 'main'), KEY), null)
    assert.equal(verifyRole(signRole('main', 'b'.repeat(64)), KEY), null)
    for (const value of [undefined, '', 'main', '.abc', 'main.', ['main.x'], 'ma in.' + 'f'.repeat(64)]) {
        assert.equal(verifyRole(value, KEY), null, JSON.stringify(value))
    }
    assert.throws(() => signRole('bad role', KEY))
})

test('role header: the server only ever sees a verified role', () => {
    const headers = { [NEXTOP_ROLE_HEADER]: signRole('internal', KEY) }
    assert.equal(resolveRequestRole(headers, KEY), 'internal')
    assert.equal(headers[NEXTOP_ROLE_HEADER], 'internal')

    const forged = { [NEXTOP_ROLE_HEADER]: 'main' }
    assert.equal(resolveRequestRole(forged, KEY), UNKNOWN_ROLE)
    assert.equal(forged[NEXTOP_ROLE_HEADER], UNKNOWN_ROLE)

    const missing = {}
    assert.equal(resolveRequestRole(missing, KEY), UNKNOWN_ROLE)

    // Without a key (no role signing) the header is dropped and there is no role.
    const legacy = { [NEXTOP_ROLE_HEADER]: 'main' }
    assert.equal(resolveRequestRole(legacy, undefined), null)
    assert.equal(NEXTOP_ROLE_HEADER in legacy, false)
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
