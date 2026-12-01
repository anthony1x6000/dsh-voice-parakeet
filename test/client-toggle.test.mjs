import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { micAction } from '../client/toggle.js'

const source = readFileSync(fileURLToPath(new URL('../client/index.jsx', import.meta.url)), 'utf8')

test('one press starts a take and the next press stops it', () => {
  assert.equal(micAction('idle'), 'start')
  assert.equal(micAction('error'), 'start')
  assert.equal(micAction('recording'), 'stop')
})

test('a press while the mic is being granted or a take is finalizing does nothing', () => {
  assert.equal(micAction('starting'), 'ignore')
  assert.equal(micAction('transcribing'), 'ignore')
  assert.equal(micAction(undefined), 'ignore')
})

test('the composer has no hold-to-talk gesture left', () => {
  // Hold-to-talk ended a take on pointerup/keyup, which also ended a take when
  // a mouse button came up anywhere else in the window. Recording is a plain
  // toggle now: one press opens the take, the next one closes it.
  assert.ok(!source.includes('pointerup'), 'no pointer release may end a take')
  assert.ok(!source.includes('addEventListener(\'keyup\''), 'no keyboard release may end a take')
  assert.ok(!source.includes('TAP_MS'), 'no press length has to distinguish a tap from a hold')
})

test('no label tells the user to hold the microphone', () => {
  assert.ok(!/Hold (to talk|Alt\+V)/.test(source), 'the hints describe a toggle')
})
