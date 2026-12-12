import { createProxy } from 'nextop-app/proxy'

// Content Security Policy with a per-request nonce. Add sources in nextop.config.ts
// (security.csp, e.g. { connectSrc: ['https://api.example.com'] }) or turn it off with csp: false.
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
