/** @type {import('next').NextConfig} */
const nextConfig = {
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
