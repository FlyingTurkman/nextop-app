// End-to-end test: packs nextop-app, scaffolds the default template into a temp folder, installs
// it, starts the app (dev mode) with a DevTools port, runs e2e/checks.mjs, then stops everything.
//
//   node e2e/run.mjs              dev mode (Linux needs a display: xvfb-run node e2e/run.mjs)
//   node e2e/run.mjs --packaged   nextop build --dir, then the checks against the packaged app
//                                 (standalone server inside app.asar, asar integrity fuses on)
//
// Set NEXTOP_E2E_KEEP=1 to keep the scaffolded app for inspection.
import { execSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const lib = path.join(repo, 'packages', 'nextop-app')
const template = path.join(repo, 'packages', 'create-nextop-app', 'templates', 'default')
const port = 9300 + Math.floor(Math.random() * 500)
const packaged = process.argv.includes('--packaged')
const run = (cmd, cwd, env) => execSync(cmd, { cwd, stdio: 'inherit', ...(env ? { env } : {}) })

/** The executable electron-builder --dir produced for this platform. */
function packagedBinary(app) {
    const release = path.join(app, 'release')
    if (process.platform === 'darwin') {
        const dir = readdirSync(release).find((d) => d.startsWith('mac'))
        const bundle = dir && readdirSync(path.join(release, dir)).find((d) => d.endsWith('.app'))
        if (!bundle) throw new Error('No .app bundle in release/')
        return path.join(release, dir, bundle, 'Contents', 'MacOS', bundle.replace(/\.app$/, ''))
    }
    const dir = readdirSync(release).find((d) => d.endsWith('-unpacked'))
    if (!dir) throw new Error('No *-unpacked folder in release/')
    const exe = readdirSync(path.join(release, dir)).find((f) =>
        process.platform === 'win32' ? f.endsWith('.exe') && !/^(elevate|Uninstall)/i.test(f) : f === 'nextop-e2e-app')
    if (!exe) throw new Error('No app executable in ' + dir)
    if (!existsSync(path.join(release, dir, 'resources', 'app.asar'))) throw new Error('Packaged app has no app.asar')
    return path.join(release, dir, exe)
}

const work = mkdtempSync(path.join(os.tmpdir(), 'nextop-e2e-'))
const app = path.join(work, 'app')
let electron = null

function cleanup() {
    if (electron && electron.exitCode === null) {
        try {
            if (process.platform === 'win32') execSync(`taskkill /F /T /PID ${electron.pid}`, { stdio: 'ignore' })
            else process.kill(-electron.pid, 'SIGTERM')
        } catch { /* already gone */ }
    }
    if (!process.env.NEXTOP_E2E_KEEP) {
        try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }) } catch { /* locked on Windows; temp dir */ }
    } else {
        console.log(`Kept: ${app}`)
    }
}

try {
    console.log('▶ build + pack nextop-app')
    run('npm run build', lib)
    const tgz = execSync(`npm pack --pack-destination "${work}"`, { cwd: lib, encoding: 'utf8' }).trim().split(/\r?\n/).pop()

    console.log('▶ scaffold template')
    cpSync(template, app, { recursive: true })
    if (existsSync(path.join(app, '_gitignore'))) renameSync(path.join(app, '_gitignore'), path.join(app, '.gitignore'))
    const pkg = JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8'))
    pkg.name = 'nextop-e2e-app'
    pkg.dependencies['nextop-app'] = `file:../${tgz}`
    writeFileSync(path.join(app, 'package.json'), JSON.stringify(pkg, null, 2))

    console.log('▶ npm install')
    run('npm install --no-audit --no-fund', app)
    run('npx tsc -p electron/tsconfig.json', app)

    let binary = createRequire(path.join(app, 'package.json'))('electron')
    let args = ['.', `--remote-debugging-port=${port}`]
    if (packaged) {
        console.log('▶ nextop build --dir')
        // No signing in CI; macOS would otherwise look for an identity.
        run('npx nextop build --dir', app, { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
        binary = packagedBinary(app)
        args = [`--remote-debugging-port=${port}`]
    }

    console.log(`▶ start app (${packaged ? 'packaged' : 'dev'})`)
    if (process.platform === 'linux') args.push('--no-sandbox')
    electron = spawn(binary, args, {
        cwd: app,
        // NEXTOP_NODE as `nextop dev` sets it (Windows runs the dev server under Node).
        env: packaged ? { ...process.env } : { ...process.env, NODE_ENV: 'development', NEXTOP_NODE: process.execPath },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
    })
    let output = ''
    electron.stdout.on('data', (d) => { output += d; process.stdout.write(d) })
    electron.stderr.on('data', (d) => { output += d })

    const deadline = Date.now() + 180_000
    while (!output.includes('Next server ready')) {
        if (electron.exitCode !== null) throw new Error(`Electron exited early:\n${output}`)
        if (Date.now() > deadline) throw new Error(`Timed out waiting for the Next server:\n${output}`)
        await new Promise((r) => setTimeout(r, 500))
    }
    await new Promise((r) => setTimeout(r, 4000))

    console.log('▶ checks')
    execSync(`node "${path.join(repo, 'e2e', 'checks.mjs')}"`, {
        cwd: repo,
        stdio: 'inherit',
        env: { ...process.env, NEXTOP_CDP: `http://127.0.0.1:${port}`, ...(packaged ? { NEXTOP_E2E_PACKAGED: "1" } : {}) },
    })
} catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
} finally {
    cleanup()
}
