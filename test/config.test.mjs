import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.mjs'

const base = { home: '/home/u/.dsh', osHome: '/home/u', packageRoot: '/opt/dsh-voice-parakeet' }

test('fills every default under the DSH home', () => {
  const config = resolveConfig({}, base)
  assert.equal(config.dataRoot, '/home/u/.dsh/voice-parakeet')
  assert.equal(config.pythonPath, '/home/u/.dsh/voice-parakeet/venv/bin/python')
  assert.equal(config.workerPath, '/opt/dsh-voice-parakeet/python/worker.py')
  assert.equal(config.model, 'nemo-parakeet-tdt-0.6b-v3')
  assert.equal(config.quantization, 'int8')
  assert.equal(config.threads, 2)
})

test('honors explicit values and expands a leading tilde', () => {
  const config = resolveConfig({
    dataRoot: '~/asr',
    pythonPath: '/usr/bin/python3',
    model: 'local-model',
    quantization: 'none',
    threads: 1,
  }, base)
  assert.equal(config.dataRoot, '/home/u/asr')
  assert.equal(config.pythonPath, '/usr/bin/python3')
  assert.equal(config.model, 'local-model')
  assert.equal(config.quantization, '')
  assert.equal(config.threads, 1)
})

test('clamps threads and rejects nonsensical timeouts', () => {
  assert.equal(resolveConfig({ threads: 99 }, base).threads, 8)
  assert.equal(resolveConfig({ threads: 0 }, base).threads, 1)
  assert.equal(resolveConfig({ startupTimeoutMs: -1 }, base).startupTimeoutMs, 600000)
  assert.equal(resolveConfig({ idleTimeoutMs: -1 }, base).idleTimeoutMs, 0)
})
