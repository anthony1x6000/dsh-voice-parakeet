import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const artifact = readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')

function fakeZod() {
  const proxy = new Proxy(function () {}, {
    get: () => proxy,
    apply: () => proxy,
  })
  return proxy
}

function load() {
  let registration
  const fake = fakeZod()
  const context = {
    window: { __ModuleLoader__: { load: (value) => { registration = value } } },
    document: {
      createElement: () => ({ setAttribute() {}, remove() {}, append() {}, textContent: '' }),
      head: { append() {} },
      addEventListener() {},
      removeEventListener() {},
      hidden: false,
    },
    navigator: {},
    console,
    btoa,
    Blob,
    DataView,
    Uint8Array,
    Float32Array,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    performance,
    AbortController,
    DOMException: class extends Error {},
    MediaRecorder: function () {},
    AudioContext: function () {},
    OfflineAudioContext: function () {},
    Promise,
    Math,
    Date,
  }
  vm.createContext(context)
  vm.runInContext(artifact, context)
  const react = new Proxy({}, { get: () => () => null })
  const jsx = { jsx: () => null, jsxs: () => null, Fragment: 'fragment' }
  const requireShim = (id) => {
    if (id === 'react') return react
    if (id === 'react/jsx-runtime') return jsx
    if (id === 'zod') return fake
    throw new Error(`unexpected client import: ${id}`)
  }
  return { registration, exports: registration.factory(requireShim) }
}

test('registers one lazy factory under the package name', () => {
  const { registration } = load()
  assert.equal(registration.id, 'dsh-voice-parakeet')
})

test('exports a client plugin with the expected services', () => {
  const { exports } = load()
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual([...exports.inject], ['remote', 'slots', 'locale'])
})

test('apply mounts the speech Remote, registers the composer slot and disposes both', async () => {
  const { exports } = load()
  const events = []
  const disposers = []
  const scope = {
    effect: (fn) => { const dispose = fn(); disposers.push(dispose); return () => {} },
    locale: { register: (ns) => { events.push(`locale:${ns}`); return () => {} } },
    slots: {
      inject: (name, install) => { events.push(`slot-inject:${name}`); install(); return () => {} },
      register: (options) => { events.push(`slot-register:${options.name}:${options.locale}`); return () => {} },
    },
  }
  const ctx = {
    remote: {
      $mount: async (contribution) => {
        events.push(`mount:${contribution.package}`)
        return async () => { events.push('unmount') }
      },
      speech: { transcribe: async () => ({ ok: true, value: { text: 'hi' } }) },
    },
    inject: (services, callback) => {
      events.push(`inject:${services.join(',')}`)
      callback(scope)
      return { async dispose() { events.push('ui-dispose') } }
    },
  }
  const dispose = await exports.apply(ctx)
  assert.ok(events.includes('mount:@deepseek-ai/dsh-experimental-api-speech-to-text'))
  assert.ok(events.includes('slot-inject:conversation.input.activity'))
  assert.ok(events.includes('slot-register:conversation.input.activity:voice-parakeet'))
  assert.ok(events.includes('locale:voice-parakeet'))
  await dispose()
  assert.ok(events.includes('ui-dispose'))
  assert.ok(events.includes('unmount'))
})
