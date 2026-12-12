import path from 'node:path'

// This repo has two lockfiles (the repo root and test/), and the linked nextop-app lives outside
// test/: trace and bundle from the repo root, and say so, so Next doesn't have to guess (warning).
const repoRoot = path.join(import.meta.dirname, '..')

/** @type {import('next').NextConfig} */
const nextConfig = {
    turbopack: { root: repoRoot },
    outputFileTracingRoot: repoRoot,
    // The desktop package is read-only, so the image optimization cache cannot be written;
    // disable optimization and serve images as-is.
    images: {
        unoptimized: true
    },
    allowedDevOrigins: ['127.0.0.1'],
    // Packaged apps ship only the traced server (.next/standalone) inside app.asar.
    output: 'standalone',
    // NextOP draws its own dev indicator (devIndicator in nextop.config.ts). Build and runtime
    // errors still open Next's error overlay.
    devIndicators: false,
}

export default nextConfig
