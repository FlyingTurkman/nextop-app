'use client'

import { useCallback } from "react"
import { getDesktop } from "./desktop.js"

export function useFs() {
    const readFile = useCallback(async (filePath: string): Promise<string | null> => {
        const fs = getDesktop()?.fs
        return fs ? await fs.readFile(filePath) : null
    }, [])

    const writeFile = useCallback(async (filePath: string, content: string): Promise<boolean | null> => {
        const fs = getDesktop()?.fs
        return fs ? await fs.writeFile(filePath, content) : null
    }, [])

    return { readFile, writeFile }
}
