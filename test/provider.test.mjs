import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProvider, workerLaunch } from '../lib/provider.mjs'
import { spawnCapture } from './fixtures/spawn-capture.mjs'
import { encodeWave } from '../lib/wave.mjs'

const audio = encodeWave(Float32Array.from(new Array(16000).fill(0)))

function provider(result = { text: '  hello there  ', inferenceSeconds: 1.25 }, error) {
  return createProvider({
    config: { language: 'auto' },
    engine: {
      transcribe: async () => {
        if (error) throw error
        return result
      },
      close: async () => {},
    },
  })
}

test('exposes provider facts for the speech service', () => {
  const instance = provider()
  assert.equal(instance.info.id, 'parakeet-tdt-v3')
  assert.equal(instance.info.location, 'host-local')
  assert.deepEqual(instance.info.languages, ['auto'])
  assert.ok(instance.info.setupEstimate.recommendedDiskBytes > 0)
})

test('trims transcript text and reports measured audio seconds', async () => {
  const instance = provider()
  const transcript = await instance.transcribe({ audio, language: 'auto' }, new AbortController().signal)
  assert.equal(transcript.text, 'hello there')
  assert.equal(transcript.audioSeconds, 1)
  assert.equal(transcript.inferenceSeconds, 1.25)
})

test('rejects unsupported languages before reaching the engine', async () => {
  const instance = provider()
  await assert.rejects(() => instance.transcribe({ audio, language: 'de' }, new AbortController().signal), /language/i)
})

test('rejects malformed audio', async () => {
  const instance = provider()
  await assert.rejects(
    () => instance.transcribe({ audio: new Uint8Array([0, 1, 2]), language: 'auto' }, new AbortController().signal),
    /WAV/i,
  )
})

test('propagates engine failures', async () => {
  const instance = provider(undefined, new Error('engine missing'))
  await assert.rejects(
    () => instance.transcribe({ audio, language: 'auto' }, new AbortController().signal),
    /engine missing/,
  )
})

test('dispose closes the engine once', async () => {
  let closed = 0
  const instance = createProvider({
    config: { language: 'auto' },
    engine: { transcribe: async () => ({ text: '', inferenceSeconds: 0 }), close: async () => { closed += 1 } },
  })
  await instance.dispose()
  await instance.dispose()
  assert.equal(closed, 1)
})

test('prepares the engine before the first transcription', async () => {
  const order = []
  const instance = createProvider({
    config: { language: 'auto' },
    engine: {
      transcribe: async () => {
        order.push('transcribe')
        return { text: 'ok', inferenceSeconds: 0 }
      },
      close: async () => {},
    },
    ensure: async () => { order.push('ensure') },
  })
  await instance.transcribe({ audio, language: 'auto' }, new AbortController().signal)
  assert.deepEqual(order, ['ensure', 'transcribe'])
})

test('reports an install failure without reaching the engine', async () => {
  let transcribed = false
  const instance = createProvider({
    config: { language: 'auto' },
    engine: {
      transcribe: async () => {
        transcribed = true
        return { text: '', inferenceSeconds: 0 }
      },
      close: async () => {},
    },
    ensure: async () => { throw new Error('uv is required to install the recognition engine') },
  })
  await assert.rejects(
    () => instance.transcribe({ audio, language: 'auto' }, new AbortController().signal),
    /uv is required/,
  )
  assert.equal(transcribed, false)
})


test('launch arguments follow the configured backend', () => {
  const onnx = workerLaunch({
    backend: 'onnx', workerPath: '/worker.py', model: 'm', quantization: 'int8', threads: 2, hfHome: '/hf',
    parakeetLibDir: '/lib', parakeetModel: '/model.gguf', parakeetVadModel: '/vad.gguf',
  })
  assert.deepEqual(onnx.args, ['--model', 'm', '--quantization', 'int8', '--threads', '2'])
  assert.equal(onnx.env.HF_HOME, '/hf')

  const parakeet = workerLaunch({
    backend: 'parakeet', workerPath: '/worker.py', model: 'm', quantization: 'int8', threads: 2, hfHome: '/hf',
    parakeetLibDir: '/lib', parakeetModel: '/model.gguf', parakeetVadModel: '/vad.gguf',
  })
  assert.deepEqual(parakeet.args, [
    '--lib', '/lib', '--model', '/model.gguf', '--threads', '2', '--vad-model', '/vad.gguf',
  ])
  assert.equal(parakeet.env.HF_HOME, undefined, 'parakeet.cpp does not use the Hugging Face cache')
})

test('a parakeet provider passes the worker launch to the spawner', async () => {
  const capture = spawnCapture()
  const instance = createProvider({
    config: {
      backend: 'parakeet', pythonPath: 'python3', workerPath: '/opt/python/parakeet_worker.py',
      parakeetLibDir: '/data/parakeet/lib', parakeetModel: '/data/parakeet/model.gguf', parakeetVadModel: '/data/parakeet/silero.gguf',
      threads: 2, maxDurationSeconds: 600, fillers: [], stripFillers: true,
    },
    spawnFn: capture.spawnFn,
  })
  assert.equal(capture.calls.length, 0)
  const audio = encodeWave(Float32Array.from(new Array(1600).fill(0)))
  void instance.transcribe({ audio, language: 'auto' }, new AbortController().signal).catch(() => undefined)
  await capture.begin()
  await instance.dispose()
  assert.equal(capture.calls.length, 1)
  const call = capture.calls[0]
  assert.equal(call.command, 'python3')
  assert.deepEqual(call.args, [
    '/opt/python/parakeet_worker.py', '--lib', '/data/parakeet/lib', '--model', '/data/parakeet/model.gguf',
    '--threads', '2', '--vad-model', '/data/parakeet/silero.gguf',
  ])
  assert.equal(call.env.HF_HOME, undefined)
})
