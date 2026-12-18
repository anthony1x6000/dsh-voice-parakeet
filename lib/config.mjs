import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEFAULT_FILLERS } from './text.mjs'

function expandHome(value, home) {
  if (value === '~') return home
  if (value.startsWith('~/')) return join(home, value.slice(2))
  return value
}

function integer(value, fallback, { min = 1, max = 8, allowZero = false } = {}) {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  if (allowZero && parsed === 0) return 0
  if (parsed < min) return min
  if (parsed > max) return max
  return Math.trunc(parsed)
}

function fillers(value) {
  if (value === null) return []
  if (value === undefined) return [...DEFAULT_FILLERS]
  const list = Array.isArray(value) ? value : [value]
  return list.map((entry) => String(entry)).filter((entry) => entry.trim() !== '')
}

function duration(value, fallback) {
  if (!Number.isFinite(value) || value < 0) return fallback
  return Math.trunc(value)
}

const PARAKEET_PLATFORMS = new Set(['linux-x64'])

function backend(value, platform, arch) {
  if (value === 'parakeet' || value === 'onnx') return value
  return PARAKEET_PLATFORMS.has(`${platform}-${arch}`) ? 'parakeet' : 'onnx'
}

export function resolveConfig(input = {}, {
  home = join(homedir(), '.dsh'),
  osHome = homedir(),
  packageRoot,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const dataRoot = resolve(expandHome(input.dataRoot || join(home, 'voice-parakeet'), osHome))
  const quantization = input.quantization === 'none' || input.quantization === '' ? '' : input.quantization || 'int8'
  const managedEngine = !input.pythonPath
  const selected = backend(input.backend, platform, arch)
  const parakeet = selected === 'parakeet'
  return {
    dataRoot,
    backend: selected,
    pythonPath: input.pythonPath
      ? resolve(expandHome(input.pythonPath, osHome))
      : parakeet ? 'python3' : join(dataRoot, 'venv', 'bin', 'python'),
    managedEngine,
    autoInstall: input.autoInstall !== false,
    workerPath: input.workerPath
      ? resolve(expandHome(input.workerPath, osHome))
      : join(packageRoot, 'python', parakeet ? 'parakeet_worker.py' : 'worker.py'),
    hfHome: join(dataRoot, 'hf'),
    parakeetLibDir: join(dataRoot, 'parakeet', 'lib'),
    parakeetModel: join(dataRoot, 'parakeet', 'tdt-0.6b-v3-q8_0.gguf'),
    parakeetVadModel: join(dataRoot, 'parakeet', 'silero-vad-f16.gguf'),
    model: input.model || 'nemo-parakeet-tdt-0.6b-v3',
    quantization,
    threads: integer(input.threads, 2),
    startupTimeoutMs: duration(input.startupTimeoutMs, 600000),
    idleTimeoutMs: input.idleTimeoutMs === undefined ? 600000
      : Number.isFinite(input.idleTimeoutMs) && input.idleTimeoutMs > 0 ? Math.trunc(input.idleTimeoutMs) : 0,
    // A recording limit, not a cliff: the browser shows a countdown before it
    // stops the take, and `0` removes the ceiling entirely.
    maxDurationSeconds: integer(input.maxDurationSeconds, 600, { min: 0, max: 3600, allowZero: true }),
    stripFillers: input.stripFillers !== false,
    fillers: fillers(input.fillers),
  }
}
