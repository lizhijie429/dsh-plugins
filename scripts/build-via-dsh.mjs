#!/usr/bin/env node
/**
 * Launch build.mjs through the DSH Electron runtime when one is available so
 * the parser inside app.asar is readable. The build itself remains fail-closed
 * when DSH_INSTALL_DIR or the parser cannot be resolved.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptsDir = dirname(fileURLToPath(import.meta.url))
const buildFile = join(dirname(scriptsDir), 'build.mjs')
const configured = process.env.DSH_NODE_EXECUTABLE
let command = process.execPath
const env = { ...process.env }

if (typeof configured === 'string' && configured.trim() !== '') {
  const candidate = resolve(configured.trim())
  if (!existsSync(candidate)) {
    console.error(`market build failed: DSH_NODE_EXECUTABLE does not exist: ${candidate}`)
    process.exit(1)
  }
  command = candidate
  env.ELECTRON_RUN_AS_NODE = '1'
}

const result = spawnSync(command, [buildFile, ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
})

if (result.error) {
  console.error(`market build failed to start: ${result.error.message}`)
  process.exit(1)
}
if (result.signal) {
  console.error(`market build terminated by signal ${result.signal}`)
  process.exit(1)
}
process.exit(result.status ?? 1)
