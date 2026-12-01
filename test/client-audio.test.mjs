import { test } from 'node:test'
import assert from 'node:assert/strict'
import { captureBlock, encodeWave, audioBase64 } from '../client/audio.js'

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
