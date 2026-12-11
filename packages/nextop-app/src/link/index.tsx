'use client'

import NextLink, { type LinkProps as NextLinkProps } from 'next/link'
import type { MouseEvent, ReactNode } from 'react'
import { getIpc } from '../hooks/desktop.js'

/**
 * Cosmetic options for an internal window opened by `<Link target="_blank">`.
 * `webPreferences` and `icon` are intentionally not accepted: internal windows always use NextOP's
 * secure webPreferences, and their icon comes from registerNextOP's `icon` option.
 */
export type InternalWindowOptions = {
    width?: number
    height?: number
    x?: number
    y?: number
    useContentSize?: boolean
    center?: boolean
    minWidth?: number
    minHeight?: number
    maxWidth?: number
    maxHeight?: number
    resizable?: boolean
    movable?: boolean
    minimizable?: boolean
    maximizable?: boolean
    closable?: boolean
    focusable?: boolean
    alwaysOnTop?: boolean
    fullscreen?: boolean
    fullscreenable?: boolean
    simpleFullscreen?: boolean
    skipTaskbar?: boolean
    title?: string
    frame?: boolean
    autoHideMenuBar?: boolean
    backgroundColor?: string
    hasShadow?: boolean
    opacity?: number
    transparent?: boolean
}

export type LinkProps = NextLinkProps & {
    isExternal?: boolean
    children?: ReactNode
    className?: string
    target?: string
    /** Options for the internal window opened by `target="_blank"` (same-origin hrefs only). */
    internalOptions?: InternalWindowOptions
}

export default function Link({ isExternal = false, href, onClick, children, className, target, internalOptions, ...props }: LinkProps) {
    return (
        <NextLink
            {...props}
            href={href}
            className={className}
            target={target}
            onClick={(e: MouseEvent<HTMLAnchorElement>) => {
                onClick?.(e)
                if (e.defaultPrevented) return

                // Outside Electron (web), fall through to normal link behaviour.
                if (typeof window === 'undefined' || !window.desktop) return

                if (isExternal && typeof href === 'string') {
                    window.nextop?.openExternal(href)
                    e.preventDefault()
                } else if (target === '_blank') {
                    const ipc = getIpc()
                    if (ipc) {
                        const url = typeof href === 'string' ? href : e.currentTarget.href
                        ipc.send('open-internal-window', url, internalOptions)
                        e.preventDefault()
                    }
                }
            }}
        >
            {children}
        </NextLink>
    )
}
