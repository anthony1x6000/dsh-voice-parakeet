import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const ABORTED = () => new Error('Transcription aborted')

/**
 * Manage one lazily started Python recognition worker.
 * Requests are written as JSON lines and answered by id; a crashed worker is
 * recreated on the next request so a failed recording never poisons the plugin.
 */
export function createEngine({
  pythonPath,
  workerPath,
  args = [],
  env = {},
  startupTimeoutMs = 600000,
  idleTimeoutMs = 600000,
  logger,
  spawnFn = spawn,
} = {}) {
  let child
  let reader
  let state = 'idle'
  let startup
  let idleTimer
  let disposed = false
  let nextId = 1
  let stderrTail = ''
  const pending = new Map()

  const info = (message) => { logger?.info?.(`[voice-parakeet] ${message}`) }
  const warn = (message) => { logger?.warn?.(`[voice-parakeet] ${message}`) }

  function clearIdle() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined }
  }

  function scheduleIdle() {
    clearIdle()
    if (idleTimeoutMs <= 0 || pending.size > 0 || state !== 'ready') return
    idleTimer = setTimeout(() => {
      info('releasing the idle Parakeet worker to free model memory')
      void stopWorker()
    }, idleTimeoutMs)
    idleTimer.unref?.()
  }

  function rejectPending(error) {
    for (const waiter of pending.values()) {
      waiter.off?.()
      waiter.reject(error)
    }
    pending.clear()
  }

  function handleLine(line) {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message.type === 'ready') {
      state = 'ready'
      startup?.resolve()
      startup = undefined
      info(`Parakeet worker ready (${message.model ?? 'model'})`)
      return
    }
    if (message.type === 'error') {
      const error = new Error(message.message || 'Parakeet worker failed to start')
      state = 'failed'
      startup?.reject(error)
      startup = undefined
      return
    }
    if (typeof message.id !== 'number') return
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    waiter.off?.()
    if (message.error) waiter.reject(new Error(message.error))
    else if (message.cancelled) waiter.reject(ABORTED())
    else waiter.resolve({ text: String(message.text ?? ''), inferenceSeconds: Number(message.inferenceSeconds ?? 0) })
    if (pending.size === 0) scheduleIdle()
  }

  function start() {
    if (disposed) return Promise.reject(new Error('Parakeet engine is disposed'))
    if (state === 'ready') return Promise.resolve()
    if (startup) return startup.promise
    state = 'starting'
    let resolveStartup
    let rejectStartup
    const promise = new Promise((resolve, reject) => { resolveStartup = resolve; rejectStartup = reject })
    startup = {
      promise,
      resolve: () => { clearTimeout(timer); resolveStartup() },
      reject: (error) => { clearTimeout(timer); rejectStartup(error) },
    }
    const timer = setTimeout(() => {
      startup?.reject(new Error(`Parakeet worker did not become ready within ${startupTimeoutMs} ms`))
      try { child?.kill('SIGKILL') } catch {}
    }, startupTimeoutMs)

    let proc
    try {
      proc = spawnFn(pythonPath, [workerPath, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
      })
    } catch (error) {
      startup = undefined
      state = 'failed'
      clearTimeout(timer)
      rejectStartup(error)
      return promise
    }
    child = proc
    reader = createInterface({ input: proc.stdout })
    reader.on('line', handleLine)
    proc.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000)
      const last = chunk.toString().trim().split('\n').filter(Boolean).pop()
      if (last) info(last.slice(0, 300))
    })
    proc.on('error', (error) => {
      startup?.reject(error)
      startup = undefined
      state = 'failed'
      rejectPending(error)
    })
    proc.on('exit', (code, signal) => {
      clearTimeout(timer)
      reader?.close()
      reader = undefined
      child = undefined
      if (state === 'ready' || state === 'starting') {
        const detail = stderrTail.trim().split('\n').filter(Boolean).pop()
        rejectPending(new Error(`Parakeet worker exited (${signal ?? code})${detail ? `: ${detail}` : ''}`))
      }
      startup = undefined
      state = 'idle'
      stderrTail = ''
    })
    return promise
  }

  async function transcribe(bytes, signal) {
    if (signal?.aborted) throw ABORTED()
    await start()
    if (signal?.aborted) throw ABORTED()
    if (!child) throw new Error('Parakeet worker is unavailable')
    clearIdle()
    const id = nextId++
    return await new Promise((resolve, reject) => {
      const waiter = { resolve, reject, off: undefined }
      pending.set(id, waiter)
      if (signal) {
        const onAbort = () => {
          if (!pending.delete(id)) return
          // Best-effort cancel: a queued live pass is skipped by the worker
          // instead of running ahead of the final transcription.
          try { child?.stdin.write(`${JSON.stringify({ op: 'cancel', id })}\n`) } catch {}
          reject(ABORTED())
        }
        signal.addEventListener('abort', onAbort, { once: true })
        waiter.off = () => signal.removeEventListener('abort', onAbort)
      }
      try {
        child.stdin.write(`${JSON.stringify({ id, audio: Buffer.from(bytes).toString('base64') })}\n`)
      } catch (error) {
        pending.delete(id)
        waiter.off?.()
        reject(error)
      }
    })
  }

  async function stopWorker() {
    clearIdle()
    const proc = child
    if (!proc) { state = 'idle'; return }
    try { proc.stdin.write(`${JSON.stringify({ op: 'shutdown' })}\n`) } catch {}
    await new Promise((resolve) => {
      const timer = setTimeout(() => { try { proc.kill('SIGKILL') } catch {} resolve() }, 2000)
      proc.once('exit', () => { clearTimeout(timer); resolve() })
    })
    child = undefined
    state = 'idle'
  }

  async function close() {
    if (disposed) return
    disposed = true
    clearIdle()
    try { child?.kill('SIGKILL') } catch {}
    rejectPending(ABORTED())
    await new Promise((resolve) => {
      if (!child) return resolve()
      const timer = setTimeout(resolve, 1000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
    child = undefined
    state = 'idle'
  }

  return {
    transcribe,
    close,
    state: () => state,
  }
}
