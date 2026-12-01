/**
 * Browser-owned microphone capture and native Web Audio resampling.
 * Encodes canonical 16 kHz mono PCM16 WAV for the speech Remote.
 *
 * Capture reads PCM straight from a Web Audio graph instead of a MediaRecorder
 * blob. A MediaRecorder hands back a container (WebM/Opus or MP4/AAC) that has
 * to be decoded again with `decodeAudioData`, and Chromium's decoder rejects a
 * large share of those blobs with "unable to decode audio data" — the failure
 * lands on the user as a transcription error after a successful take. Sampling
 * the graph avoids the container round-trip entirely: what was played into the
 * graph is what gets encoded.
 */

/** Rate the recognizer expects; the capture context is asked for it directly. */
export const SAMPLE_RATE = 16000

/** Shortest usable take; anything below this is a mis-click, not speech. */
const MIN_SECONDS = 0.25

/** ScriptProcessor frame size: 256 ms of audio at 16 kHz, cheap to copy. */
const FRAME_SIZE = 4096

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
 * Concatenate captured frames into one sample array, truncated to a length.
 * @param {Float32Array[]} frames PCM frames in arrival order.
 * @param {number} maxSamples longest result accepted.
 * @returns {Float32Array} contiguous samples.
 */
export function flattenFrames(frames, maxSamples) {
  const total = frames.reduce((sum, frame) => sum + frame.length, 0)
  const length = Math.max(0, Math.min(total, Math.floor(maxSamples)))
  const out = new Float32Array(length)
  let offset = 0
  for (const frame of frames) {
    if (offset >= length) break
    const take = Math.min(frame.length, length - offset)
    out.set(frame.subarray(0, take), offset)
    offset += take
  }
  return out
}

/**
 * Whether a capture is too short to transcribe.
 * @param {{ length: number }} samples captured audio.
 * @param {number} [minSeconds] shortest usable take.
 * @returns {boolean} true when the take is below the usable length.
 */
export function tooShort(samples, minSeconds = MIN_SECONDS) {
  return samples.length < Math.round(minSeconds * SAMPLE_RATE)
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
  view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, SAMPLE_RATE * 2, true)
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

/**
 * Open a capture context at the recognizer's rate when the browser allows it,
 * and a default context otherwise (its rate is then resampled).
 * @returns {AudioContext} paused or running context.
 */
function openContext() {
  try {
    return new AudioContext({ sampleRate: SAMPLE_RATE })
  } catch {
    return new AudioContext()
  }
}

/**
 * Resample arbitrary-rate mono samples to 16 kHz with the browser's resampler.
 * @param {Float32Array} samples source audio.
 * @param {number} rate source sample rate.
 * @returns {Promise<Float32Array>} 16 kHz mono samples.
 */
async function resample(samples, rate) {
  const frames = Math.max(1, Math.round((samples.length / rate) * SAMPLE_RATE))
  const offline = new OfflineAudioContext(1, frames, SAMPLE_RATE)
  const buffer = offline.createBuffer(1, samples.length, rate)
  buffer.copyToChannel(samples, 0)
  const source = offline.createBufferSource()
  source.buffer = buffer
  source.connect(offline.destination)
  source.start()
  const rendered = await offline.startRendering()
  return rendered.getChannelData(0)
}

/**
 * Share one encode path between the finished take and a live snapshot.
 * @param {Float32Array[]} frames captured PCM at the context rate.
 * @param {number} rate the context's sample rate.
 * @param {number} [maxDurationSeconds] truncation.
 * @returns {Promise<Uint8Array>} canonical WAV bytes.
 */
async function encodeCollected(frames, rate, maxDurationSeconds = Infinity) {
  const pcm = flattenFrames(frames, maxDurationSeconds * rate)
  if (pcm.length === 0) throw new RecordingError('tooShort')
  const samples = rate === SAMPLE_RATE ? pcm : await resample(pcm, rate)
  if (tooShort(samples)) throw new RecordingError('tooShort')
  return encodeWave(samples)
}

/** One microphone acquisition: a live graph for the level meter, PCM for the Remote. */
export class Capture {
  #stream
  #context
  #analyser
  #source
  #processor
  #silent
  #samples = new Float32Array(256)
  #frames = []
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
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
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
      this.#context = openContext()
      // A context built outside a user gesture starts suspended, where the graph
      // never runs and every take would come back empty.
      if (this.#context.state === 'suspended') await this.#context.resume()
      this.#analyser = this.#context.createAnalyser()
      this.#analyser.fftSize = this.#samples.length
      this.#context.createMediaStreamSource(stream).connect(this.#analyser)
      // A node is only pulled when something reaches the destination, so the
      // meter would read zero on its own. Route the analyser through a muted
      // gain instead: the graph renders, and nothing is played back.
      this.#silent = this.#context.createGain()
      this.#silent.gain.value = 0
      this.#analyser.connect(this.#silent)
      this.#silent.connect(this.#context.destination)
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => { this.#interrupted(onError) }, { signal: this.#lifetime.signal })
      }
    } catch (error) { await this.dispose(); throw error }
  }

  /**
   * Acquire the microphone and collect PCM until stop().
   * @param {(error: RecordingError) => void} [onError] receives capture interruptions.
   */
  async start(onError) {
    await this.preview(onError)
    const context = this.#context
    const stream = this.#stream
    if (this.#lifetime.signal.aborted) throw new RecordingError('cancelled')
    if (!context || !stream) throw new RecordingError('deviceMissing')
    try {
      const source = context.createMediaStreamSource(stream)
      const processor = context.createScriptProcessor(FRAME_SIZE, 1, 1)
      processor.onaudioprocess = (event) => {
        if (this.#lifetime.signal.aborted) return
        this.#frames.push(new Float32Array(event.inputBuffer.getChannelData(0)))
      }
      source.connect(processor)
      // A ScriptProcessor only runs while connected to a destination; its own
      // output is silence and never mixed back into anything audible.
      processor.connect(context.destination)
      this.#source = source
      this.#processor = processor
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
   * Stop collecting, resample to 16 kHz, and encode a WAV.
   * @param {number} maxDurationSeconds truncates timer overshoot.
   * @returns {Promise<Uint8Array>} canonical WAV bytes.
   */
  async stop(maxDurationSeconds) {
    const context = this.#context
    const processor = this.#processor
    if (!context || !processor || !this.#stream) {
      await this.dispose()
      throw new RecordingError('empty')
    }
    try {
      this.#detach()
      return await encodeCollected(this.#frames, context.sampleRate, maxDurationSeconds)
    } finally { await this.dispose() }
  }

  /**
   * Encode everything captured so far without stopping the take, for a live
   * transcription pass that runs while the microphone is still open.
   * @param {number} [maxDurationSeconds] truncation for the live window.
   * @returns {Promise<Uint8Array>} canonical WAV bytes of the take so far.
   */
  async snapshot(maxDurationSeconds = Infinity) {
    const context = this.#context
    if (!context) throw new RecordingError('empty')
    return encodeCollected(this.#frames.slice(), context.sampleRate, maxDurationSeconds)
  }

  /** @returns {number} samples captured so far at the context rate. */
  get capturedSamples() {
    let total = 0
    for (const frame of this.#frames) total += frame.length
    return total
  }

  /** @returns {number} the capture context rate, or the recognizer rate before start. */
  get sampleRate() {
    return this.#context?.sampleRate ?? SAMPLE_RATE
  }

  /** Disconnect the capture graph without touching the microphone or context. */
  #detach() {
    const processor = this.#processor
    const source = this.#source
    this.#processor = undefined
    this.#source = undefined
    if (processor) {
      processor.onaudioprocess = null
      try { processor.disconnect() } catch { /* already detached */ }
    }
    if (source) {
      try { source.disconnect() } catch { /* already detached */ }
    }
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
    this.#detach()
    this.#stream?.getTracks().forEach((track) => { track.stop() })
    this.#stream = undefined
    const context = this.#context
    this.#context = undefined
    this.#analyser = undefined
    this.#silent = undefined
    this.#frames = []
    try { if (context && context.state !== 'closed') await context.close() }
    finally { this.#onDispose?.() }
  }
}
