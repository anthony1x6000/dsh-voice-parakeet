import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdtempSync, readFileSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '../lib/engine.mjs'
import { encodeWave } from '../lib/wave.mjs'

const makeDirs = () => mkdtempSync(join(tmpdir(), 'parakeet-engine-'))

// Block on the log's change notification rather than sleeping for the worker.
function waitForLog(log, predicate) {
  return new Promise((resolve, reject) => {
    const read = () => {
      if (!existsSync(log)) return undefined
      const text = readFileSync(log, 'utf8').trim()
      if (!text) return undefined
      const events = text.split('\n').map((line) => JSON.parse(line))
      return predicate(events) ? events : undefined
    }
    if (read()) { resolve(); return }
    const watcher = watch(join(log, '..'), () => {
      if (read()) { watcher.close(); resolve() }
    })
    watcher.on('error', (error) => { watcher.close(); reject(error) })
  })
}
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

test('aborting a request tells the worker to cancel it so a slow pass does not block the next one', async () => {
  const dir = makeDirs()
  const log = `${dir}/events.log`
  const workerScript = `${dir}/slow-worker.mjs`
  writeFileSync(workerScript, `
import process from 'node:process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
process.stdout.write(JSON.stringify({ type: 'ready', model: 'fake' }) + '\\n')
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.op === 'shutdown') process.exit(0)
  if (request.op === 'cancel') {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ op: 'cancel', id: request.id }) + '\\n')
    process.stdout.write(JSON.stringify({ id: request.id, cancelled: true }) + '\\n')
    return
  }
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ id: request.id, text: ' late ', inferenceSeconds: 0.1 }) + '\\n')
  }, 3000)
})
`)
  const instance = createEngine({
    pythonPath: process.execPath,
    workerPath: workerScript,
    startupTimeoutMs: 5000,
    idleTimeoutMs: 0,
  })
  try {
    const abort = new AbortController()
    const started = Date.now()
    const pending = instance.transcribe(audio, abort.signal)
    setTimeout(() => abort.abort(), 100)
    await assert.rejects(() => pending, /abort/i)
    assert.ok(Date.now() - started < 1500, 'the caller is released without waiting for the slow worker')
    await waitForLog(log, (events) => events.some((event) => event.op === 'cancel'))
    const events = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(events, [{ op: 'cancel', id: 1 }], 'the worker is told which request it no longer needs to finish')
  } finally { await instance.close() }
})
