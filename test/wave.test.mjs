import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodeWave, validateWave } from '../lib/wave.mjs'

const samples = (values) => Float32Array.from(values)

test('accepts a canonical 16 kHz mono PCM16 WAV', () => {
  const audio = encodeWave(samples([0, 0.5, -0.5]))
  const parsed = validateWave(audio, 120)
  assert.ok(parsed)
  assert.equal(parsed.durationSeconds, 3 / 16000)
})

test('rejects a wrong sample rate', () => {
  const audio = encodeWave(samples([0, 0]), { sampleRate: 8000 })
  assert.throws(() => validateWave(audio, 120), /16 kHz/)
})

test('rejects a wrong channel count', () => {
  const audio = encodeWave(samples([0, 0]), { channels: 2 })
  assert.throws(() => validateWave(audio, 120), /mono/)
})

test('rejects a truncated payload', () => {
  const audio = encodeWave(samples([0, 0, 0]))
  assert.throws(() => validateWave(audio.subarray(0, audio.length - 2), 120), /length/)
})

test('rejects a recording over the duration limit', () => {
  const audio = encodeWave(samples(new Array(16000 * 2 + 1).fill(0)))
  assert.throws(() => validateWave(audio, 2), /recording limit/)
})

test('a zero limit accepts any length', () => {
  const audio = encodeWave(samples(new Array(16000 * 3).fill(0)))
  assert.deepEqual(validateWave(audio, 0), { durationSeconds: 3 })
})

test('rejects non-WAV input', () => {
  assert.throws(() => validateWave(new Uint8Array([1, 2, 3]), 120), /WAV/)
})
