/**
 * NextOP's default application menu, replacing Electron's (whose Help menu links to electronjs.org
 * and whose View menu keeps Reload / DevTools in packaged apps). Pure module: builds a plain
 * template that the runtime passes to `Menu.buildFromTemplate`.
 */

export type MenuHelpLink = { label: string, url: string }

export type MenuConfig = {
    /**
     * Help menu links, opened in the system browser (subject to `externalProtocols`). Under
     * `nextop dev` the menu also lists NextOP's documentation; packaged apps show only these.
     */
    help?: MenuHelpLink[]
    /** Reload, Force Reload and Toggle DevTools in the View menu (and their shortcuts). Default: dev only. */
    devTools?: boolean
}

/** The subset of Electron's MenuItemConstructorOptions the default menu uses. */
export type AppMenuItem = {
    role?: string
    label?: string
    type?: "separator"
    submenu?: AppMenuItem[]
    click?: () => void
}

/** NextOP's own links, added to the Help menu under `nextop dev` only (never shipped to users). */
export const NEXTOP_HELP_LINKS: MenuHelpLink[] = [
    { label: "NextOP Documentation", url: "https://nextopapp.vercel.app" },
    { label: "NextOP on GitHub", url: "https://github.com/FlyingTurkman/nextop-app" },
    { label: "Report a NextOP Issue", url: "https://github.com/FlyingTurkman/nextop-app/issues" },
]

export type ResolvedMenu = { help: MenuHelpLink[], devTools: boolean, frameworkHelp: boolean } | null

/** `false` → no menu; `true` / omitted → defaults. Invalid help entries are dropped. */
export function resolveMenuConfig(value: boolean | MenuConfig | undefined, dev: boolean, isAllowedUrl: (url: string) => boolean): ResolvedMenu {
    if (value === false) return null
    const config = typeof value === "object" && value !== null ? value : {}
    const help = Array.isArray(config.help)
        ? config.help.filter((link): link is MenuHelpLink =>
            !!link && typeof link.label === "string" && link.label.trim() !== "" && typeof link.url === "string" && isAllowedUrl(link.url))
        : []
    return { help, devTools: typeof config.devTools === "boolean" ? config.devTools : dev, frameworkHelp: dev }
}

const separator: AppMenuItem = { type: "separator" }

/**
 * The application menu. `menu === null` (config `menu: false`) gives no menu on Windows/Linux; on
 * macOS it keeps the app and Edit menus, without which Cmd+Q and copy/paste stop working.
 */
export function buildAppMenuTemplate(options: {
    appName: string
    platform: NodeJS.Platform
    menu: ResolvedMenu
    openUrl: (url: string) => void
}): AppMenuItem[] | null {
    const { appName, platform, menu, openUrl } = options
    const mac = platform === "darwin"

    const appMenu: AppMenuItem = {
        label: appName,
        submenu: [
            { role: "about" }, separator,
            { role: "services" }, separator,
            { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, separator,
            { role: "quit" },
        ],
    }
    const editMenu: AppMenuItem = {
        label: "Edit",
        submenu: [
            { role: "undo" }, { role: "redo" }, separator,
            { role: "cut" }, { role: "copy" }, { role: "paste" },
            ...(mac ? [{ role: "pasteAndMatchStyle" }] : []),
            { role: "delete" }, separator,
            { role: "selectAll" },
        ],
    }

    if (!menu) return mac ? [appMenu, editMenu] : null

    const template: AppMenuItem[] = []
    if (mac) template.push(appMenu)
    template.push({ label: "File", submenu: [mac ? { role: "close" } : { role: "quit" }] })
    template.push(editMenu)
    template.push({
        label: "View",
        submenu: [
            ...(menu.devTools ? [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, separator] : []),
            { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, separator,
            { role: "togglefullscreen" },
        ],
    })
    template.push({
        label: "Window",
        submenu: mac
            ? [{ role: "minimize" }, { role: "zoom" }, separator, { role: "front" }]
            : [{ role: "minimize" }, { role: "close" }],
    })
    const toItem = (link: MenuHelpLink): AppMenuItem => ({ label: link.label, click: () => openUrl(link.url) })
    const helpItems = [
        ...menu.help.map(toItem),
        ...(menu.frameworkHelp ? [...(menu.help.length > 0 ? [separator] : []), ...NEXTOP_HELP_LINKS.map(toItem)] : []),
    ]
    if (helpItems.length > 0) template.push({ role: "help", label: "Help", submenu: helpItems })
    return template
}
