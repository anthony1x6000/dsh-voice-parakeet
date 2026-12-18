import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

/** A spawn stand-in that records how the engine was launched and never becomes ready. */
export function spawnCapture() {
  const calls = []
  let notifyStart = () => {}
  const waitStart = new Promise((resolve) => { notifyStart = resolve })
  const spawnFn = (command, args, options = {}) => {
    calls.push({ command, args, env: options.env })
    const proc = new EventEmitter()
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.stdin = { write() {}, end() {} }
    notifyStart()
    // The engine is only being asked how it launches; exit so nothing waits on it.
    setImmediate(() => proc.emit('exit', 0, null))
    return proc
  }
  return {
    calls,
    spawnFn,
    begin: () => waitStart,
  }
}
