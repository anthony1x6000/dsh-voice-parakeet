import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export const ONNX_ASR_VERSION = '0.12.0'

const UV_HINT = 'uv is required to install the recognition engine. Install it with: curl -LsSf https://astral.sh/uv/install.sh | sh'
const WARM_TIMEOUT_MS = 30 * 60 * 1000
const installs = new Map()

export function findUv({ explicit, env = process.env, home = homedir(), exists = existsSync } = {}) {
  if (explicit) return explicit
  if (env.UV) return env.UV
  return [join(home, '.local', 'bin', 'uv'), '/usr/local/bin/uv', '/usr/bin/uv'].find(exists) ?? 'uv'
}

function exec(spawnFn, command, args, { env, log } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
    const forward = (chunk) => {
      for (const line of String(chunk).split('\n')) if (line.trim()) log?.(line.trimEnd())
    }
    child.stdout?.on('data', forward)
    child.stderr?.on('data', forward)
    child.on('error', reject)
    child.on('close', resolve)
  })
}

async function must(spawnFn, command, args, { log, hint } = {}) {
  let status
  try {
    status = await exec(spawnFn, command, args, { log })
  } catch (error) {
    if (error?.code === 'ENOENT' && hint) throw new Error(hint)
    throw new Error(`${command} could not start: ${error?.message}`)
  }
  if (status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${status}`)
}

async function importsOnnxAsr(spawnFn, python) {
  if (!existsSync(python)) return false
  try {
    return (await exec(spawnFn, python, ['-c', 'import onnx_asr'])) === 0
  } catch {
    return false
  }
}

function warmModel(spawnFn, config, log) {
  const args = [config.workerPath, '--model', config.model, '--quantization', config.quantization, '--threads', String(config.threads)]
  return new Promise((resolve, reject) => {
    const child = spawnFn(config.pythonPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, HF_HOME: config.hfHome },
    })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('model warm-up timed out'))
    }, WARM_TIMEOUT_MS)
    const lines = createInterface({ input: child.stdout })
    child.stderr?.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) if (line.trim()) log(line.trimEnd())
    })
    lines.on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (message.type === 'ready') {
        clearTimeout(timer)
        child.stdin.write('{"op":"shutdown"}\n')
        resolve()
      } else if (message.type === 'error') {
        clearTimeout(timer)
        reject(new Error(message.message || 'model warm-up failed'))
      }
    })
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`model warm-up exited with status ${code}`)) })
  })
}

/**
 * Create the managed venv, install onnx-asr and optionally warm the model.
 * Each step checks the real state first, so a rerun only does missing work.
 */
export async function installEngine({
  config,
  uv = findUv(),
  python = 'python3',
  warm = true,
  log = () => {},
  spawnFn = spawn,
}) {
  mkdirSync(config.dataRoot, { recursive: true })
  if (!existsSync(config.pythonPath)) {
    log('creating the recognition venv…')
    await must(spawnFn, uv, ['venv', join(config.dataRoot, 'venv'), '--python', python], { log, hint: UV_HINT })
  }
  if (!(await importsOnnxAsr(spawnFn, config.pythonPath))) {
    log(`installing onnx-asr ${ONNX_ASR_VERSION} (cpu + hugging face extras)…`)
    await must(spawnFn, uv, ['pip', 'install', '--python', config.pythonPath, `onnx-asr[cpu,hub]==${ONNX_ASR_VERSION}`], { log, hint: UV_HINT })
    if (!(await importsOnnxAsr(spawnFn, config.pythonPath))) throw new Error('onnx-asr installed but does not import')
  }
  if (warm) {
    log(`warming ${config.model} (${config.quantization || 'fp32'}); the first run downloads weights…`)
    await warmModel(spawnFn, config, log)
  }
}

/**
 * Install the managed engine once per interpreter. Concurrent callers share the
 * attempt, and a failed attempt is forgotten so the next take retries it.
 */
export function ensureEngine({ config, logger, uv, spawnFn = spawn }) {
  const key = config.pythonPath
  if (!installs.has(key)) {
    const attempt = (async () => {
      if (await importsOnnxAsr(spawnFn, config.pythonPath)) return
      logger?.info?.('[voice-parakeet] installing the recognition engine; the first run downloads the model')
      await installEngine({ config, uv, spawnFn, log: (line) => logger?.info?.(`[voice-parakeet] ${line}`) })
      logger?.info?.('[voice-parakeet] recognition engine installed')
    })()
    attempt.catch(() => installs.delete(key))
    installs.set(key, attempt)
  }
  return installs.get(key)
}
