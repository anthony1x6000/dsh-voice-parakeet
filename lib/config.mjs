import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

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

function duration(value, fallback) {
  if (!Number.isFinite(value) || value < 0) return fallback
  return Math.trunc(value)
}

export function resolveConfig(input = {}, { home = join(homedir(), '.dsh'), osHome = homedir(), packageRoot } = {}) {
  const dataRoot = resolve(expandHome(input.dataRoot || join(home, 'voice-parakeet'), osHome))
  const quantization = input.quantization === 'none' || input.quantization === '' ? '' : input.quantization || 'int8'
  return {
    dataRoot,
    pythonPath: input.pythonPath ? resolve(expandHome(input.pythonPath, osHome)) : join(dataRoot, 'venv', 'bin', 'python'),
    workerPath: input.workerPath ? resolve(expandHome(input.workerPath, osHome)) : join(packageRoot, 'python', 'worker.py'),
    hfHome: join(dataRoot, 'hf'),
    model: input.model || 'nemo-parakeet-tdt-0.6b-v3',
    quantization,
    threads: integer(input.threads, 2),
    startupTimeoutMs: duration(input.startupTimeoutMs, 600000),
    idleTimeoutMs: input.idleTimeoutMs === undefined ? 600000
      : Number.isFinite(input.idleTimeoutMs) && input.idleTimeoutMs > 0 ? Math.trunc(input.idleTimeoutMs) : 0,
    maxDurationSeconds: integer(input.maxDurationSeconds, 120, { min: 1, max: 600 }),
  }
}
