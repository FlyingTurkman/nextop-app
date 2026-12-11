'use client'

import { useState, useCallback, useRef } from 'react'
import { getDesktop, getIpc, serializeMenu } from './desktop.js'

export type NextopAppMenuItem = {
  label?: string
  type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  /** Runs in the renderer when the item is clicked (routed back over IPC by id). */
  click?: () => void
  role?:
    | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'pasteandmatchstyle' | 'selectall' | 'delete'
    | 'minimize' | 'close' | 'quit' | 'reload' | 'forcereload' | 'toggledevtools'
    | 'resetzoom' | 'zoomin' | 'zoomout' | 'togglefullscreen' | 'window' | 'help'
    | 'about' | 'services' | 'hide' | 'hideothers' | 'unhide' | 'showhelp' | 'front'
  accelerator?: string
  submenu?: NextopAppMenuItem[]
  enabled?: boolean
  visible?: boolean
  checked?: boolean
  id?: string
  toolTip?: string
  registerAccelerator?: boolean
  sublabel?: string
  icon?: string
}

type MenuUpdate = NextopAppMenuItem[] | ((prev: NextopAppMenuItem[]) => NextopAppMenuItem[])

export function useMenu(): [NextopAppMenuItem[], (newMenu: MenuUpdate) => void] {
  const [menu, setInternalMenu] = useState<NextopAppMenuItem[]>([])
  const menuRef = useRef(menu)

  const setMenu = useCallback((newMenu: MenuUpdate) => {
    const resolved = typeof newMenu === 'function' ? newMenu(menuRef.current) : newMenu
    menuRef.current = resolved
    setInternalMenu(resolved)

    const template = serializeMenu(resolved, 'app') ?? []
    const ipc = getIpc()
    if (ipc) {
      ipc.send('set-menu', template)
    } else {
      getDesktop()?.menu?.setMenu(template)
    }
  }, [])

  return [menu, setMenu]
}
