import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const ONNX_ASR_VERSION = '0.12.0'

const PARAKEET_RELEASE = 'https://github.com/mudler/parakeet.cpp/releases/download/v0.6.1'
const PARAKEET_GGUF_REVISION = '07a08a3a405d20c5434b9a1442f6e6cf571f57ad'
const PARAKEET_GGUF = `https://huggingface.co/mudler/parakeet-cpp-gguf/resolve/${PARAKEET_GGUF_REVISION}`

/**
 * Pinned, checksum-verified downloads for the default Linux x64 engine. The
 * release archives carry the parakeet.cpp runtime; the GGUF files carry the
 * model and Silero VAD. `cuda` is used on a host with an NVIDIA device, `cpu`
 * otherwise.
 */
export const PARAKEET_ASSETS = {
  cuda: {
    url: `${PARAKEET_RELEASE}/parakeet-v0.6.1-lib-linux-cuda12-x64.tar.gz`,
    size: 758333522,
    sha256: '313fbaa2ed9259c4339bfdb8de67a472aba8b53c31350315efaac46c4d3bf2a5',
  },
  cpu: {
    url: `${PARAKEET_RELEASE}/parakeet-v0.6.1-lib-linux-cpu-x64.tar.gz`,
    size: 1490872,
    sha256: '5a2b439e83d1b6ab66c55bcfc48751ee48e53727d5b3ea33a6bc0e8626f1397c',
  },
  model: {
    url: `${PARAKEET_GGUF}/tdt-0.6b-v3-q8_0.gguf`,
    size: 940663680,
    sha256: '4d69a4a6683f4f2d952bad794c1357ca6eb628027695b4699c5a9ad4cd07d757',
  },
  vad: {
    url: `${PARAKEET_GGUF}/silero-vad-f16.gguf`,
    size: 1264928,
    sha256: '8160489282352accc0e95925c2f6bf3d76fb8f7bccdce5c7e46808cb15e8443c',
  },
}

const UV_HINT = 'uv is required to install the recognition engine. Install it with: curl -LsSf https://astral.sh/uv/install.sh | sh'
const TAR_HINT = 'tar is required to unpack the recognition runtime'
const WARM_TIMEOUT_MS = 30 * 60 * 1000
const WARM_EXIT_GRACE_MS = 5000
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

export function parakeetInstalled(config) {
  return existsSync(join(config.parakeetLibDir, 'libparakeet.so'))
    && existsSync(config.parakeetModel)
    && existsSync(config.parakeetVadModel)
}

/**
 * Download one pinned asset, streaming into a `.part` file while it is hashed.
 * The destination appears only after both the byte count and SHA-256 match.
 */
export async function downloadVerified({ url, dest, size, sha256, fetchFn = fetch, log = () => {} } = {}) {
  const response = await fetchFn(url)
  if (!response?.ok) throw new Error(`download ${url} failed with status ${response?.status ?? 'unknown'}`)
  if (!response.body) throw new Error(`download ${url} returned no body`)
  mkdirSync(dirname(dest), { recursive: true })
  const part = `${dest}.part`
  const digest = createHash('sha256')
  let received = 0
  const hasher = new Transform({
    transform(chunk, _encoding, callback) {
      const bytes = Buffer.from(chunk)
      received += bytes.length
      if (received > size) {
        callback(new Error(`download ${url} is larger than the expected ${size} bytes`))
        return
      }
      digest.update(bytes)
      callback(null, bytes)
    },
  })
  log(`downloading ${url} (${Math.round(size / 1024 / 1024)} MB)…`)
  const body = typeof response.body.getReader === 'function' ? Readable.fromWeb(response.body) : response.body
  try {
    await pipeline(body, hasher, createWriteStream(part))
    if (received !== size) throw new Error(`download ${url} size mismatch: expected ${size} bytes, got ${received}`)
    const actual = digest.digest('hex')
    if (actual !== sha256.toLowerCase()) throw new Error(`download ${url} checksum mismatch: expected ${sha256}, got ${actual}`)
    renameSync(part, dest)
  } catch (error) {
    rmSync(part, { force: true })
    throw error
  }
  return dest
}

function warmArgs(config) {
  if (config.backend === 'parakeet') {
    return [
      config.workerPath,
      '--lib', config.parakeetLibDir,
      '--model', config.parakeetModel,
      '--threads', String(config.threads),
      '--vad-model', config.parakeetVadModel,
    ]
  }
  return [config.workerPath, '--model', config.model, '--quantization', config.quantization, '--threads', String(config.threads)]
}

function warmEnv(config) {
  const env = { ...process.env }
  if (config.backend === 'parakeet') delete env.HF_HOME
  else env.HF_HOME = config.hfHome
  return env
}

/**
 * Start the worker once so weights and CUDA modules are prepared, then ask it
 * to shut down and wait for the process to be gone before resolving.
 */
function warmModel(spawnFn, config, log, { timeoutMs = WARM_TIMEOUT_MS } = {}) {
  const args = warmArgs(config)
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnFn(config.pythonPath, args, { stdio: ['pipe', 'pipe', 'pipe'], env: warmEnv(config) })
    } catch (error) {
      reject(error)
      return
    }
    let settled = false
    let ready = false
    let graceTimer
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(graceTimer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish(new Error('model warm-up timed out'))
    }, timeoutMs)
    const lines = createInterface({ input: child.stdout })
    child.stderr?.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) if (line.trim()) log(line.trimEnd())
    })
    lines.on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (message.type === 'ready') {
        ready = true
        clearTimeout(timer)
        try {
          child.stdin.write('{"op":"shutdown"}\n')
        } catch (error) {
          try { child.kill('SIGKILL') } catch {}
          finish(error)
          return
        }
        graceTimer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch {}
          finish()
        }, WARM_EXIT_GRACE_MS)
        // Do not let a worker that lingers after warm-up block the install.
        graceTimer.unref?.()
      } else if (message.type === 'error') {
        finish(new Error(message.message || 'model warm-up failed'))
      }
    })
    child.on('error', (error) => { finish(error) })
    child.on('close', (code) => {
      if (ready) finish()
      else finish(new Error(`model warm-up exited with status ${code}`))
    })
  })
}

async function installParakeet({
  config,
  warm,
  log,
  spawnFn,
  fetchFn,
  hasGpu,
  assets,
  warmTimeoutMs,
  parakeetDir,
}) {
  mkdirSync(parakeetDir, { recursive: true })
  mkdirSync(config.parakeetLibDir, { recursive: true })
  if (!existsSync(join(config.parakeetLibDir, 'libparakeet.so'))) {
    const gpu = hasGpu()
    const runtime = gpu ? assets.cuda : assets.cpu
    const archive = join(parakeetDir, 'runtime.tar.gz')
    try {
      await downloadVerified({ ...runtime, dest: archive, fetchFn, log })
      log(`unpacking the ${gpu ? 'CUDA' : 'CPU'} runtime…`)
      await must(spawnFn, 'tar', ['-xzf', archive, '--strip-components=1', '-C', config.parakeetLibDir], { log, hint: TAR_HINT })
      if (!existsSync(join(config.parakeetLibDir, 'libparakeet.so'))) {
        throw new Error(`the runtime archive did not contain libparakeet.so`)
      }
    } finally {
      rmSync(archive, { force: true })
    }
  }
  if (!existsSync(config.parakeetModel)) {
    await downloadVerified({ ...assets.model, dest: config.parakeetModel, fetchFn, log })
  }
  if (!existsSync(config.parakeetVadModel)) {
    await downloadVerified({ ...assets.vad, dest: config.parakeetVadModel, fetchFn, log })
  }
  if (warm) {
    log(`warming ${config.parakeetModel} (CUDA when available, CPU fallback)…`)
    await warmModel(spawnFn, config, log, { timeoutMs: warmTimeoutMs })
  }
}

/**
 * Prepare the selected engine. Each step checks the real state first, so a
 * rerun only does missing work.
 */
export async function installEngine({
  config,
  uv = findUv(),
  python = 'python3',
  warm = true,
  log = () => {},
  spawnFn = spawn,
  fetchFn = fetch,
  hasGpu = () => existsSync('/dev/nvidia0'),
  assets = PARAKEET_ASSETS,
  warmTimeoutMs = WARM_TIMEOUT_MS,
}) {
  mkdirSync(config.dataRoot, { recursive: true })
  if (config.backend === 'parakeet') {
    await installParakeet({
      config, warm, log, spawnFn, fetchFn, hasGpu, assets, warmTimeoutMs,
      parakeetDir: join(config.dataRoot, 'parakeet'),
    })
    return
  }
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
    await warmModel(spawnFn, config, log, { timeoutMs: warmTimeoutMs })
  }
}

/**
 * Install the configured engine once per location. Concurrent callers share
 * one attempt, and a failed attempt is forgotten so the next take retries it.
 */
export function ensureEngine({
  config,
  logger,
  uv,
  spawnFn = spawn,
  fetchFn = fetch,
  hasGpu,
  assets,
  warmTimeoutMs,
}) {
  const parakeet = config.backend === 'parakeet'
  const key = parakeet
    ? `parakeet:${config.parakeetLibDir}:${config.parakeetModel}:${config.parakeetVadModel}`
    : config.pythonPath
  if (!installs.has(key)) {
    const attempt = (async () => {
      if (parakeet ? parakeetInstalled(config) : await importsOnnxAsr(spawnFn, config.pythonPath)) return
      logger?.info?.('[voice-parakeet] installing the recognition engine; the first run downloads the model')
      await installEngine({
        config, uv, spawnFn, fetchFn, hasGpu, assets, warmTimeoutMs,
        log: (line) => logger?.info?.(`[voice-parakeet] ${line}`),
      })
      logger?.info?.('[voice-parakeet] recognition engine installed')
    })()
    attempt.catch(() => installs.delete(key))
    installs.set(key, attempt)
  }
  return installs.get(key)
}
