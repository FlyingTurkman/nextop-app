import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAppMenuTemplate, resolveMenuConfig } from "../dist/runtime/appMenu.js"

const allowHttps = (url) => url.startsWith("https:")
const roles = (items) => items.flatMap((item) => [item.role, ...(item.submenu ? roles(item.submenu) : [])]).filter(Boolean)
const labels = (template) => template.map((item) => item.label)

test("resolveMenuConfig: defaults, false, devTools and help filtering", () => {
    assert.deepEqual(resolveMenuConfig(undefined, true, allowHttps), { help: [], devTools: true, frameworkHelp: true })
    assert.deepEqual(resolveMenuConfig(true, false, allowHttps), { help: [], devTools: false, frameworkHelp: false })
    assert.equal(resolveMenuConfig(false, true, allowHttps), null)
    assert.equal(resolveMenuConfig({ devTools: true }, false, allowHttps).devTools, true)
    const { help } = resolveMenuConfig({
        help: [
            { label: "Docs", url: "https://example.com/docs" },
            { label: "Bad scheme", url: "file:///etc/passwd" },
            { label: "", url: "https://example.com" },
            null,
        ],
    }, false, allowHttps)
    assert.deepEqual(help, [{ label: "Docs", url: "https://example.com/docs" }])
})

test("buildAppMenuTemplate: no Electron links, DevTools only when enabled", () => {
    const build = (menu, platform = "win32") => buildAppMenuTemplate({ appName: "Notes", platform, menu, openUrl: () => {} })

    const prod = build({ help: [], devTools: false, frameworkHelp: false })
    assert.deepEqual(labels(prod), ["File", "Edit", "View", "Window"])
    assert.ok(!roles(prod).includes("toggleDevTools"))
    assert.ok(!roles(prod).includes("reload"))
    assert.ok(!JSON.stringify(prod).includes("electron"))

    const dev = build({ help: [], devTools: true, frameworkHelp: true })
    assert.ok(roles(dev).includes("toggleDevTools"))
    assert.equal(dev.at(-1).label, "Help")
    assert.ok(dev.at(-1).submenu[0].label.startsWith("NextOP"))
})

test("buildAppMenuTemplate: Help menu opens the configured links", () => {
    const opened = []
    const template = buildAppMenuTemplate({
        appName: "Notes", platform: "win32",
        menu: { help: [{ label: "Docs", url: "https://example.com/docs" }], devTools: false, frameworkHelp: false },
        openUrl: (url) => opened.push(url),
    })
    const help = template.at(-1)
    assert.equal(help.label, "Help")
    assert.equal(help.submenu.length, 1) // no NextOP links outside dev
    help.submenu[0].click()
    assert.deepEqual(opened, ["https://example.com/docs"])
})

test("buildAppMenuTemplate: menu false keeps the app and Edit menus on macOS only", () => {
    assert.equal(buildAppMenuTemplate({ appName: "Notes", platform: "win32", menu: null, openUrl: () => {} }), null)
    const mac = buildAppMenuTemplate({ appName: "Notes", platform: "darwin", menu: null, openUrl: () => {} })
    assert.deepEqual(labels(mac), ["Notes", "Edit"])
    const macFull = buildAppMenuTemplate({ appName: "Notes", platform: "darwin", menu: { help: [], devTools: false, frameworkHelp: false }, openUrl: () => {} })
    assert.equal(macFull[0].label, "Notes")
    assert.ok(roles(macFull).includes("pasteAndMatchStyle"))
})
