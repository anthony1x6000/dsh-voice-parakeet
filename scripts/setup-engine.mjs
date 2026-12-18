#!/usr/bin/env node
/**
 * Prepare the Host-side recognition engine now, with output on the terminal.
 * The plugin performs the same steps itself on load; this is the visible run.
 */
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../lib/config.mjs'
import { findUv, installEngine } from '../lib/install.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

function flag(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const home = process.env.DSH_HOME || join(homedir(), '.dsh')
const input = {
  dataRoot: flag('data-root') || join(home, 'voice-parakeet'),
  backend: flag('backend'),
  model: flag('model'),
  quantization: flag('quantization'),
  threads: flag('threads'),
}
let config = resolveConfig(input, { home, packageRoot: ROOT })
// A custom interpreter is only meaningful for the parakeet worker; for the
// ONNX engine the managed venv is what the plugin expects.
if (config.backend === 'parakeet' && flag('python')) {
  config = resolveConfig({ ...input, pythonPath: flag('python') }, { home, packageRoot: ROOT })
}

try {
  console.log(`voice-parakeet data: ${config.dataRoot} (backend ${config.backend})`)
  await installEngine({
    config,
    uv: findUv({ explicit: flag('uv') }),
    python: flag('python') || 'python3',
    warm: flag('skip-warm') === undefined,
    log: (line) => console.log(line),
  })
  console.log('engine ready. The provider loads it lazily on the first recording and releases it when idle.')
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
