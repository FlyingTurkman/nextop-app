// DOCS.md §14.1 — the template's proxy.ts (Content Security Policy with a per-request nonce).
import { createProxy } from 'nextop-app/proxy'

export const proxy = createProxy()

export const config = {
    matcher: [
        {
            source: '/((?!_next/static|_next/image|favicon.ico).*)',
            missing: [
                { type: 'header', key: 'next-router-prefetch' },
                { type: 'header', key: 'purpose', value: 'prefetch' },
            ],
        },
    ],
}
