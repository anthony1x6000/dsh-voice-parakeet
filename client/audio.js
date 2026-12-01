/**
 * Browser-owned microphone capture and native Web Audio resampling.
 * Encodes canonical 16 kHz mono PCM16 WAV for the speech Remote.
 */

export class RecordingError extends Error {
  constructor(kind) { super(kind); this.name = 'RecordingError'; this.kind = kind }
}

/**
 * Why microphone capture cannot start, checked before touching the API.
 * Browsers only expose `navigator.mediaDevices` in a secure context, so a page
 * served over plain HTTP has no capture surface at all — a different problem
 * from a browser too old to have it, and a different fix.
 * @param {{ secureContext?: boolean, mediaDevices?: unknown }} [env] capability
 *   overrides for tests; defaults to the live page.
 * @returns {null | 'insecure' | 'unavailable'} blocking reason, or null when
 *   capture is possible.
 */
export function captureBlock(env = {}) {
  const secure = env.secureContext ?? globalThis.isSecureContext ?? true
  if (!secure) return 'insecure'
  const devices = 'mediaDevices' in env ? env.mediaDevices : globalThis.navigator?.mediaDevices
  return devices ? null : 'unavailable'
}

/**
 * Encode mono floating-point samples as canonical PCM16 WAV.
 * @param {Float32Array} samples native-resampled 16 kHz mono samples.
 * @returns {Uint8Array} complete little-endian WAV bytes.
 */
export function encodeWave(samples) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at, value) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (const [i, sample] of samples.entries()) {
    const value = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/**
 * Encode recording bytes for the JSON Remote carrier.
 * @param {Uint8Array} bytes complete recording.
 * @returns {string} base64 with no data URL prefix.
 */
export function audioBase64(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

/** One microphone acquisition, including a permission prompt that may settle after cancellation. */
export class Capture {
  #stream
  #recorder
  #context
  #analyser
  #samples = new Float32Array(256)
  #chunks = []
  #lifetime = new AbortController()
  #disposal
  #onDispose

  constructor(onDispose) { this.#onDispose = onDispose }

  /**
   * Acquire the microphone and start a level analyser without recording.
   * @param {(error: RecordingError) => void} [onError] receives device interruptions.
   */
  async preview(onError) {
    const block = captureBlock()
    if (block) throw new RecordingError(block)
    const devices = navigator.mediaDevices
    let stream
    try {
      stream = await devices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      })
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError') throw new RecordingError('permission')
        if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') throw new RecordingError('deviceMissing')
      }
      throw error
    }
    if (this.#lifetime.signal.aborted) {
      stream.getTracks().forEach((track) => { track.stop() })
      throw new RecordingError('cancelled')
    }
    this.#stream = stream
    try {
      this.#context = new AudioContext()
      this.#analyser = this.#context.createAnalyser()
      this.#analyser.fftSize = this.#samples.length
      this.#context.createMediaStreamSource(stream).connect(this.#analyser)
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => { this.#interrupted(onError) }, { signal: this.#lifetime.signal })
      }
    } catch (error) { await this.dispose(); throw error }
  }

  /**
   * Acquire the microphone and record until stop().
   * @param {(error: RecordingError) => void} [onError] receives capture interruptions.
   */
  async start(onError) {
    if (typeof MediaRecorder === 'undefined') throw new RecordingError('unavailable')
    await this.preview(onError)
    if (this.#lifetime.signal.aborted) throw new RecordingError('cancelled')
    try {
      this.#recorder = new MediaRecorder(this.#stream)
      this.#recorder.ondataavailable = (event) => {
        if (!this.#lifetime.signal.aborted && event.data.size > 0) this.#chunks.push(event.data)
      }
      this.#recorder.onerror = () => { this.#interrupted(onError) }
      this.#recorder.start()
    } catch (error) { await this.dispose(); throw error }
  }

  #interrupted(onError) {
    if (this.#lifetime.signal.aborted) return
    void this.dispose().catch(() => undefined)
    try { onError?.(new RecordingError('interrupted')) } catch (error) { console.error('Voice capture error handler failed', error) }
  }

  /** @returns {number} measured RMS level, or zero outside capture. */
  amplitude() {
    if (!this.#analyser) return 0
    this.#analyser.getFloatTimeDomainData(this.#samples)
    let sum = 0
    for (const sample of this.#samples) sum += sample * sample
    return Math.sqrt(sum / this.#samples.length)
  }

  /**
   * Finish capture and resample the recording.
   * @param {number} maxDurationSeconds truncates timer overshoot.
   * @returns {Promise<Uint8Array>} canonical WAV bytes.
   */
  async stop(maxDurationSeconds) {
    const recorder = this.#recorder
    const context = this.#context
    if (!recorder || !context || recorder.state !== 'recording') {
      await this.dispose()
      throw new RecordingError('empty')
    }
    try {
      await new Promise((resolve, reject) => {
        recorder.onstop = () => { resolve() }
        recorder.onerror = () => { reject(new RecordingError('empty')) }
        recorder.stop()
      })
      this.#stream?.getTracks().forEach((track) => { track.stop() })
      this.#lifetime.signal.throwIfAborted()
      const blob = new Blob(this.#chunks, { type: recorder.mimeType })
      if (blob.size === 0) throw new RecordingError('empty')
      const decoded = await context.decodeAudioData(await blob.arrayBuffer())
      this.#lifetime.signal.throwIfAborted()
      const offline = new OfflineAudioContext(1, Math.max(1, Math.floor(Math.min(decoded.duration, maxDurationSeconds) * 16000)), 16000)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const resampled = await offline.startRendering()
      this.#lifetime.signal.throwIfAborted()
      return encodeWave(resampled.getChannelData(0))
    } finally { await this.dispose() }
  }

  /**
   * Release the microphone and invalidate a pending permission grant.
   * @returns {Promise<void>} shared release promise.
   */
  dispose() {
    if (!this.#disposal) {
      const closing = Promise.withResolvers()
      this.#disposal = closing.promise
      void this.#release().then(closing.resolve, closing.reject)
    }
    return this.#disposal
  }

  async #release() {
    this.#lifetime.abort(new RecordingError('cancelled'))
    if (this.#recorder?.state === 'recording') this.#recorder.stop()
    this.#stream?.getTracks().forEach((track) => { track.stop() })
    this.#stream = undefined
    const context = this.#context
    this.#context = undefined
    this.#analyser = undefined
    this.#chunks = []
    try { if (context && context.state !== 'closed') await context.close() }
    finally { this.#onDispose?.() }
  }
}
