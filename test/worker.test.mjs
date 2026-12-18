import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { encodeWave } from '../lib/wave.mjs'

const workerPath = fileURLToPath(new URL('../python/worker.py', import.meta.url))
const python = process.env.PYTHON || (existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3')

// Stub onnx_asr + onnxruntime so the worker can run without the real model.
const stub = `
import json, os, time

class SessionOptions:
    def __init__(self):
        self.intra_op_num_threads = 0
        self.inter_op_num_threads = 0

def _record(event):
    with open(os.environ['FAKE_WORKER_LOG'], 'a') as f:
        f.write(json.dumps(event) + '\\n')

class Model:
    def recognize(self, samples, sample_rate):
        _record({'event': 'recognize', 'samples': len(samples), 'rate': sample_rate})
        delay = float(os.environ.get('FAKE_WORKER_DELAY', '0'))
        if delay:
            time.sleep(delay)
        return 'hello'

def load_model(model, **options):
    so = options.get('sess_options')
    _record({
        'event': 'load',
        'model': model,
        'providers': [list(p) if isinstance(p, tuple) else p for p in options.get('providers', [])],
        'intra': getattr(so, 'intra_op_num_threads', None),
        'inter': getattr(so, 'inter_op_num_threads', None),
        'quantization': options.get('quantization'),
    })
    return Model()
`

function stubbed() {
  const dir = mkdtempSync(join(tmpdir(), 'parakeet-worker-'))
  writeFileSync(join(dir, 'onnx_asr.py'), stub)
  writeFileSync(join(dir, 'onnxruntime.py'), `class SessionOptions:\n    intra_op_num_threads = 0\n    inter_op_num_threads = 0\n`)
  writeFileSync(join(dir, 'numpy.py'), `class Samples:\n    def __init__(self, count): self.count = count\n    def astype(self, dtype): return self\n    def __truediv__(self, other): return self\n    def __len__(self): return self.count\n\nfloat32 = 'float32'\n\ndef frombuffer(data, dtype=None):\n    return Samples(len(data) // 2)\n`)
  return dir
}

function startWorker(dir, env = {}) {
  const log = join(dir, 'events.log')
  const child = spawn(python, [workerPath, '--model', 'fake-model', '--quantization', 'int8', '--threads', '2'], {
    env: { ...process.env, PYTHONPATH: dir, FAKE_WORKER_LOG: log, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const lines = []
  const waiters = []
  const reader = createInterface({ input: child.stdout })
  reader.on('line', (line) => {
    const message = JSON.parse(line)
    lines.push(message)
    for (const waiter of waiters.splice(0)) waiter(message)
  })
  const next = (predicate = () => true) => new Promise((resolve) => {
    const found = lines.find(predicate)
    if (found) return resolve(found)
    const check = (message) => predicate(message) ? resolve(message) : waiters.push(check)
    waiters.push(check)
  })
  return {
    child,
    lines,
    next,
    events: () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)),
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', resolve)
      try { child.stdin.write('{"op":"shutdown"}\n') } catch { child.kill('SIGKILL') }
    }),
  }
}

const wav = Buffer.from(encodeWave(Float32Array.from(new Array(1600).fill(0.1))))

test('worker applies --threads through SessionOptions and keeps CPU execution', async () => {
  const dir = stubbed()
  const worker = startWorker(dir)
  try {
    await worker.next((message) => message.type === 'ready')
    const load = worker.events().find((event) => event.event === 'load')
    assert.deepEqual(load.providers, ['CPUExecutionProvider'], 'CPU execution provider is requested')
    assert.equal(load.intra, 2, 'intra-op thread count reaches the session options')
    assert.equal(load.inter, 1, 'inter-op thread count is pinned to one')
    assert.equal(load.quantization, 'int8')
  } finally { await worker.stop() }
})

test('a cancelled queued request is skipped before it reaches the model', async () => {
  const dir = stubbed()
  const worker = startWorker(dir, { FAKE_WORKER_DELAY: '0.3' })
  try {
    await worker.next((message) => message.type === 'ready')
    const audio = wav.toString('base64')
    worker.child.stdin.write(`${JSON.stringify({ id: 1, audio })}\n`)
    worker.child.stdin.write(`${JSON.stringify({ id: 2, audio })}\n`)
    worker.child.stdin.write(`${JSON.stringify({ op: 'cancel', id: 2 })}\n`)
    const first = await worker.next((message) => message.id === 1)
    const second = await worker.next((message) => message.id === 2)
    assert.equal(first.text, 'hello')
    assert.equal(second.cancelled, true, 'the cancelled request reports cancellation instead of a transcript')
    const recognized = worker.events().filter((event) => event.event === 'recognize')
    assert.equal(recognized.length, 1, 'the cancelled request never ran the model')
  } finally { await worker.stop() }
})
