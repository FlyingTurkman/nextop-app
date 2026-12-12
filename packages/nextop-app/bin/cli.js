#!/usr/bin/env node

import { spawn, execSync } from 'child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, watch as watch_, writeFileSync } from 'fs'
import { createRequire } from 'module'
import path from 'path'


function devEnv() {
  // NEXTOP_NODE: on Windows the dev Next server runs under this Node (hidden console, see createApp).
  return { ...process.env, NEXTOP_RUNTIME: 'true', NODE_ENV: 'development', NEXTOP_NODE: process.execPath }
}

/** The project's own Electron binary (the `electron` package exports its path), or null. */
function resolveElectronBinary(root) {
  try {
    const binary = createRequire(path.join(root, 'package.json'))('electron')
    return typeof binary === 'string' && existsSync(binary) ? binary : null
  } catch {
    return null
  }
}

const pidFile = (root) => path.join(root, 'node_modules', '.cache', 'nextop', 'dev.pid')

function writeDevPid(root, pid) {
  try {
    mkdirSync(path.dirname(pidFile(root)), { recursive: true })
    writeFileSync(pidFile(root), String(pid))
  } catch {
    // best-effort
  }
}

function clearDevPid(root) {
  rmSync(pidFile(root), { force: true })
}

/** Is `pid` still an Electron process? (Guards against killing an unrelated process that reused the PID.) */
function isElectronProcess(pid) {
  try {
    const output = process.platform === 'win32'
      ? execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      : execSync(`ps -p ${pid} -o comm=`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return /electron/i.test(output)
  } catch {
    return false
  }
}

function stopPreviousDevInstance(root) {
  let pid
  try {
    pid = Number.parseInt(readFileSync(pidFile(root), 'utf8'), 10)
  } catch {
    return
  }
  if (Number.isInteger(pid) && pid > 0 && isElectronProcess(pid)) {
    console.log(`Stopping the previous dev instance of this project (PID ${pid})...`)
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' })
      } else {
        process.kill(pid, 'SIGTERM')
      }
    } catch {
      // already gone
    }
  }
  clearDevPid(root)
}


/** Compiles the Electron layer (tsc) and copies assets to dist. Shared by dev, start and build. */
function compileElectron(root) {
  // Newest scaffolds ship electron/tsconfig.json (editors discover it for files in electron/).
  // Older scaffolds fall back to a root-level tsconfig.electron.json, the oldest to tsconfig.json.
  const electronConfig = existsSync(path.join(root, 'electron', 'tsconfig.json'))
    ? 'electron/tsconfig.json'
    : existsSync(path.join(root, 'tsconfig.electron.json'))
      ? 'tsconfig.electron.json'
      : 'tsconfig.json'
  execSync(`npx tsc -p ${electronConfig}`, { cwd: root, stdio: 'inherit' })

  // 1.x scaffolds load icons from dist/electron/assets; 2.x reads them from electron/assets directly.
  const assets = path.join(root, 'electron', 'assets')
  if (existsSync(assets)) {
    cpSync(assets, path.join(root, 'dist', 'electron', 'assets'), { recursive: true })
  }
}

const log = (message) => console.log(`\x1b[36m[nextop]\x1b[0m ${message}`)

function spawnElectron(root, env) {
  const electronBinary = resolveElectronBinary(root)
  // On Windows Electron writes UTF-8 bytes straight to the console, which shows them in the OEM
  // code page (✓ → "Ô£ô"). Piping through this Node process lets libuv write proper Unicode.
  const stdio = process.platform === 'win32' ? ['inherit', 'pipe', 'pipe'] : 'inherit'
  const child = electronBinary
    ? spawn(electronBinary, ['.'], { cwd: root, stdio, env })
    : spawn('npx', ['electron', '.'], { cwd: root, stdio, shell: true, env })
  child.stdout?.pipe(process.stdout)
  child.stderr?.pipe(process.stderr)
  if (electronBinary && child.pid) writeDevPid(root, child.pid)
  return child
}

function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (process.platform === 'win32' && child.pid) {
      execSync(`taskkill /F /T /PID ${child.pid}`, { stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    // already gone
  }
}

/**
 * Runs Electron; with `watch`, recompiles and restarts it when electron/ or nextop.config.ts change
 * (the Next side already has HMR). Exits when the user closes the app.
 */
function runElectron(root, env, { watch }) {
  let current = null
  let restarting = false

  const launch = () => {
    current = spawnElectron(root, env)
    current.on('close', (code) => {
      clearDevPid(root)
      if (restarting) {
        restarting = false
        launch()
        return
      }
      log(`Electron closed (code ${code}).`)
      process.exit(code ?? 0)
    })
  }
  launch()

  const stop = () => { restarting = false; killTree(current) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)

  if (!watch) return

  let timer = null
  const onChange = (file) => {
    if (file && /(^|[\\/])(node_modules|dist)([\\/]|$)/.test(String(file))) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      log('Electron layer changed — recompiling…')
      try {
        compileElectron(root)
      } catch {
        log('Compile failed; keeping the running app. Fix the error and save again.')
        return
      }
      log('Restarting Electron…')
      restarting = true
      killTree(current)
    }, 300)
  }

  const electronDir = path.join(root, 'electron')
  if (existsSync(electronDir)) {
    try {
      watch_(electronDir, { recursive: true }, (_event, file) => onChange(file))
    } catch {
      watch_(electronDir, (_event, file) => onChange(file))
    }
  }
  for (const name of ['nextop.config.ts', 'nextop.config.mjs', 'nextop.config.js']) {
    const file = path.join(root, name)
    if (existsSync(file)) watch_(file, () => onChange(name))
  }

  watchLinkedNextOP(root, () => {
    log('nextop-app (linked) rebuilt — restarting Electron…')
    restarting = true
    killTree(current)
  })
}

/**
 * When nextop-app is linked into the app (npm link / file:, i.e. working on the framework), a
 * rebuild of its dist/ must restart Electron: the main process loads the runtime once at startup,
 * while pages already pick up the new preload on reload, so the two would otherwise mismatch.
 */
function watchLinkedNextOP(root, restart) {
  let packageDir
  try {
    packageDir = realpathSync(path.join(root, 'node_modules', 'nextop-app'))
  } catch {
    return
  }
  if (packageDir.startsWith(realpathSync(path.join(root, 'node_modules')) + path.sep)) return // a normal install

  const distDir = path.join(packageDir, 'dist')
  // `npm run build` wipes dist and compiles the lib, then the preload: wait until both are back.
  const ready = () => existsSync(path.join(distDir, 'runtime', 'index.js')) && existsSync(path.join(distDir, 'preload', 'index.js'))
  let timer = null
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => (ready() ? restart() : schedule()), 1500)
  }
  try {
    // Watch the package folder (dist itself is deleted and recreated by the build).
    watch_(packageDir, { recursive: true }, (_event, file) => {
      if (file && /^dist([\\/]|$)/.test(String(file))) schedule()
    })
    log(`Watching linked nextop-app (${packageDir}) — Electron restarts when it is rebuilt.`)
  } catch {
    // Recursive watching unsupported (older Linux Node): skip, restart by hand.
  }
}

function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++ }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`
}

function dirSize(dir) {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) total += dirSize(full)
    else if (entry.isFile()) total += statSync(full).size
  }
  return total
}

/** Packages a 2.0 (non-standalone) build shipped as node_modules for the Next server. */
const NEXT_RUNTIME_PACKAGES = ['next', '@next', 'react', 'react-dom', 'scheduler', 'sharp', '@img', '@swc', 'styled-jsx', 'caniuse-lite', '@emnapi', 'client-only']

/**
 * `output: 'standalone'` builds: puts `.next/static` and `public` next to the traced server in
 * `.next/standalone`, which is what the packaged app serves (see runtime/serverProcess).
 * Returns false when the app doesn't use standalone output.
 */
function prepareStandalone(root) {
  const standalone = path.join(root, '.next', 'standalone')
  const info = readJson(path.join(root, '.next', 'required-server-files.json'))
  if (!info || !existsSync(standalone)) return false
  // In a monorepo (or with a linked package outside the app) Next traces from the workspace root
  // and nests the app: .next/standalone/<relativeAppDir>/server.js.
  const relativeAppDir = (info.relativeAppDir ?? '').split(path.sep).join('/')
  const appDir = path.join(standalone, relativeAppDir)
  if (!existsSync(path.join(appDir, '.next', 'required-server-files.json'))) return false
  cpSync(path.join(root, '.next', 'static'), path.join(appDir, '.next', 'static'), { recursive: true })
  if (existsSync(path.join(root, 'public'))) cpSync(path.join(root, 'public'), path.join(appDir, 'public'), { recursive: true })
  // Read by the server process (runtime/serverProcess) to find the app inside the standalone folder.
  writeFileSync(path.join(standalone, 'nextop-server.json'), JSON.stringify({ appDir: relativeAppDir }, null, 2))
  return true
}

/** Prints the size of every artifact electron-builder produced, and the change since the last build. */
function printSizeReport(root, standalone) {
  const release = path.join(root, 'release')
  if (!existsSync(release)) return
  const historyFile = path.join(release, 'nextop-size.json')
  const previous = readJson(historyFile) ?? {}
  const current = {}

  console.log('\nBuild output size:')
  for (const entry of readdirSync(release, { withFileTypes: true })) {
    const full = path.join(release, entry.name)
    if (!entry.isDirectory() && !/\.(exe|dmg|zip|AppImage|deb|rpm|msi|snap|pkg|7z)$/i.test(entry.name)) continue
    const size = entry.isDirectory() ? dirSize(full) : statSync(full).size
    current[entry.name] = size
    const before = previous[entry.name]
    const delta = before ? ` (${size <= before ? '-' : '+'}${formatBytes(Math.abs(size - before))} vs last build)` : ''
    console.log(`  ${entry.name.padEnd(48)} ${formatBytes(size).padStart(10)}${delta}`)
  }
  try { writeFileSync(historyFile, JSON.stringify(current, null, 2)) } catch { /* best effort */ }

  if (standalone) {
    const server = dirSize(path.join(root, '.next', 'standalone'))
    const modules = NEXT_RUNTIME_PACKAGES
      .map((name) => path.join(root, 'node_modules', name))
      .filter((dir) => existsSync(dir))
      .reduce((sum, dir) => sum + dirSize(dir), 0)
    console.log(`\n  Next server (standalone): ${formatBytes(server)} instead of ${formatBytes(modules)} of node_modules (2.0 / asar: false)`)
  }
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

function installedVersion(root, name) {
  try {
    const pkgPath = createRequire(path.join(root, 'package.json')).resolve(`${name}/package.json`)
    return readJson(pkgPath)?.version ?? null
  } catch {
    return null
  }
}

/** `nextop doctor`: environment and project checks. Returns the number of failures. */
function doctor(root) {
  let failures = 0
  const ok = (msg) => console.log(`  \x1b[32m✔\x1b[0m ${msg}`)
  const warn = (msg) => console.log(`  \x1b[33m!\x1b[0m ${msg}`)
  const fail = (msg) => { failures++; console.log(`  \x1b[31m✖\x1b[0m ${msg}`) }

  console.log('NextOP doctor\n')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major > 18 || (major === 18 && minor >= 17)) ok(`Node.js ${process.versions.node}`)
  else fail(`Node.js ${process.versions.node} — 18.17 or newer is required`)

  const pkg = readJson(path.join(root, 'package.json'))
  if (!pkg) { fail('No package.json in this directory — run inside a NextOP project'); return failures }
  ok(`Project: ${pkg.name ?? '(unnamed)'}`)

  for (const [name, required] of [['nextop-app', true], ['next', true], ['electron', true], ['react', true], ['electron-builder', false], ['electron-updater', false]]) {
    const version = installedVersion(root, name)
    if (version) ok(`${name} ${version}`)
    else if (required) fail(`${name} is not installed (npm install)`)
    else warn(`${name} not installed${name === 'electron-updater' ? ' (only needed for autoUpdate)' : ' (needed for nextop build)'}`)
  }
  if (resolveElectronBinary(root)) ok('Electron binary downloaded')
  else fail('Electron binary missing — reinstall electron (npm i -D electron)')

  if (existsSync(path.join(root, 'nextop.config.ts')) || existsSync(path.join(root, 'nextop.config.mjs'))) ok('nextop.config found')
  else warn('No nextop.config.ts — 1.x layout (electron/main.ts + registerNextOP). See MIGRATION.md for 2.0')

  if (existsSync(path.join(root, 'electron', 'tsconfig.json'))) ok('electron/tsconfig.json')
  else warn('electron/tsconfig.json missing — falling back to tsconfig.electron.json / tsconfig.json')

  if (pkg.main && /dist[\\/]electron[\\/]main\.js$/.test(pkg.main)) ok(`main: ${pkg.main}`)
  else warn(`package.json "main" is "${pkg.main ?? ''}" — expected "dist/electron/main.js"`)

  if (pkg.dependencies?.electron) fail('electron is in dependencies — electron-builder requires it in devDependencies')

  const nextConfigFile = ['next.config.mjs', 'next.config.ts', 'next.config.js'].map((f) => path.join(root, f)).find((f) => existsSync(f))
  const nextConfigText = nextConfigFile ? readFileSync(nextConfigFile, 'utf8') : ''
  if (/output\s*:\s*['"]standalone['"]/.test(nextConfigText)) ok("next.config: output 'standalone'")
  else warn("next.config has no output: 'standalone' — packaged apps ship the full node_modules (see MIGRATION.md)")
  if (pkg.build?.asar === false) warn('build.asar is false — app files are shipped unpacked and the asar integrity fuses can\'t be used')
  else if (pkg.build) ok('build.asar enabled')
  if (!existsSync(path.join(root, 'proxy.ts')) && !existsSync(path.join(root, 'middleware.ts'))) {
    warn('No proxy.ts — the app runs without a Content Security Policy (see nextop-app/proxy)')
  }

  if (process.platform === 'win32') {
    try {
      const out = execSync('reg query "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock" /v AllowDevelopmentWithoutDevLicense',
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      if (/0x1/.test(out)) ok('Windows Developer Mode is on (needed by electron-builder code-sign tooling)')
      else warn('Windows Developer Mode is off — `nextop build` may fail extracting winCodeSign (enable it or run as Administrator)')
    } catch {
      warn('Windows Developer Mode is off — `nextop build` may fail extracting winCodeSign (enable it or run as Administrator)')
    }
  }

  console.log(failures ? `\n${failures} problem(s) found.` : '\nAll good.')
  return failures
}


async function run() {
  const command = process.argv[2]
  const args = process.argv.slice(3)
  const root = process.cwd()

  if (command === 'dev') {
    log('Starting dev…')
    // Stop only the Electron instance a previous `nextop dev` of THIS project left running.
    stopPreviousDevInstance(root)
    try {
      compileElectron(root)
    } catch {
      console.error('Compiling the Electron layer failed.')
      process.exit(1)
    }
    runElectron(root, devEnv(), { watch: !args.includes('--no-watch') })
    return
  }

  if (command === 'start') {
    // Production mode without packaging: next build + run the app like the packaged one would.
    log('Building for a local production run…')
    try {
      compileElectron(root)
      execSync('npx next build', { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } })
      prepareStandalone(root)
    } catch (error) {
      console.error('Build failed.', error?.message ?? '')
      process.exit(1)
    }
    runElectron(root, { ...process.env, NODE_ENV: 'production', NEXTOP_ENV: 'production', NEXTOP_RUNTIME: 'true' }, { watch: false })
    return
  }

  if (command === 'build') {
    log('Production build starting…')
    try {
      compileElectron(root)
      log('Building Next.js (next build)…')
      execSync('npx next build', { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } })
      const standalone = prepareStandalone(root)
      if (!standalone) log("next.config has no output: 'standalone' — packaging the full node_modules (larger, no asar). See MIGRATION.md.")
      // Extra args go to electron-builder, e.g. `nextop build --win --mac --linux` or `--publish always`.
      log(`Packaging with electron-builder${args.length ? ` (${args.join(' ')})` : ''}…`)
      execSync(['npx', 'electron-builder', ...args].join(' '), { cwd: root, stdio: 'inherit' })
      printSizeReport(root, standalone)
      log("Build completed. Output: 'release/'.")
    } catch (error) {
      console.error('Build failed.', error?.message ?? error)
      process.exit(1)
    }
    return
  }

  if (command === 'doctor') {
    process.exit(doctor(root) ? 1 : 0)
  }

  if (command === 'add') {
    const name = args[0]
    if (!name || !/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) {
      console.error('Usage: nextop add <plugin-package>   (e.g. nextop add nextop-plugin-sqlite)')
      process.exit(1)
    }
    execSync(`npm install ${name}`, { cwd: root, stdio: 'inherit' })
    console.log(`\nInstalled ${name}. Register it in nextop.config.ts:\n
  import plugin from '${name}'
  export default defineConfig({
    plugins: [plugin()],
    // grant what it needs (see its README), e.g.
    // security: { capabilities: { main: '*' } },
  })\n`)
    return
  }

  console.error(`Unknown command: ${command ?? '(none)'}.

Usage:
  nextop dev [--no-watch]   Run in development (Next HMR + Electron restart on change)
  nextop start              next build + run the app in production mode, without packaging
  nextop build [args]       Package with electron-builder (args passed through, e.g. --win --mac)
  nextop doctor             Check the environment and project
  nextop add <package>      Install a NextOP plugin`)
  process.exit(1)
}

run()
