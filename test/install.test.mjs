import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { resolveConfig } from '../lib/config.mjs'
import { ensureEngine, installEngine, ONNX_ASR_VERSION } from '../lib/install.mjs'

const PACKAGE_ROOT = '/opt/voice-parakeet'

function freshConfig() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'parakeet-install-'))
  return resolveConfig({ dataRoot }, { packageRoot: PACKAGE_ROOT })
}

function quietChild(status) {
  const proc = new EventEmitter()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  setImmediate(() => {
    proc.stdout.end()
    proc.stderr.end()
    proc.emit('close', status)
  })
  return proc
}

function warmChild() {
  const proc = new EventEmitter()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.stdin = new Writable({
    write(chunk, _encoding, done) {
      if (String(chunk).includes('shutdown')) setImmediate(() => proc.emit('close', 0))
      done()
    },
  })
  setImmediate(() => proc.stdout.write(`${JSON.stringify({ type: 'ready', model: 'fake' })}\n`))
  return proc
}

function fakeHost({ installed = false } = {}) {
  const host = { installed, uvVenvStatus: 0, uvPipStatus: 0, calls: [] }
  host.spawnFn = (command, args, options = {}) => {
    host.calls.push({ command, args, env: options.env })
    if (command === 'uv' && args[0] === 'venv') {
      if (host.uvVenvStatus === 0) {
        const bin = join(args[1], 'bin')
        mkdirSync(bin, { recursive: true })
        writeFileSync(join(bin, 'python'), '')
      }
      return quietChild(host.uvVenvStatus)
    }
    if (command === 'uv' && args[0] === 'pip') {
      if (host.uvPipStatus === 0) host.installed = true
      return quietChild(host.uvPipStatus)
    }
    if (args[0] === '-c') return quietChild(host.installed ? 0 : 1)
    return warmChild()
  }
  return host
}

function uvCalls(host, subcommand) {
  return host.calls.filter((call) => call.command === 'uv' && call.args[0] === subcommand)
}

test('creates the venv, installs onnx-asr and warms the model', async () => {
  const config = freshConfig()
  const host = fakeHost()
  await installEngine({ config, uv: 'uv', spawnFn: host.spawnFn })

  const venvCall = uvCalls(host, 'venv')[0]
  assert.deepEqual(venvCall.args, ['venv', join(config.dataRoot, 'venv'), '--python', 'python3'])
  const pipCall = uvCalls(host, 'pip')[0]
  assert.deepEqual(pipCall.args, ['pip', 'install', '--python', config.pythonPath, `onnx-asr[cpu,hub]==${ONNX_ASR_VERSION}`])
  const warm = host.calls.find((call) => call.args[0] === join(PACKAGE_ROOT, 'python', 'worker.py'))
  assert.ok(warm, 'the worker warms the model')
  assert.equal(warm.env.HF_HOME, config.hfHome)
  assert.equal(warm.command, config.pythonPath)
})

test('leaves a working engine alone', async () => {
  const config = freshConfig()
  mkdirSync(join(config.dataRoot, 'venv', 'bin'), { recursive: true })
  writeFileSync(config.pythonPath, '')
  const host = fakeHost({ installed: true })
  await ensureEngine({ config, spawnFn: host.spawnFn })
  assert.equal(uvCalls(host, 'venv').length, 0)
  assert.equal(uvCalls(host, 'pip').length, 0)
})

test('reports a missing uv with the install hint', async () => {
  const config = freshConfig()
  const spawnFn = () => {
    const proc = new EventEmitter()
    setImmediate(() => proc.emit('error', Object.assign(new Error('spawn uv ENOENT'), { code: 'ENOENT' })))
    return proc
  }
  await assert.rejects(() => installEngine({ config, uv: 'uv', spawnFn }), /uv is required to install/)
})

test('concurrent callers share one install and a failed install is retried', async () => {
  const config = freshConfig()
  const host = fakeHost()
  host.uvVenvStatus = 1

  const first = ensureEngine({ config, spawnFn: host.spawnFn })
  const second = ensureEngine({ config, spawnFn: host.spawnFn })
  assert.equal(first, second)
  await assert.rejects(() => first, /failed with status 1/)

  host.uvVenvStatus = 0
  await ensureEngine({ config, spawnFn: host.spawnFn })
  assert.equal(uvCalls(host, 'venv').length, 2)
})
