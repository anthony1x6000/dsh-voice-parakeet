import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, watch } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { encodeWave } from '../lib/wave.mjs'

const workerPath = fileURLToPath(new URL('../python/parakeet_worker.py', import.meta.url))
const fakeCtypes = fileURLToPath(new URL('./fixtures/fake-ctypes', import.meta.url))
const python = process.env.PYTHON || (existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3')

function wav(seconds) {
  return Buffer.from(encodeWave(Float32Array.from(new Array(Math.round(seconds * 16000)).fill(0.1)))).toString('base64')
}

function startWorker(dir, { args = [], env = {} } = {}) {
  const log = join(dir, 'events.log')
  const child = spawn(python, [workerPath, '--lib', '/fake/lib', '--model', '/fake/model.gguf', '--threads', '2', ...args], {
    env: { ...process.env, PYTHONPATH: fakeCtypes, FAKE_PARAKEET_LOG: log, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const lines = []
  const waiters = []
  const stderr = []
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)))
  const reader = createInterface({ input: child.stdout })
  reader.on('line', (line) => {
    const message = JSON.parse(line)
    lines.push(message)
    for (const waiter of waiters.splice(0)) waiter(message)
  })
  const next = (predicate = () => true) => new Promise((resolve) => {
    const found = lines.find(predicate)
    if (found) return resolve(found)
    const check = (message) => predicate(message) ? resolve(message) : waiters.push(check)
    waiters.push(check)
  })
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  const events = () => {
    if (!existsSync(log)) return []
    return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  }
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`)
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) send({ op: 'shutdown' })
    return exited
  }
  return { child, lines, next, events, exited, send, stop, stderr: () => stderr.join('') }
}

function fresh() {
  return mkdtempSync(join(tmpdir(), 'parakeet-capi-'))
}

// Block on the file's change notification until the event appears; no timer.
function waitForEvent(file, predicate) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!existsSync(file)) return undefined
      const events = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      return events.find(predicate)
    }
    const found = check()
    if (found) { resolve(found); return }
    const watcher = watch(file, () => {
      const event = check()
      if (event) { watcher.close(); resolve(event) }
    })
    watcher.on('error', (error) => { watcher.close(); reject(error) })
  })
}

test('loads the library, pins threads before the model, and shuts down cleanly', async () => {
  const worker = startWorker(fresh())
  try {
    const ready = await worker.next((message) => message.type === 'ready' || message.type === 'error')
    assert.equal(ready.type, 'ready')
    const { code } = await worker.stop()
    assert.equal(code, 0)
    const events = worker.events()
    assert.deepEqual(events[0], { event: 'cdll', path: '/fake/lib/libparakeet.so' })
    const threads = events.findIndex((event) => event.event === 'threads')
    const load = events.findIndex((event) => event.event === 'load')
    const free = events.findIndex((event) => event.event === 'free')
    const shutdown = events.findIndex((event) => event.event === 'shutdown')
    assert.ok(threads >= 0 && threads < load, 'threads are set before the model loads')
    assert.equal(events[threads].count, 2)
    assert.ok(free >= 0 && free < shutdown, 'contexts are freed before the backend shuts down')
    assert.equal(events[load].path, '/fake/model.gguf')
  } finally { await worker.stop() }
})

test('reports a model load failure and exits nonzero', async () => {
  const worker = startWorker(fresh(), { env: { FAKE_PARAKEET_LOAD_FAIL: '1', FAKE_PARAKEET_LOAD_ERROR: 'not a gguf' } })
  const message = await worker.next((entry) => entry.type === 'error' || entry.type === 'ready')
  assert.equal(message.type, 'error')
  assert.match(message.message, /not a gguf/)
  assert.notEqual((await worker.exited).code, 0)
})

test('transcribes a short clip directly with no VAD', async () => {
  const worker = startWorker(fresh())
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: wav(2) })
    const result = await worker.next((message) => message.id === 1)
    assert.equal(result.text, 'hello')
    assert.ok(result.inferenceSeconds >= 0)
    const events = worker.events()
    assert.equal(events.filter((event) => event.event === 'vad').length, 0, 'short audio skips VAD')
    const transcribed = events.find((event) => event.event === 'transcribe')
    assert.deepEqual({ n: transcribed.n, rate: transcribed.rate, ctx: transcribed.ctx, decoder: transcribed.decoder },
      { n: 32000, rate: 16000, ctx: 1, decoder: 0 })
  } finally { await worker.stop() }
})

test('a cancelled queued request is skipped before reaching the model', async () => {
  const dir = fresh()
  const worker = startWorker(dir, { env: { FAKE_PARAKEET_DELAY: '0.3' } })
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: wav(1) })
    worker.send({ id: 2, audio: wav(1) })
    worker.send({ op: 'cancel', id: 2 })
    const first = await worker.next((message) => message.id === 1)
    const second = await worker.next((message) => message.id === 2)
    assert.equal(first.text, 'hello')
    assert.equal(second.cancelled, true)
    assert.equal(worker.events().filter((event) => event.event === 'transcribe').length, 1)
  } finally { await worker.stop() }
})

test('long audio is split by the VAD model and segments are joined', async () => {
  const worker = startWorker(fresh(), {
    args: ['--vad-model', '/fake/silero.gguf', '--vad-after-seconds', '1'],
    env: {
      FAKE_PARAKEET_SEGMENTS: JSON.stringify([{ start: 0.25, end: 0.5 }, { start: 0.5, end: 0.75 }, { start: 0.75, end: 1.0 }]),
      FAKE_PARAKEET_TEXTS: JSON.stringify(['first', '', 'third']),
    },
  })
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: wav(2) })
    const result = await worker.next((message) => message.id === 1)
    assert.equal(result.text, 'first third')
    const events = worker.events()
    assert.deepEqual(events.filter((event) => event.event === 'load').map((event) => event.path), ['/fake/model.gguf', '/fake/silero.gguf'])
    const vad = events.find((event) => event.event === 'vad')
    assert.deepEqual(vad, { event: 'vad', ctx: 2, n: 32000, rate: 16000, options: { mode: 'segments', max_segment: 30 } })
    const parts = events.filter((event) => event.event === 'transcribe')
    assert.deepEqual(parts.map((event) => event.n), [4000, 4000, 4000], 'each segment is sliced to its own sample range')
    assert.ok(parts.every((event) => event.ctx === 1), 'all segments use the ASR context')
  } finally { await worker.stop() }
})

test('long audio without a VAD model is an error, not a direct GPU allocation', async () => {
  const worker = startWorker(fresh(), { args: ['--vad-after-seconds', '1'] })
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: wav(2) })
    const result = await worker.next((message) => message.id === 1)
    assert.match(result.error, /VAD/)
    assert.equal(worker.events().filter((event) => event.event === 'transcribe').length, 0, 'the model never sees the long clip')
  } finally { await worker.stop() }
})

test('a VAD failure is reported as a request error', async () => {
  const worker = startWorker(fresh(), {
    args: ['--vad-model', '/fake/silero.gguf', '--vad-after-seconds', '1'],
    env: { FAKE_PARAKEET_VAD_FAIL: '1', FAKE_PARAKEET_ERROR: 'silero exploded' },
  })
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: wav(2) })
    const result = await worker.next((message) => message.id === 1)
    assert.match(result.error, /silero exploded/)
  } finally { await worker.stop() }
})

test('a transcription failure is reported and the worker keeps serving', async () => {
  const worker = startWorker(fresh(), { args: ['--vad-model', '/fake/silero.gguf'], env: { FAKE_PARAKEET_TRANSCRIBE_FAIL: '1', FAKE_PARAKEET_ERROR: 'decode exploded' } })
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: wav(1) })
    const first = await worker.next((message) => message.id === 1)
    assert.match(first.error, /decode exploded/)
    worker.send({ id: 2, audio: wav(1) })
    const second = await worker.next((message) => message.id === 2)
    assert.match(second.error, /decode exploded/)
  } finally { await worker.stop() }
})

test('with VAD loaded, both contexts are freed before shutdown', async () => {
  const worker = startWorker(fresh(), { args: ['--vad-model', '/fake/silero.gguf'] })
  const ready = await worker.next((message) => message.type === 'ready' || message.type === 'error')
  assert.equal(ready.type, 'ready')
  const { code } = await worker.stop()
  assert.equal(code, 0)
  const events = worker.events()
  const tail = events.slice(events.findIndex((event) => event.event === 'free'))
  assert.deepEqual(tail.map((event) => event.event), ['free', 'free', 'shutdown'])
  assert.deepEqual(tail.slice(0, 2).map((event) => event.ctx), [2, 1], 'VAD then ASR')
})

test('malformed audio is a request error, not a crash', async () => {
  const worker = startWorker(fresh(), {})
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: Buffer.from('not a wav').toString('base64') })
    const result = await worker.next((message) => message.id === 1)
    assert.match(result.error, /RIFF|WAV|wave|audio/i)
    worker.send({ id: 2, audio: wav(1) })
    const second = await worker.next((message) => message.id === 2)
    assert.equal(second.text, 'hello')
  } finally { await worker.stop() }
})

test('cancellation during a long clip stops before the next VAD segment', async () => {
  const dir = fresh()
  const worker = startWorker(dir, {
    args: ['--vad-model', '/fake/silero.gguf', '--vad-after-seconds', '1'],
    env: {
      FAKE_PARAKEET_DELAY: '0.3',
      FAKE_PARAKEET_SEGMENTS: JSON.stringify([{ start: 0, end: 0.5 }, { start: 0.5, end: 1.0 }, { start: 1.0, end: 1.5 }]),
      FAKE_PARAKEET_TEXTS: JSON.stringify(['first', 'second', 'third']),
    },
  })
  try {
    await worker.next((message) => message.type === 'ready')
    worker.send({ id: 1, audio: wav(2) })
    await waitForEvent(join(dir, 'events.log'), (event) => event.event === 'transcribe')
    worker.send({ op: 'cancel', id: 1 })
    const result = await worker.next((message) => message.id === 1)
    assert.equal(result.cancelled, true, 'the in-flight long request reports cancellation')
    assert.equal(worker.events().filter((event) => event.event === 'transcribe').length, 1, 'no further segment runs after cancellation')
    worker.send({ id: 2, audio: wav(1) })
    const second = await worker.next((message) => message.id === 2)
    assert.equal(second.text, 'second', 'the worker still serves after a cancelled long request')
  } finally { await worker.stop() }
})
