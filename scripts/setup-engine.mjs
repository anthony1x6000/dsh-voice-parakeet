#!/usr/bin/env node
/**
 * Prepare the Host-side recognition engine: a uv-managed venv with onnx-asr,
 * then a warm model load so Hugging Face weights are cached before first use.
 * Idempotent: verified files are reused on later runs.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../lib/config.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const ONNX_ASR_VERSION = '0.12.0'

function flag(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function has(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

function findUv() {
  const explicit = flag('uv') || process.env.UV
  if (explicit) return explicit
  for (const candidate of [join(homedir(), '.local', 'bin', 'uv'), '/usr/local/bin/uv', '/usr/bin/uv']) {
    if (existsSync(candidate)) return candidate
  }
  return has('uv', ['--version']) ? 'uv' : undefined
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}`)
}

const home = process.env.DSH_HOME || join(homedir(), '.dsh')
const config = resolveConfig({
  dataRoot: flag('data-root') || join(home, 'voice-parakeet'),
  model: flag('model'),
  quantization: flag('quantization'),
  threads: flag('threads'),
}, { home, packageRoot: ROOT })

const uv = findUv()
if (!uv) {
  console.error('uv is required. Install it with: curl -LsSf https://astral.sh/uv/install.sh | sh')
  process.exit(1)
}

mkdirSync(config.dataRoot, { recursive: true })
console.log(`voice-parakeet data: ${config.dataRoot}`)

const python = join(config.dataRoot, 'venv', 'bin', 'python')
if (!existsSync(python)) {
  console.log('creating the recognition venv…')
  run(uv, ['venv', join(config.dataRoot, 'venv'), '--python', flag('python') || 'python3'])
}

const probe = spawnSync(python, ['-c', 'import onnx_asr'], { encoding: 'utf8' })
if (probe.status !== 0) {
  console.log(`installing onnx-asr ${ONNX_ASR_VERSION} (cpu + hugging face extras)…`)
  run(uv, ['pip', 'install', '--python', python, `onnx-asr[cpu,hub]==${ONNX_ASR_VERSION}`])
}

const version = spawnSync(python, ['-c', 'import onnx_asr, onnxruntime; print(onnxruntime.__version__)'], { encoding: 'utf8' })
console.log(`onnx-asr ready (onnxruntime ${version.stdout.trim()})`)

if (flag('skip-warm') === undefined) {
  console.log(`warming ${config.model} (${config.quantization || 'fp32'}); the first run downloads weights…`)
  const args = ['--model', config.model, '--quantization', config.quantization, '--threads', String(config.threads)]
  const child = spawn(python, [config.workerPath, ...args], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, HF_HOME: config.hfHome },
  })
  const lines = createInterface({ input: child.stdout })
  const done = await new Promise((resolvePromise) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolvePromise(false) }, 30 * 60 * 1000)
    lines.on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (message.type === 'ready') { clearTimeout(timer); child.stdin.write('{"op":"shutdown"}\n'); resolvePromise(true) }
      if (message.type === 'error') { clearTimeout(timer); console.error(message.message); resolvePromise(false) }
    })
    child.on('exit', () => { clearTimeout(timer); resolvePromise(false) })
  })
  if (!done) { console.error('model warm-up failed'); process.exit(1) }
}

console.log('engine ready. The provider loads it lazily on the first recording and releases it when idle.')
