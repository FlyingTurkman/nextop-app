#!/usr/bin/env node

import { spawn, execSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createRequire } from 'module'
import path from 'path'


function devEnv() {
  return { ...process.env, NEXTOP_RUNTIME: 'true', NODE_ENV: 'development' }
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


/** Compiles the Electron layer (tsc) and copies assets to dist. Shared step for dev and build. */
function compileElectron(root) {
  console.log("Compiling Electron (tsc)...")

  // Newest scaffolds ship electron/tsconfig.json — living inside electron/ lets editors
  // auto-discover it for files in that folder (a root-level tsconfig.electron.json isn't
  // picked up by editor tooling, which otherwise treats every electron/*.ts file as an
  // orphan with inferred compiler options). Older scaffolds fall back to a root-level
  // tsconfig.electron.json, and the oldest to the original combined tsconfig.json.
  const electronConfig = existsSync(path.join(root, 'electron', 'tsconfig.json'))
    ? 'electron/tsconfig.json'
    : existsSync(path.join(root, 'tsconfig.electron.json'))
      ? 'tsconfig.electron.json'
      : 'tsconfig.json'
  execSync(`npx tsc -p ${electronConfig}`, { cwd: root, stdio: 'inherit' })

  console.log("Copying assets...")
  execSync('npx cpx "electron/assets/**/*" dist/electron/assets', { cwd: root, stdio: 'inherit' })
}


async function run() {
  const command = process.argv[2]
  const root = process.cwd()

  if (command === 'dev') {
    console.log('NextOP dev starting...')

    // Stop only the Electron instance a previous `nextop dev` of THIS project left running
    // (never every electron.exe on the machine).
    stopPreviousDevInstance(root)

    try {
      compileElectron(root)
      console.log("Build completed.")
    } catch (error) {
      console.error("An error has occured while building!")
      process.exit(1)
    }

    console.log("NextOP starting...")
    const electronBinary = resolveElectronBinary(root)
    const electron = electronBinary
      ? spawn(electronBinary, ['.'], { cwd: root, stdio: 'inherit', env: devEnv() })
      : spawn('npx', ['electron', '.'], { cwd: root, stdio: 'inherit', shell: true, env: devEnv() })

    if (electronBinary && electron.pid) {
      writeDevPid(root, electron.pid)
    }

    const forward = (signal) => () => { if (!electron.killed) electron.kill(signal) }
    process.on('SIGINT', forward('SIGINT'))
    process.on('SIGTERM', forward('SIGTERM'))

    electron.on('close', (code) => {
      clearDevPid(root)
      console.log(`Electron closed by code: ${code}.`)
      process.exit(code ?? 0)
    })

    return
  }

  if (command === 'build') {
    console.log('NextOP production build starting...')

    try {
      // 1) Compile Electron main/preload + copy assets.
      compileElectron(root)

      // 2) Build Next.js for production (the packaged app runs this with dev:false).
      console.log("Building Next.js (next build)...")
      execSync('npx next build', {
        cwd: root,
        stdio: 'inherit',
        env: { ...process.env, NODE_ENV: 'production' }
      })

      // 3) Produce a distributable package with electron-builder.
      console.log("Packaging with electron-builder...")
      execSync('npx electron-builder', { cwd: root, stdio: 'inherit' })

      console.log("Build completed. Output: 'release/' directory.")
    } catch (error) {
      console.error("An error has occured during build!", error?.message ?? error)
      process.exit(1)
    }

    return
  }

  console.error(`Unknown command: ${command ?? '(none)'}. Use "nextop dev" or "nextop build".`)
  process.exit(1)
}

run()
