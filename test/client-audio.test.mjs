import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { captureBlock, encodeWave, audioBase64, flattenFrames, tooShort, SAMPLE_RATE } from '../client/audio.js'

test('encodes float samples as a 16 kHz mono PCM16 WAV', () => {
  const wav = encodeWave(Float32Array.from([0, 0.5, -0.5]))
  assert.equal(wav.byteLength, 44 + 6)
  const view = new DataView(wav.buffer)
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF')
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getInt16(44 + 2, true), Math.round(0.5 * 32767))
  assert.equal(view.getInt16(44 + 4, true), Math.round(-0.5 * 32768))
})

test('clamps samples outside the PCM16 range', () => {
  const wav = encodeWave(Float32Array.from([2, -2]))
  const view = new DataView(wav.buffer)
  assert.equal(view.getInt16(44, true), 32767)
  assert.equal(view.getInt16(46, true), -32768)
})

test('encodes canonical base64 without a data URL prefix', () => {
  const wav = encodeWave(Float32Array.from([0, 0.25]))
  const encoded = audioBase64(wav)
  assert.equal(encoded, Buffer.from(wav).toString('base64'))
  assert.ok(!encoded.startsWith('data:'))
})

test('a plain-HTTP page is reported as insecure, not as a broken browser', () => {
  // Browsers never expose navigator.mediaDevices outside a secure context, so
  // "no devices" and "no microphone API at all" must not share a message.
  assert.equal(captureBlock({ secureContext: false, mediaDevices: {} }), 'insecure')
  assert.equal(captureBlock({ secureContext: false, mediaDevices: undefined }), 'insecure')
})

test('a secure page without the microphone API is unavailable, and a capable page passes', () => {
  assert.equal(captureBlock({ secureContext: true, mediaDevices: undefined }), 'unavailable')
  assert.equal(captureBlock({ secureContext: true, mediaDevices: {} }), null)
})

test('concatenates captured frames in order and truncates to the limit', () => {
  const frames = [Float32Array.from([1, 2, 3]), Float32Array.from([4, 5]), Float32Array.from([6])]
  assert.deepEqual([...flattenFrames(frames, 100)], [1, 2, 3, 4, 5, 6])
  assert.deepEqual([...flattenFrames(frames, 4)], [1, 2, 3, 4])
  assert.deepEqual([...flattenFrames(frames, 0)], [])
  assert.deepEqual([...flattenFrames([], 10)], [])
})

test('a take shorter than the usable length is reported as too short', () => {
  assert.equal(tooShort(new Float32Array(SAMPLE_RATE)), false)
  assert.equal(tooShort(new Float32Array(Math.round(0.25 * SAMPLE_RATE))), false)
  assert.equal(tooShort(new Float32Array(Math.round(0.2 * SAMPLE_RATE))), true)
  assert.equal(tooShort(new Float32Array(0)), true)
})

test('capture never round-trips through a recorder container', async () => {
  // Chromium's decodeAudioData rejects a large share of MediaRecorder blobs
  // ("unable to decode audio data"), which reached users as a transcription
  // error after a good take. Reading PCM off the graph must stay the only path.
  const source = await readFile(new URL('../client/audio.js', import.meta.url), 'utf8')
  assert.ok(!source.includes('new MediaRecorder'), 'no MediaRecorder container to decode')
  assert.ok(!source.includes('decodeAudioData('), 'no container decode step')
})
