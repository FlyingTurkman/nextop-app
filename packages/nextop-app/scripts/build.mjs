// Clean build: ESM library (tsconfig.build.json) + CommonJS preload (tsconfig.preload.json).
import { execSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' })

rmSync(path.join(root, 'dist'), { recursive: true, force: true })
run('npx tsc -p tsconfig.build.json')
run('npx tsc -p tsconfig.preload.json')
// The package is "type": "module"; mark the preload folder as CommonJS.
writeFileSync(path.join(root, 'dist', 'preload', 'package.json'), JSON.stringify({ type: 'commonjs' }) + '\n')
