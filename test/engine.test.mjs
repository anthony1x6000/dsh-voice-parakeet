import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createEngine } from '../lib/engine.mjs'
import { encodeWave } from '../lib/wave.mjs'

const workerPath = fileURLToPath(new URL('./fixtures/fake-worker.mjs', import.meta.url))
const audio = encodeWave(Float32Array.from([0, 0.1, -0.1]))

function engine(mode = 'ok', extra = {}) {
  return createEngine({
    pythonPath: process.execPath,
    workerPath,
    args: [],
    env: { FAKE_WORKER_MODE: mode },
    startupTimeoutMs: 5000,
    idleTimeoutMs: 0,
    logger: undefined,
    ...extra,
  })
}

test('starts the worker, transcribes, and reuses the process', async () => {
  const instance = engine()
  try {
    const first = await instance.transcribe(audio)
    assert.equal(first.text, ' hello world ')
    assert.equal(first.inferenceSeconds, 0.5)
    const second = await instance.transcribe(audio)
    assert.equal(second.text, ' hello world ')
    assert.equal(instance.state(), 'ready')
  } finally { await instance.close() }
})

test('serializes concurrent requests over one worker', async () => {
  const instance = engine()
  try {
    const results = await Promise.all([instance.transcribe(audio), instance.transcribe(audio)])
    assert.deepEqual(results.map(r => r.text), [' hello world ', ' hello world '])
  } finally { await instance.close() }
})

test('reports worker load failures with the worker message', async () => {
  const instance = engine('load-failure')
  await assert.rejects(() => instance.transcribe(audio), /no model for you/)
  instance.close()
})

test('reports per-request decode errors', async () => {
  const instance = engine('query-error')
  try {
    await assert.rejects(() => instance.transcribe(audio), /decode exploded/)
    assert.equal(instance.state(), 'ready')
  } finally { await instance.close() }
})

test('recovers from a worker crash on the next request', async () => {
  const instance = engine('crash')
  try {
    await assert.rejects(() => instance.transcribe(audio), /exited|crash/i)
    assert.equal(instance.state(), 'idle')
  } finally { await instance.close() }
})

test('rejects an already aborted request without starting a worker', async () => {
  const instance = engine()
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(() => instance.transcribe(audio, abort.signal), /abort/i)
  assert.equal(instance.state(), 'idle')
  await instance.close()
})
