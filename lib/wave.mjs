export function encodeWave(samples, { sampleRate = 16000, channels = 1 } = {}) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at, value) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true); text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (const [i, sample] of samples.entries()) {
    const value = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/**
 * Validate the canonical browser recording format accepted by the speech Remote.
 * @param {Uint8Array} bytes complete WAV file.
 * @param {number} maxDurationSeconds provider duration limit.
 * @returns {{ durationSeconds: number }}
 */
export function validateWave(bytes, maxDurationSeconds) {
  if (!(bytes instanceof Uint8Array)) throw new Error('Audio must be WAV bytes')
  if (bytes.length < 44) throw new Error('Audio is not a WAV file')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Audio is not a WAV file')
  const format = view.getUint16(20, true)
  const channels = view.getUint16(22, true)
  const sampleRate = view.getUint32(24, true)
  const bits = view.getUint16(34, true)
  if (format !== 1 || sampleRate !== 16000 || bits !== 16) {
    throw new Error('Audio must be a canonical 16 kHz mono PCM16 WAV')
  }
  if (channels !== 1) throw new Error('Audio must be a canonical 16 kHz mono PCM16 WAV')
  const declared = view.getUint32(40, true)
  const available = bytes.length - 44
  if (declared !== available || available % 2 !== 0) throw new Error('Audio data length is inconsistent')
  const durationSeconds = available / 2 / sampleRate
  if (maxDurationSeconds > 0 && durationSeconds > maxDurationSeconds) {
    throw new Error(`Audio is ${durationSeconds.toFixed(1)}s, above the ${maxDurationSeconds}s recording limit`)
  }
  return { durationSeconds }
}
