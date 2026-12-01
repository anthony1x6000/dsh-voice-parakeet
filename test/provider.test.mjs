import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProvider } from '../lib/provider.mjs'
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
