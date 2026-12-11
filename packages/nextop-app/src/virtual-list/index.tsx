'use client'

import {
    Children, isValidElement, useEffect, useLayoutEffect, useRef, useState,
    type CSSProperties, type HTMLAttributes, type ReactNode, type UIEvent,
} from "react"

export type VirtualListProps = HTMLAttributes<HTMLDivElement> & {
    children?: ReactNode
    /**
     * Fixed row height in px. When set, the list is truly windowed: only the visible rows (plus
     * `overscan`) are mounted, and the container itself scrolls — give it a height
     * (e.g. `style={{ height: 400 }}` or a flex/grid parent).
     */
    itemHeight?: number
    /** Extra rows rendered above/below the viewport in fixed mode. Default 5. */
    overscan?: number
    /**
     * Variable-height mode (no `itemHeight`): placeholder height for rows that haven't been
     * measured yet. Rows that scroll out keep their measured height, so there is no layout jump.
     * Default 40.
     */
    estimatedItemHeight?: number
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect

function keyOf(child: ReactNode, index: number) {
    return isValidElement(child) && child.key != null ? child.key : index
}

/**
 * Renders long lists without mounting every row.
 * - With `itemHeight`: real windowing (O(visible) DOM nodes).
 * - Without it: off-screen rows are replaced by placeholders sized to their last measured height.
 */
export default function VirtualList({ itemHeight, ...props }: VirtualListProps) {
    return itemHeight && itemHeight > 0
        ? <FixedVirtualList itemHeight={itemHeight} {...props} />
        : <MeasuredVirtualList {...props} />
}

function FixedVirtualList({ children, itemHeight, overscan = 5, estimatedItemHeight: _unused, style, onScroll, ...props }: VirtualListProps & { itemHeight: number }) {
    const containerRef = useRef<HTMLDivElement>(null)
    const [scrollTop, setScrollTop] = useState(0)
    const [viewportHeight, setViewportHeight] = useState(0)

    useIsomorphicLayoutEffect(() => {
        const el = containerRef.current
        if (!el) return
        setViewportHeight(el.clientHeight)
        const observer = new ResizeObserver(() => setViewportHeight(el.clientHeight))
        observer.observe(el)
        return () => observer.disconnect()
    }, [])

    const items = Children.toArray(children)
    const total = items.length
    const first = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan)
    const last = Math.min(total, Math.ceil((scrollTop + viewportHeight) / itemHeight) + overscan)

    const containerStyle: CSSProperties = { overflowY: "auto", position: "relative", ...style }

    return (
        <div
            ref={containerRef}
            {...props}
            style={containerStyle}
            onScroll={(e: UIEvent<HTMLDivElement>) => {
                setScrollTop(e.currentTarget.scrollTop)
                onScroll?.(e)
            }}
        >
            <div style={{ height: total * itemHeight, position: "relative" }}>
                {items.slice(first, last).map((child, offset) => {
                    const index = first + offset
                    return (
                        <div
                            key={keyOf(child, index)}
                            data-index={index}
                            style={{ position: "absolute", top: index * itemHeight, left: 0, right: 0, height: itemHeight }}
                        >
                            {child}
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

function MeasuredVirtualList({ children, estimatedItemHeight = 40, overscan: _unused, ...props }: VirtualListProps) {
    const [visible, setVisible] = useState<Set<number>>(() => new Set())
    const heights = useRef(new Map<number, number>())
    const containerRef = useRef<HTMLDivElement>(null)
    const items = Children.toArray(children)

    useEffect(() => {
        const container = containerRef.current
        if (!container) return

        const scrollRoot = container.scrollHeight > container.clientHeight ? container : null
        const observer = new IntersectionObserver((entries) => {
            setVisible((prev) => {
                const next = new Set(prev)
                for (const entry of entries) {
                    const index = Number((entry.target as HTMLElement).dataset.index)
                    if (entry.isIntersecting) {
                        next.add(index)
                    } else {
                        // Remember the real height before unmounting, so the placeholder matches it.
                        if (next.has(index) && entry.boundingClientRect.height > 0) {
                            heights.current.set(index, entry.boundingClientRect.height)
                        }
                        next.delete(index)
                    }
                }
                return next
            })
        }, { root: scrollRoot, rootMargin: "300px 0px" })

        container.querySelectorAll(":scope > [data-index]").forEach((node) => observer.observe(node))
        return () => observer.disconnect()
    }, [items.length])

    return (
        <div ref={containerRef} {...props}>
            {items.map((child, index) => {
                const isVisible = visible.has(index)
                return (
                    <div
                        key={keyOf(child, index)}
                        data-index={index}
                        style={isVisible ? undefined : { height: heights.current.get(index) ?? estimatedItemHeight }}
                    >
                        {isVisible ? child : null}
                    </div>
                )
            })}
        </div>
    )
}
