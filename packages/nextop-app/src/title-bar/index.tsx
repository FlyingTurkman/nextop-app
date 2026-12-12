'use client'

import type { CSSProperties, ReactNode } from "react"
import { useWindow } from "../hooks/useWindow.js"

export type TitleBarProps = {
    title?: ReactNode
    /** Extra content between the title and the window buttons (search box, tabs, …). */
    children?: ReactNode
    height?: number
    className?: string
    style?: CSSProperties
    /** Hide the minimize/maximize/close buttons (e.g. macOS with titleBarStyle "hidden"). */
    hideControls?: boolean
}

const drag = { WebkitAppRegion: "drag" } as CSSProperties
const noDrag = { WebkitAppRegion: "no-drag" } as CSSProperties

const buttonStyle: CSSProperties = {
    ...noDrag,
    width: 46,
    height: "100%",
    border: "none",
    background: "transparent",
    color: "inherit",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "default",
}

function Icon({ d }: { d: string }) {
    return (
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d={d} stroke="currentColor" strokeWidth="1" fill="none" />
        </svg>
    )
}

/**
 * Draggable title bar for frameless windows (`window: { frame: false }` in nextop.config.ts).
 * Interactive children should set `-webkit-app-region: no-drag`. On the web it renders the title
 * without window buttons.
 */
export default function TitleBar({ title, children, height = 36, className, style, hideControls }: TitleBarProps) {
    const { minimize, maximize, close, isMaximized, isAvailable } = useWindow()

    return (
        <div
            className={className}
            style={{ ...drag, height, display: "flex", alignItems: "center", userSelect: "none", ...style }}
        >
            <div style={{ flex: "0 1 auto", padding: "0 12px", fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {title}
            </div>
            <div style={{ flex: 1, minWidth: 0, height: "100%", display: "flex", alignItems: "center" }}>{children}</div>
            {isAvailable && !hideControls && (
                <div style={{ ...noDrag, display: "flex", height: "100%" }}>
                    <button type="button" aria-label="Minimize" style={buttonStyle} onClick={minimize}>
                        <Icon d="M1 5.5h8" />
                    </button>
                    <button type="button" aria-label={isMaximized ? "Restore" : "Maximize"} style={buttonStyle} onClick={maximize}>
                        <Icon d={isMaximized ? "M2.5 3.5h5v5h-5zM3.5 1.5h5v5" : "M1.5 1.5h7v7h-7z"} />
                    </button>
                    <button type="button" aria-label="Close" style={buttonStyle} onClick={close}>
                        <Icon d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
                    </button>
                </div>
            )}
        </div>
    )
}
