import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Writable } from 'node:stream'
import { PassThrough } from 'node:stream'
import { resolveConfig } from '../lib/config.mjs'
import { ensureEngine, installEngine, ONNX_ASR_VERSION, PARAKEET_ASSETS, parakeetInstalled } from '../lib/install.mjs'

const PACKAGE_ROOT = '/opt/voice-parakeet'

function freshConfig() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'parakeet-install-'))
  return resolveConfig({ dataRoot, backend: 'onnx' }, { packageRoot: PACKAGE_ROOT, platform: 'linux', arch: 'x64' })
}

function freshParakeet() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'parakeet-install-'))
  return resolveConfig({ dataRoot }, { packageRoot: PACKAGE_ROOT, platform: 'linux', arch: 'x64' })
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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function tinyHost() {
  const bytes = {
    cuda: Buffer.from('fake cuda runtime archive'),
    cpu: Buffer.from('fake cpu runtime archive'),
    model: Buffer.from('fake q8 model'),
    vad: Buffer.from('fake vad model'),
  }
  const assets = Object.fromEntries(Object.entries(bytes).map(([kind, data]) => [kind, {
    url: `https://example.test/${kind}`,
    size: data.length,
    sha256: sha256(data),
  }]))
  const host = { assets, bytes, urls: [], calls: [], writes: [] }
  host.fetchFn = async (url) => {
    host.urls.push(url)
    for (const [kind, data] of Object.entries(bytes)) {
      if (assets[kind].url === url) return { ok: true, status: 200, body: Readable.from([data]) }
    }
    return { ok: false, status: 404, body: Readable.from([]) }
  }
  host.spawnFn = (command, args, options = {}) => {
    host.calls.push({ command, args, env: options.env })
    if (command === 'tar') {
      const dir = args[args.indexOf('-C') + 1]
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'libparakeet.so'), 'fake library')
      return quietChild(0)
    }
    return warmChild()
  }
  return host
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

  const first = ensureEngine({ config, uv: 'uv', spawnFn: host.spawnFn })
  const second = ensureEngine({ config, uv: 'uv', spawnFn: host.spawnFn })
  assert.equal(first, second)
  await assert.rejects(() => first, /failed with status 1/)

  host.uvVenvStatus = 0
  await ensureEngine({ config, uv: 'uv', spawnFn: host.spawnFn })
  assert.equal(uvCalls(host, 'venv').length, 2)
})

test('the parakeet.cpp assets are pinned by exact size and hash', () => {
  assert.equal(PARAKEET_ASSETS.model.size, 940663680)
  assert.equal(PARAKEET_ASSETS.model.sha256, '4d69a4a6683f4f2d952bad794c1357ca6eb628027695b4699c5a9ad4cd07d757')
  assert.equal(PARAKEET_ASSETS.vad.size, 1264928)
  assert.equal(PARAKEET_ASSETS.vad.sha256, '8160489282352accc0e95925c2f6bf3d76fb8f7bccdce5c7e46808cb15e8443c')
  assert.equal(PARAKEET_ASSETS.cuda.size, 758333522)
  assert.equal(PARAKEET_ASSETS.cuda.sha256, '313fbaa2ed9259c4339bfdb8de67a472aba8b53c31350315efaac46c4d3bf2a5')
  assert.equal(PARAKEET_ASSETS.cpu.size, 1490872)
  assert.equal(PARAKEET_ASSETS.cpu.sha256, '5a2b439e83d1b6ab66c55bcfc48751ee48e53727d5b3ea33a6bc0e8626f1397c')
  assert.ok(PARAKEET_ASSETS.model.url.includes('/07a08a3a405d20c5434b9a1442f6e6cf571f57ad/'))
  assert.ok(PARAKEET_ASSETS.cuda.url.includes('/v0.6.1/'))
})

test('a GPU host installs the CUDA bundle, model and VAD, then warms the worker', async () => {
  const config = freshParakeet()
  const host = tinyHost()
  await installEngine({ config, spawnFn: host.spawnFn, fetchFn: host.fetchFn, hasGpu: () => true, assets: host.assets })

  assert.deepEqual(host.urls, [host.assets.cuda.url, host.assets.model.url, host.assets.vad.url])
  const tar = host.calls.filter((call) => call.command === 'tar')
  assert.equal(tar.length, 1)
  assert.deepEqual(tar[0].args, ['-xzf', join(config.dataRoot, 'parakeet', 'runtime.tar.gz'), '--strip-components=1', '-C', config.parakeetLibDir])
  assert.ok(existsSync(join(config.parakeetLibDir, 'libparakeet.so')))
  assert.ok(existsSync(config.parakeetModel))
  assert.ok(existsSync(config.parakeetVadModel))
  assert.equal(existsSync(join(config.dataRoot, 'parakeet', 'runtime.tar.gz')), false, 'the archive is cleaned up')
  assert.equal(host.calls.filter((call) => call.command === 'uv').length, 0, 'no uv or venv is needed')

  const warm = host.calls.find((call) => call.args[0] === join(PACKAGE_ROOT, 'python', 'parakeet_worker.py'))
  assert.ok(warm, 'the warm worker starts')
  assert.equal(warm.command, 'python3')
  assert.deepEqual(warm.args, [
    join(PACKAGE_ROOT, 'python', 'parakeet_worker.py'),
    '--lib', config.parakeetLibDir,
    '--model', config.parakeetModel,
    '--threads', '2',
    '--vad-model', config.parakeetVadModel,
  ])
  assert.notEqual(warm.env.HF_HOME, config.hfHome, 'the parakeet worker does not use the Hugging Face cache')
  assert.equal(parakeetInstalled(config), true)
})

test('a CPU host installs the small CPU runtime instead of the CUDA one', async () => {
  const config = freshParakeet()
  const host = tinyHost()
  await installEngine({ config, spawnFn: host.spawnFn, fetchFn: host.fetchFn, hasGpu: () => false, assets: host.assets })
  assert.equal(host.urls[0], host.assets.cpu.url)
})

test('only missing parakeet assets are downloaded, and an installed engine is left alone', async () => {
  const config = freshParakeet()
  mkdirSync(join(config.parakeetLibDir, '..'), { recursive: true })
  writeFileSync(join(config.dataRoot, 'parakeet', 'partial'), '')
  mkdirSync(config.parakeetLibDir, { recursive: true })
  writeFileSync(join(config.parakeetLibDir, 'libparakeet.so'), 'already here')
  const host = tinyHost()
  await installEngine({ config, spawnFn: host.spawnFn, fetchFn: host.fetchFn, hasGpu: () => true, assets: host.assets, warm: false })
  assert.deepEqual(host.urls, [host.assets.model.url, host.assets.vad.url], 'the runtime and archives are not fetched again')
  assert.equal(host.calls.filter((call) => call.command === 'tar').length, 0)

  const host2 = tinyHost()
  await ensureEngine({ config, spawnFn: host2.spawnFn, fetchFn: host2.fetchFn, hasGpu: () => true, assets: host2.assets })
  assert.deepEqual(host2.urls, [], 'a ready parakeet engine triggers no work')
  assert.deepEqual(host2.calls, [], 'a ready parakeet engine is not warmed again')
})

test('a checksum mismatch fails the install and keeps no partial file', async () => {
  const config = freshParakeet()
  const host = tinyHost()
  host.assets.model.sha256 = '0'.repeat(64)
  await assert.rejects(
    () => installEngine({ config, spawnFn: host.spawnFn, fetchFn: host.fetchFn, hasGpu: () => true, assets: host.assets }),
    /checksum|sha/i,
  )
  assert.equal(existsSync(config.parakeetModel), false)
  assert.deepEqual(readdirSync(join(config.dataRoot, 'parakeet')).filter((name) => name.endsWith('.part')), [])
})

test('a download failure does not leave a partial file and a retry can succeed', async () => {
  const config = freshParakeet()
  const host = tinyHost()
  const fetchFn = async (url) => {
    if (url === host.assets.model.url) return { ok: false, status: 503, body: Readable.from([]) }
    return host.fetchFn(url)
  }
  await assert.rejects(
    () => installEngine({ config, spawnFn: host.spawnFn, fetchFn, hasGpu: () => true, assets: host.assets, warm: false }),
    /503/,
  )
  assert.equal(existsSync(config.parakeetModel), false)
  assert.equal(parakeetInstalled(config), false)

  await installEngine({ config, spawnFn: host.spawnFn, fetchFn: host.fetchFn, hasGpu: () => true, assets: host.assets, warm: false })
  assert.ok(existsSync(config.parakeetModel))
  assert.ok(existsSync(config.parakeetVadModel))
  assert.ok(existsSync(join(config.parakeetLibDir, 'libparakeet.so')))
})

test('a long-warm timeout rejects and kills the worker', async () => {
  const config = freshParakeet()
  const host = tinyHost()
  let killed = 0
  const spawnFn = (command, args) => {
    if (command === 'tar') return host.spawnFn(command, args)
    const proc = new EventEmitter()
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.stdin = new Writable({ write(_chunk, _encoding, done) { done() } })
    proc.kill = () => { killed += 1 }
    return proc
  }
  await assert.rejects(
    () => installEngine({
      config, spawnFn, fetchFn: host.fetchFn, hasGpu: () => true, assets: host.assets,
      warmTimeoutMs: 1,
    }),
    /timed out/,
  )
  assert.equal(killed, 1)
})

test('the warm-up waits for the worker process to close after shutdown', async () => {
  const config = freshParakeet()
  const host = tinyHost()
  const events = []
  let closed = false
  const spawnFn = (command, args) => {
    if (command === 'tar') return host.spawnFn(command, args)
    const proc = new EventEmitter()
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.stdin = new Writable({
      write(chunk, _encoding, done) {
        if (String(chunk).includes('shutdown')) {
          events.push('shutdown-sent')
          setImmediate(() => { closed = true; events.push('closed'); proc.emit('close', 0) })
        }
        done()
      },
    })
    setImmediate(() => proc.stdout.write(`${JSON.stringify({ type: 'ready', model: 'fake' })}\n`))
    return proc
  }
  await installEngine({ config, spawnFn, fetchFn: host.fetchFn, hasGpu: () => true, assets: host.assets })
  assert.equal(closed, true, 'warm-up resolved only after the process closed')
  assert.deepEqual(events, ['shutdown-sent', 'closed'])
})
